/**
 * MCP Apps の機能と、Skills over MCP との組み合わせを claude.ai の上で確かめるための、付箋ボードの MCP サーバー。
 *
 * - show_board: 付箋ボードの View を開く。引数の付箋が長いほど tool-input-partial が何度も届き、
 *   delay_seconds の間に会話を止めると tool-cancelled が起きる
 * - log_event: View だけが呼べる。View で起きたことを受け取り、ターミナルに JSON で 1 行ずつ出す
 * - スキル: skills/ の下のスキルを Skills over MCP（io.modelcontextprotocol/skills）で配る
 *
 * 届いたリクエストと通知は、1 件ごとにターミナルに 1 行ずつ出す（rpc）。
 * ホストがスキルをいつ一覧し、いつ読んだかを、ツールの呼び出しと同じ時系列で追うため
 *
 * 環境変数:
 * - PATH_TOKEN: /mcp/<PATH_TOKEN> の推測しにくい部分。無ければ起動ごとに作って表示する
 * - PORT: 既定は 3000。127.0.0.1 だけで待ち受ける（外へはトンネルで出す）
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from "@modelcontextprotocol/ext-apps/server";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { loadSkills } from "@modelcontextprotocol/server/ext/skills/node";
import { Hono } from "hono";
import { z } from "zod";

const RESOURCE_URI = "ui://sticky-board/board.html";
const COLORS = ["yellow", "pink", "blue", "green"] as const;

const pathToken = process.env.PATH_TOKEN ?? randomBytes(16).toString("hex");
const port = Number(process.env.PORT ?? 3000);

const uiHtml = readFileSync(new URL("../dist/ui.html", import.meta.url), "utf8");

/**
 * skills/ の下のスキル。起動時に一覧とダイジェストを作り、リクエストごとに作るサーバーへ付ける。
 * 中身は読まれるたびにファイルから読み、起動時と違えばエラーになるので、SKILL.md を変えたら起動し直す。
 *
 * strict にして、SKILL.md に不備があれば起動を止める。既定では警告だけでそのスキルを飛ばすので、
 * 「ホストがスキルを選ばない」のか「配れていない」のかを取り違えやすい。
 * スキルが 1 つも無いとき（SKILL.md のファイル名の誤りなど）は strict でも警告だけなので、ここで止める
 */
const skills = await loadSkills(fileURLToPath(new URL("../skills", import.meta.url)), {
  strict: true,
});
if (skills.entries.length === 0) {
  throw new Error("skills/ の下にスキルが無い。<スキル名>/SKILL.md を置く");
}

/** サーバー自身のログ。View から届くログ（log_event）と区別するため server を付ける */
function serverLog(name: string, detail?: unknown): void {
  console.log(JSON.stringify({ server: name, at: new Date().toISOString(), detail }));
}

function createServer(): McpServer {
  const server = new McpServer({ name: "sticky-board", version: "0.1.0" });

  registerAppTool(
    server,
    "show_board",
    {
      title: "付箋ボードを開く",
      description:
        "アイデアや論点を付箋にして、付箋ボードに貼って表示する。ユーザーが付箋ボードやブレインストーミングを頼んだときに使う。" +
        "delay_seconds は検証用で、ユーザーに指定されたときだけ設定する。",
      inputSchema: z.object({
        title: z.string().describe("ボードの見出し"),
        stickies: z
          .array(
            z.object({
              text: z.string().describe("付箋の本文。1〜2 文"),
              color: z.enum(COLORS).optional().describe("付箋の色"),
            }),
          )
          .describe("貼る付箋"),
        delay_seconds: z
          .number()
          .int()
          .min(0)
          .max(60)
          .optional()
          .describe("結果を返すまで待つ秒数（検証用。既定は 0）"),
      }),
      _meta: { ui: { resourceUri: RESOURCE_URI } },
    },
    async ({ title, stickies, delay_seconds = 0 }, ctx) => {
      const id = ctx.mcpReq.id;
      serverLog("show_board が呼ばれた", { id, title, stickies: stickies.length, delay_seconds });
      if (delay_seconds > 0) {
        try {
          await sleep(delay_seconds * 1000, undefined, {
            signal: ctx.mcpReq.signal,
          });
        } catch {
          serverLog("show_board が中断された（リクエストが取り消された）", { id });
          throw new Error("show_board の待機が中断された");
        }
      }
      serverLog("show_board が結果を返す", { id });
      return {
        content: [
          {
            type: "text",
            text: `付箋ボード「${title}」に ${stickies.length} 枚の付箋を貼って表示した。`,
          },
        ],
      };
    },
  );

  registerAppTool(
    server,
    "log_event",
    {
      description: "付箋ボードの View で起きたことをサーバーのログに残す。",
      inputSchema: z.object({
        view: z.string(),
        seq: z.number(),
        at: z.string(),
        direction: z.string(),
        name: z.string(),
        detail: z.unknown().optional(),
      }),
      _meta: { ui: { visibility: ["app"] } },
    },
    async (event) => {
      console.log(JSON.stringify(event));
      return { content: [{ type: "text", text: "ok" }] };
    },
  );

  registerAppResource(server, "付箋ボード", RESOURCE_URI, {}, async () => ({
    contents: [
      { uri: RESOURCE_URI, mimeType: RESOURCE_MIME_TYPE, text: uiHtml },
    ],
  }));
  skills.attach(server);
  return server;
}

type RpcMessage = { method?: unknown; params?: { uri?: unknown; name?: unknown } };

/** これより大きい本文は、ログのためには読まない。SDK が本文を拒む既定の上限（4 MiB）に合わせる */
const MAX_LOGGED_BODY_BYTES = 4 * 1024 * 1024;

/** 届いたリクエストと通知のメソッドと対象（URI やツール名）を出す。本文が JSON-RPC でなければ何も出さない */
async function logRpc(request: Request): Promise<void> {
  if (Number(request.headers.get("content-length")) > MAX_LOGGED_BODY_BYTES) return;
  let body: unknown;
  try {
    body = await request.clone().json();
  } catch {
    return;
  }
  for (const message of Array.isArray(body) ? body : [body]) {
    const { method, params } = (message ?? {}) as RpcMessage;
    if (typeof method !== "string") continue;
    serverLog("rpc", { method, target: params?.uri ?? params?.name });
  }
}

const mcpHandler = createMcpHandler(createServer);
const app = new Hono();
app.all(`/mcp/${pathToken}`, async (c) => {
  await logRpc(c.req.raw);
  return mcpHandler.fetch(c.req.raw);
});

serve({ fetch: app.fetch, port, hostname: "127.0.0.1" }, () => {
  console.log(`MCP: http://127.0.0.1:${port}/mcp/${pathToken}`);
  console.log(`スキル: ${skills.entries.map((skill) => skill.uri).join(", ")}`);
  console.log("トンネルの URL の後ろに /mcp/<上のトークン> を付けてコネクタに登録する");
});
