import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { GAME_ENGINE_SCRIPT } from "@openbot/contracts/game-studio";

const compress = promisify(gzip);
const STYLE = [
  "html,body{margin:0;height:100%;overflow:hidden;background:#16141c;color:#eceaf2;font:15px/1.5 system-ui,sans-serif}",
  "canvas{display:block;outline:none}",
  "#game-loading,#game-failed{position:fixed;inset:0;display:grid;place-content:center;gap:16px;justify-items:center;padding:24px;text-align:center}",
  "#game-loading::before{content:'';width:28px;height:28px;border:3px solid #ffffff33;border-top-color:#fff;border-radius:50%;animation:turn 1s linear infinite}",
  "#game-loading p{margin:0;animation:show .3s 2s both}",
  "#game-failed,[data-game] #game-loading{display:none}",
  "[data-game=failed] #game-failed{display:grid}",
  "[data-game=failed] canvas{display:none}",
  "@keyframes turn{to{transform:rotate(1turn)}}",
  "@keyframes show{from{opacity:0}}",
].join("");

const PACK_START = '<script type="application/octet-stream" id="game-pack">';
const NOT_PACK_DATA = /[^A-Za-z0-9+/=]/u;
const SOURCE = /<meta name="game-source" content="([a-f0-9]{64})">/u;

export function htmlText(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
}

export function gamePageSource(html: string): string | undefined {
  return SOURCE.exec(html.slice(0, 1000))?.[1];
}

export function gamePageWithoutPack(html: string): string {
  const start = html.indexOf(PACK_START) + PACK_START.length;
  if (start < PACK_START.length) return html;
  const end = html.indexOf("</script>", start);
  if (end < 0 || NOT_PACK_DATA.test(html.slice(start, end))) return html;
  return html.slice(0, start) + html.slice(end);
}

export async function gamePage(pack: Uint8Array, source: string, text: { loading: string; failed: string }) {
  const data = (await compress(pack, { level: 9 })).toString("base64");
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="game-source" content="${source}"><style>${STYLE}</style></head>
<body><canvas id="canvas" tabindex="0"></canvas>
<div id="game-loading" role="status"><p>${htmlText(text.loading)}</p></div>
<div id="game-failed" role="alert">${htmlText(text.failed)}</div>
${PACK_START}${data}</script>
<script crossorigin="anonymous" src="${GAME_ENGINE_SCRIPT}" onerror="document.documentElement.dataset.game='failed'"></script>
</body></html>
`;
}
