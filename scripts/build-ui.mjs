// View のスクリプトを esbuild で 1 つにまとめ、HTML に埋め込んで dist/ui.html に書く
import { mkdirSync, writeFileSync } from "node:fs";
import { build } from "esbuild";

const result = await build({
  entryPoints: ["src/ui/main.ts"],
  bundle: true,
  format: "esm",
  target: "es2022",
  minify: true,
  write: false,
  logLevel: "warning",
});
const script = result.outputFiles[0].text.replaceAll("</script", "<\\/script");

const css = `
:root{color-scheme:light dark}
body{margin:0;padding:12px;font-family:var(--font-sans,system-ui,sans-serif);
  color:var(--color-text-primary,light-dark(#1f1f1f,#ececec));background:var(--color-background-primary,transparent)}
header{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
h1{flex:1;margin:0;font-size:18px}
#status{margin:4px 0 8px;font-size:13px;color:var(--color-text-secondary,light-dark(#666,#aaa))}
button{font:inherit;font-size:12px;padding:3px 8px;cursor:pointer;border-radius:6px;
  border:1px solid var(--color-border-primary,light-dark(#ccc,#555));background:var(--color-background-secondary,light-dark(#f6f6f6,#2a2a2a));
  color:inherit}
button:disabled{opacity:.4;cursor:default}
#board{list-style:none;margin:0;padding:0;display:grid;gap:10px;
  grid-template-columns:repeat(auto-fill,minmax(170px,1fr))}
.sticky{padding:10px;border-radius:4px;color:#222;box-shadow:0 1px 3px rgba(0,0,0,.2);
  display:flex;flex-direction:column;justify-content:space-between;min-height:110px}
.sticky.yellow{background:#fff59d}.sticky.pink{background:#f8bbd0}
.sticky.blue{background:#b3e5fc}.sticky.green{background:#c5e1a5}
.sticky.typing{outline:2px dashed #888}
.sticky .text{margin:0 0 8px;font-size:14px;white-space:pre-wrap;outline:none}
.sticky .actions{display:flex;flex-wrap:wrap;gap:4px}
.sticky .actions button{background:rgba(255,255,255,.6);color:#222;border-color:rgba(0,0,0,.2);font-size:11px}
#add-form{display:flex;gap:6px;margin:10px 0}
#add-input{flex:1;font:inherit;font-size:13px;padding:4px 6px;border-radius:6px;
  border:1px solid var(--color-border-primary,light-dark(#ccc,#555));background:transparent;color:inherit}
details{margin-top:10px;font-size:12px}
summary{cursor:pointer;font-weight:600}
#log{max-height:240px;overflow:auto;margin:6px 0;padding-left:0;list-style:none;
  font-family:var(--font-mono,ui-monospace,monospace)}
#log li{border-top:1px solid var(--color-border-secondary,light-dark(#e5e5e5,#3a3a3a));padding:3px 0}
#log pre,#context{margin:2px 0 0;white-space:pre-wrap;word-break:break-all;font-size:11px;
  color:var(--color-text-secondary,light-dark(#555,#bbb));max-height:160px;overflow:auto}
body[data-display-mode="fullscreen"] #log{max-height:50vh}
`;

const html = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>付箋ボード</title>
<style>${css}</style>
</head>
<body>
<header>
  <h1 id="title">付箋ボード</h1>
  <button id="display-mode" type="button" title="ui/request-display-mode">全画面</button>
  <button id="download" type="button" title="ui/download-file">.md で書き出す</button>
  <button id="kpt" type="button" title="ui/message">KPT でふりかえる</button>
  <button id="close" type="button" title="ui/notifications/request-teardown">ボードを閉じる</button>
</header>
<p id="status">接続しています…</p>
<ul id="board"></ul>
<form id="add-form">
  <input id="add-input" placeholder="付箋を追加" />
  <button type="submit">追加</button>
</form>
<details open>
  <summary>ログ（View と Host の間でやりとりしたもの）</summary>
  <ol id="log"></ol>
</details>
<details>
  <summary>今のホストコンテキスト（styles を除く）</summary>
  <pre id="context"></pre>
</details>
<script type="module">${script}</script>
</body>
</html>
`;

mkdirSync("dist", { recursive: true });
writeFileSync("dist/ui.html", html);
