/**
 * 付箋ボードの View。MCP Apps の View→Host のリクエストと Host→View の通知を、
 * 付箋ボードを使う流れの中で起こし、起きたことを画面下のログとサーバー（log_event）に残す。
 */
import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";
import { z } from "zod";

// ---------- 付箋ボードの状態 ----------

const COLORS = ["yellow", "pink", "blue", "green"] as const;
type Color = (typeof COLORS)[number];

interface Sticky {
  id: string;
  text: string;
  color: Color;
}

let title = "付箋ボード";
let stickies: Sticky[] = [];
let nextId = 1;

const newId = () => `s${nextId++}`;
const isColor = (value: unknown): value is Color =>
  typeof value === "string" && (COLORS as readonly string[]).includes(value);

/** ツールの引数（途中のこともある）から付箋を作り直す。途中の引数は形が崩れていることがある */
function stickiesFromArgs(args: Record<string, unknown> | undefined): void {
  if (!args) return;
  if (typeof args.title === "string") title = args.title;
  const raw = Array.isArray(args.stickies) ? args.stickies : [];
  nextId = 1;
  stickies = raw.flatMap((item, index) => {
    if (typeof item !== "object" || item === null) return [];
    const v = item as Record<string, unknown>;
    if (typeof v.text !== "string") return [];
    return [
      {
        id: newId(),
        text: v.text,
        color: isColor(v.color) ? v.color : COLORS[index % COLORS.length],
      },
    ];
  });
}

function boardAsMarkdown(): string {
  const lines = stickies.map((s) => `- ${s.text}`);
  return `# ${title}\n\n${lines.join("\n")}\n`;
}

// ---------- 画面の部品 ----------

const $ = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const titleEl = $<HTMLHeadingElement>("title");
const statusEl = $<HTMLParagraphElement>("status");
const boardEl = $<HTMLUListElement>("board");
const addForm = $<HTMLFormElement>("add-form");
const addInput = $<HTMLInputElement>("add-input");
const displayButton = $<HTMLButtonElement>("display-mode");
const downloadButton = $<HTMLButtonElement>("download");
const kptButton = $<HTMLButtonElement>("kpt");
const closeButton = $<HTMLButtonElement>("close");
const logList = $<HTMLOListElement>("log");
const contextEl = $<HTMLPreElement>("context");

function setStatus(text: string): void {
  statusEl.textContent = text;
}

function render(streaming = false): void {
  titleEl.textContent = title;
  boardEl.replaceChildren(
    ...stickies.map((sticky, index) => {
      const li = document.createElement("li");
      li.className = `sticky ${sticky.color}`;
      if (streaming && index === stickies.length - 1) li.classList.add("typing");

      const text = document.createElement("p");
      text.className = "text";
      text.textContent = sticky.text;
      text.contentEditable = streaming ? "false" : "true";
      text.addEventListener("blur", () => {
        const value = text.textContent?.trim() ?? "";
        if (value === sticky.text) return;
        if (value === "") {
          removeSticky(sticky.id, "user");
        } else {
          sticky.text = value;
          boardChanged("user", `付箋 ${sticky.id} を書き換え`);
        }
      });

      const actions = document.createElement("div");
      actions.className = "actions";
      actions.append(
        button("←", "左へ", () => moveSticky(sticky.id, -1), streaming),
        button("→", "右へ", () => moveSticky(sticky.id, 1), streaming),
        button("掘り下げて", "ui/message", () => askDeeper(sticky), streaming),
        button("検索", "ui/open-link", () => search(sticky), streaming),
        button("×", "削除", () => removeSticky(sticky.id, "user"), streaming),
      );
      li.append(text, actions);
      return li;
    }),
  );
}

function button(
  label: string,
  tooltip: string,
  onClick: () => void,
  disabled: boolean,
): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  b.title = tooltip;
  b.disabled = disabled;
  b.addEventListener("click", onClick);
  return b;
}

// ---------- ログ（画面とサーバー） ----------

type Direction = "Host→View" | "View→Host" | "View";

type LogEvent = {
  /** どの View のログか。会話に複数のボードがあると、サーバーのログで入り混じるため */
  view: string;
  /** この View の中で起きた順の番号。サーバーには届いた順に並ぶとは限らないため */
  seq: number;
  at: string;
  direction: Direction;
  name: string;
  detail?: unknown;
};

const viewId = `v${Math.random().toString(36).slice(2, 6)}`;
let seq = 0;
let connected = false;
const pending: LogEvent[] = [];

/** 起きたことを画面のログに足し、サーバーにも送る。送り終えるのを待ちたいとき（teardown）は await する */
function record(
  direction: Direction,
  name: string,
  detail?: unknown,
): Promise<void> {
  const event: LogEvent = {
    view: viewId,
    seq: ++seq,
    at: new Date().toISOString(),
    direction,
    name,
    detail,
  };
  const li = document.createElement("li");
  const head = document.createElement("div");
  head.className = "log-head";
  head.textContent = `#${event.seq}  ${event.at.slice(11, 23)}  ${direction}  ${name}`;
  li.append(head);
  if (detail !== undefined) {
    const pre = document.createElement("pre");
    pre.textContent = JSON.stringify(detail, null, 2);
    li.append(pre);
  }
  logList.append(li);
  li.scrollIntoView({ block: "nearest" });

  if (!connected) {
    pending.push(event);
    return Promise.resolve();
  }
  return sendLog(event);
}

async function sendLog(event: LogEvent): Promise<void> {
  try {
    await app.callServerTool({ name: "log_event", arguments: event });
  } catch (error) {
    console.warn("log_event に失敗した", error);
  }
}

// ---------- 付箋の操作（ユーザーと App 提供ツールの両方から使う） ----------

type Actor = "user" | "claude";

function boardChanged(actor: Actor, what: string): void {
  render();
  void record("View", `ボードを変更（${actor === "user" ? "ユーザー" : "Claude"}）`, what);
  scheduleModelContext();
}

function addSticky(text: string, color: Color | undefined, actor: Actor): Sticky {
  const sticky: Sticky = {
    id: newId(),
    text,
    color: color ?? COLORS[stickies.length % COLORS.length],
  };
  stickies.push(sticky);
  boardChanged(actor, `付箋 ${sticky.id} を追加: ${text}`);
  return sticky;
}

function removeSticky(id: string, actor: Actor): boolean {
  const before = stickies.length;
  stickies = stickies.filter((s) => s.id !== id);
  if (stickies.length === before) return false;
  boardChanged(actor, `付箋 ${id} を削除`);
  return true;
}

function moveSticky(id: string, delta: number): void {
  const from = stickies.findIndex((s) => s.id === id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= stickies.length) return;
  const [sticky] = stickies.splice(from, 1);
  stickies.splice(to, 0, sticky);
  boardChanged("user", `付箋 ${id} を ${from + 1} 番目から ${to + 1} 番目へ`);
}

// ---------- View→Host のリクエスト ----------

const app = new App(
  { name: "sticky-board", version: "0.1.0" },
  { tools: { listChanged: true }, availableDisplayModes: ["inline", "fullscreen"] },
);

/** ui/update-model-context: 変更が落ち着いてから、ボード全体を Claude の文脈に送る */
let contextTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleModelContext(): void {
  clearTimeout(contextTimer);
  contextTimer = setTimeout(async () => {
    const params = {
      content: [
        {
          type: "text" as const,
          text: `ユーザーが見ている付箋ボードの今の内容:\n\n${boardAsMarkdown()}`,
        },
      ],
    };
    void record("View→Host", "ui/update-model-context", params);
    try {
      const result = await app.updateModelContext(params);
      void record("Host→View", "ui/update-model-context の応答", result);
    } catch (error) {
      void record("Host→View", "ui/update-model-context のエラー", String(error));
    }
  }, 1000);
}

/** ui/message: ユーザーの発言として会話に送る */
async function sendUserMessage(text: string): Promise<void> {
  const params = {
    role: "user" as const,
    content: [{ type: "text" as const, text }],
  };
  void record("View→Host", "ui/message", params);
  try {
    const result = await app.sendMessage(params);
    void record("Host→View", "ui/message の応答", result);
  } catch (error) {
    void record("Host→View", "ui/message のエラー", String(error));
  }
}

/** 付箋を掘り下げるよう頼む */
function askDeeper(sticky: Sticky): Promise<void> {
  return sendUserMessage(`付箋「${sticky.text}」を掘り下げて`);
}

/**
 * KPT のふりかえりを頼む。スキルの名前は出さず、作業だけを伝える。
 * サーバーが配るスキル（kpt-retrospective）を Claude が自分で選ぶかを確かめるため
 */
kptButton.addEventListener("click", () => {
  void sendUserMessage("このボードで KPT のふりかえりを進めて");
});

/** ui/open-link: 付箋の本文で Web 検索する。iframe 内の <a> はサンドボックスで開けない */
async function search(sticky: Sticky): Promise<void> {
  const params = {
    url: `https://www.google.com/search?q=${encodeURIComponent(sticky.text)}`,
  };
  void record("View→Host", "ui/open-link", params);
  try {
    const result = await app.openLink(params);
    void record("Host→View", "ui/open-link の応答", result);
  } catch (error) {
    void record("Host→View", "ui/open-link のエラー", String(error));
  }
}

/** ui/request-display-mode: inline と fullscreen を切り替える */
displayButton.addEventListener("click", async () => {
  const current = app.getHostContext()?.displayMode ?? "inline";
  const params = { mode: current === "fullscreen" ? "inline" : "fullscreen" } as const;
  void record("View→Host", "ui/request-display-mode", params);
  try {
    const result = await app.requestDisplayMode(params);
    void record("Host→View", "ui/request-display-mode の応答", result);
    updateDisplayButton(result.mode);
  } catch (error) {
    void record("Host→View", "ui/request-display-mode のエラー", String(error));
  }
});

function updateDisplayButton(mode: string | undefined): void {
  displayButton.textContent = mode === "fullscreen" ? "戻す" : "全画面";
}

/** ui/download-file: ボードを Markdown にして書き出す */
downloadButton.addEventListener("click", async () => {
  const params = {
    contents: [
      {
        type: "resource" as const,
        resource: {
          uri: "file:///sticky-board.md",
          mimeType: "text/markdown",
          text: boardAsMarkdown(),
        },
      },
    ],
  };
  void record("View→Host", "ui/download-file", params);
  try {
    const result = await app.downloadFile(params);
    void record("Host→View", "ui/download-file の応答", result);
  } catch (error) {
    void record("Host→View", "ui/download-file のエラー", String(error));
  }
});

/**
 * ui/notifications/request-teardown: View を閉じるようホストに頼む（通知なので応答は無い）。
 * ホストが応じると ui/resource-teardown が届く。応じるかどうかはホストが決めるので、来なければそう表示する
 */
const TEARDOWN_WAIT_MS = 3000;
let teardownReceived = false;
closeButton.addEventListener("click", async () => {
  void record("View→Host", "ui/notifications/request-teardown");
  await app.requestTeardown();
  setTimeout(() => {
    if (teardownReceived) return;
    void record(
      "View",
      `${TEARDOWN_WAIT_MS / 1000} 秒待っても ui/resource-teardown が来なかった（ホストは閉じなかった）`,
    );
    setStatus("ホストに閉じるよう頼みましたが、閉じられませんでした");
  }, TEARDOWN_WAIT_MS);
});

/** ui/notifications/size-changed: SDK の autoResize が送る。ログに残すため、送る関数を包む */
const originalSendSizeChanged = app.sendSizeChanged.bind(app);
app.sendSizeChanged = (params) => {
  void record("View→Host", "ui/notifications/size-changed", params);
  return originalSendSizeChanged(params);
};

addForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const text = addInput.value.trim();
  if (text === "") return;
  addSticky(text, undefined, "user");
  addInput.value = "";
});

// ---------- Host→View の通知とリクエスト ----------

let partialCount = 0;
let lastPartialArgs: Record<string, unknown> | undefined;

/** キーの順番に左右されずに比べるため、キーを並べ替えて文字列にする */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

app.ontoolinputpartial = (params) => {
  partialCount++;
  lastPartialArgs = params.arguments;
  void record("Host→View", `ui/notifications/tool-input-partial #${partialCount}`, params);
  stickiesFromArgs(params.arguments);
  setStatus(`Claude が付箋を書いています…（partial ${partialCount} 回目）`);
  render(true);
};

app.ontoolinput = (params) => {
  void record("Host→View", "ui/notifications/tool-input", params);
  // partial が書いている途中の引数だったのか、そろった引数だったのかを残す
  void record("View", "tool-input-partial のまとめ", {
    partialCount,
    lastPartialEqualsInput:
      partialCount > 0 ? canonical(lastPartialArgs) === canonical(params.arguments) : null,
  });
  stickiesFromArgs(params.arguments);
  const delay = params.arguments?.delay_seconds;
  setStatus(
    typeof delay === "number" && delay > 0
      ? `引数がそろいました。サーバーが ${delay} 秒待ってから結果を返します`
      : "引数がそろいました。結果を待っています",
  );
  render();
};

app.ontoolresult = (params) => {
  void record("Host→View", "ui/notifications/tool-result", params);
  setStatus(params.isError ? "ツールがエラーを返しました" : "貼り終えました");
};

app.ontoolcancelled = (params) => {
  void record("Host→View", "ui/notifications/tool-cancelled", params);
  setStatus(`ツールの実行が取り消されました（理由: ${params.reason ?? "なし"}）`);
  render();
};

app.onhostcontextchanged = (params) => {
  void record("Host→View", "ui/notifications/host-context-changed", params);
  applyHostContext(app.getHostContext());
};

app.onteardown = async (params) => {
  teardownReceived = true;
  // 画面はこの後で消えるので、サーバーに送り終えてから応答する
  await record("Host→View", "ui/resource-teardown", params);
  return {};
};

function applyHostContext(ctx: McpUiHostContext | undefined): void {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
  document.body.dataset.displayMode = ctx.displayMode ?? "inline";
  updateDisplayButton(ctx.displayMode);
  displayButton.disabled = !(ctx.availableDisplayModes ?? []).includes("fullscreen");
  const { styles: _styles, ...rest } = ctx;
  contextEl.textContent = JSON.stringify(rest, null, 2);
}

/**
 * View が消える瞬間を記録する試み。tool-cancelled も resource-teardown も来ないまま View が消えるかを確かめるため。
 * iframe が消えるときはホスト経由の通信も止まるので、サーバーまで届かないこともある
 */
window.addEventListener("pagehide", (event) => {
  void record("View", "pagehide（View が破棄される）", { persisted: event.persisted });
});

// ---------- App 提供ツール（Claude が View を操作する） ----------

app.registerTool(
  "edit_board",
  {
    title: "付箋ボードを書き換える",
    description:
      "ユーザーが開いている付箋ボードの付箋を追加・書き換え・削除する。id は read_board で確かめる。",
    inputSchema: z.object({
      action: z.enum(["add", "update", "remove"]),
      id: z.string().optional().describe("update と remove で対象にする付箋の id"),
      text: z.string().optional().describe("add と update で使う本文"),
      color: z.enum(COLORS).optional(),
    }),
  },
  async ({ action, id, text, color }) => {
    void record("Host→View", "tools/call edit_board（App 提供ツール）", {
      action,
      id,
      text,
      color,
    });
    const fail = (message: string) => ({
      content: [{ type: "text" as const, text: message }],
      isError: true,
    });
    if (action === "add") {
      if (!text) return fail("add には text が要る");
      const sticky = addSticky(text, color, "claude");
      return { content: [{ type: "text", text: `付箋 ${sticky.id} を追加した` }] };
    }
    if (!id) return fail(`${action} には id が要る`);
    if (action === "remove") {
      return removeSticky(id, "claude")
        ? { content: [{ type: "text", text: `付箋 ${id} を削除した` }] }
        : fail(`付箋 ${id} は無い`);
    }
    const sticky = stickies.find((s) => s.id === id);
    if (!sticky) return fail(`付箋 ${id} は無い`);
    if (text) sticky.text = text;
    if (color) sticky.color = color;
    boardChanged("claude", `付箋 ${id} を書き換え`);
    return { content: [{ type: "text", text: `付箋 ${id} を書き換えた` }] };
  },
);

app.registerTool(
  "read_board",
  {
    title: "付箋ボードを読む",
    description: "ユーザーが開いている付箋ボードの、今の付箋（id・本文・色・並び順）を読む。",
  },
  async () => {
    void record("Host→View", "tools/call read_board（App 提供ツール）");
    const board = { title, stickies };
    return { content: [{ type: "text", text: JSON.stringify(board, null, 2) }] };
  },
);

// ---------- 接続 ----------

render();
try {
  await app.connect();
  connected = true;
  for (const event of pending.splice(0)) void sendLog(event);
  void record("View", "接続した（ui/initialize の結果）", {
    hostVersion: app.getHostVersion(),
    hostCapabilities: app.getHostCapabilities(),
  });
  applyHostContext(app.getHostContext());
  // 接続の直後に通知が届いて表示が進んでいれば、上書きしない
  if (statusEl.textContent === "接続しています…") {
    setStatus("Claude が付箋を書くのを待っています");
  }
} catch (error) {
  void record("View", "接続に失敗した", String(error));
  setStatus("ホストに接続できませんでした");
}
