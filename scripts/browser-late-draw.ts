import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { z } from "zod";
import type { BrowserHost } from "../src/backend/browser-host";
import { runCauseEffect } from "../src/backend/effect-boundary";
import type { DynamicToolCallParams } from "../src/backend/protocol";
import { parseBrowserToolText } from "./browser-snapshot-text";

const ROOT = "/late-draw/";
const DRAW_ORDERS = `document.querySelector("main").innerHTML = "<button type='button'>Orders</button>"`;
const HTML = "text/html; charset=utf-8";

const PICTURE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const page = (main: string, script: string) =>
  `<!doctype html><meta charset="utf-8"><title>Admin</title><main>${main}</main><script>${script}</script>`;
const afterFetch = (ms: number, script: string) => page("", `fetch("${ROOT}data-${ms}").then(() => { ${script}; });`);

const START = page("<button type='button'>Start</button>", "");
const PAGES: Record<string, string> = {
  start: START,
  fetch: afterFetch(1_200, DRAW_ORDERS),
  "same-address-twice": afterFetch(700, `fetch("${ROOT}data-700").then(() => { ${DRAW_ORDERS}; })`),
  "style-first": page(
    "",
    `setTimeout(() => document.head.append(document.createElement("style")), 200);
     setTimeout(() => { ${DRAW_ORDERS}; }, 480);`,
  ),
  "late-script": page(
    "",
    `addEventListener("load", () => setTimeout(() => {
       const script = document.createElement("script");
       script.src = "${ROOT}orders.js";
       document.head.append(script);
     }, 50));`,
  ),
  "after-limit": afterFetch(6_000, DRAW_ORDERS),
  redirect: afterFetch(1_100, `location.replace("${ROOT}slow-start")`),
  "slow-next-page": afterFetch(1_000, `location.href = "${ROOT}slowest-start"`),
  "redirect-twice": afterFetch(1_000, `location.replace("${ROOT}redirect-next")`),
  "redirect-next": afterFetch(1_000, `location.replace("${ROOT}start")`),
  "late-check": afterFetch(
    1_000,
    `document.querySelector("main").innerHTML = "<iframe src='${ROOT}hcaptcha.com/checkbox' style='width:300px;height:80px'></iframe>"`,
  ),
  "hcaptcha.com/checkbox": `<!doctype html><meta charset="utf-8"><label><input type="checkbox">I am human</label>`,
  empty: page("", ""),
  logo: page(`<img src="${ROOT}picture" width="200" height="100">`, ""),
  "text-only": page("Only text", `fetch("${ROOT}data-20000").catch(() => undefined);`),
};

const DRAWN: Record<string, string> = {
  fetch: "Orders",
  "same-address-twice": "Orders",
  "style-first": "Orders",
  "late-script": "Orders",
  redirect: "Start",
  "redirect-twice": "Start",
};

const snapshotSchema = z.object({
  tabId: z.string(),
  loading: z.boolean(),
  text: z.string(),
  elements: z.array(z.object({ name: z.string() })),
  emptyPageNote: z.string().optional(),
  challenge: z.object({ status: z.string() }).optional(),
});

export function answerLateDraw(pathname: string, response: ServerResponse): boolean {
  if (!pathname.startsWith(ROOT)) return false;
  const name = pathname.slice(ROOT.length);
  const answer = (type: string, body: string | Buffer, delayMs: number) => {
    response.setHeader("content-type", type);
    setTimeout(() => response.end(body), delayMs).unref();
  };
  if (name.startsWith("data-")) answer("text/plain", "ready", Number(name.slice("data-".length)));
  else if (name === "orders.js") answer("text/javascript; charset=utf-8", DRAW_ORDERS, 1_000);
  else if (name === "slow-start") answer(HTML, START, 700);
  else if (name === "slowest-start") answer(HTML, START, 8_000);
  else if (name === "picture") answer("image/png", PICTURE, 0);
  else answer(HTML, PAGES[name] ?? "", 0);
  return true;
}

export async function runLateDrawScenario(browser: BrowserHost, origin: string): Promise<void> {
  const milliseconds: Record<string, number> = {};
  const call = async (tool: string, args: DynamicToolCallParams["arguments"]) => {
    const callId = `late-draw-${crypto.randomUUID()}`;
    const result = await runCauseEffect(
      browser.handleDynamicTool({
        namespace: "openbot_browser",
        tool,
        arguments: args,
        ownerAgentId: "smoke-bot",
        threadId: "smoke-thread",
        turnId: callId,
        callId,
      }),
    );
    const item = result.contentItems.find((content) => content.type === "inputText");
    assert(item?.type === "inputText", `${tool} returned no text.`);
    return { success: result.success, text: item.text };
  };
  const read = async (tool: string, args: DynamicToolCallParams["arguments"]) => {
    const started = Date.now();
    const result = await call(tool, args);
    assert(result.success, result.text);
    const snapshot = snapshotSchema.parse(parseBrowserToolText(result.text));
    return { ...snapshot, names: snapshot.elements.map((element) => element.name), ms: Date.now() - started };
  };
  const withTab = async (
    run: (navigate: (name: string) => ReturnType<typeof read>, tabId: string) => Promise<void>,
  ) => {
    const { tabId } = await read("open", { url: `${origin}${ROOT}start` });
    try {
      await run(async (name) => {
        const result = await read("navigate", { tabId, url: `${origin}${ROOT}${name}` });
        milliseconds[name] = result.ms;
        return result;
      }, tabId);
    } finally {
      await runCauseEffect(browser.close(tabId));
    }
  };

  const slowNextPage = withTab(async (_navigate, tabId) => {
    const moved = await call("navigate", { tabId, url: `${origin}${ROOT}slow-next-page` });
    assert(!moved.success && moved.text.includes("Page navigated"), `A slow next page gave: ${moved.text}`);
    const arrived = await read("wait_for", { tabId, text: "Start", timeoutMs: 15_000 });
    assert.deepEqual(arrived.names, ["Start"], "The browser stopped a slow next page.");
  });
  await Promise.all(
    Object.entries(DRAWN).map(([name, button]) =>
      withTab(async (navigate) => {
        const drawn = await navigate(name);
        assert.deepEqual(drawn.names, [button], `navigate did not wait for the ${name} page.`);
        assert.equal(drawn.emptyPageNote, undefined, `The drawn ${name} page has the empty page note.`);
      }),
    ),
  );

  await withTab(async (navigate, tabId) => {
    const undrawn = await navigate("after-limit");
    assert.deepEqual([undrawn.names, undrawn.loading], [[], false]);
    assert(undrawn.emptyPageNote?.includes("wait_for"), "An empty page has no note.");
    assert(undrawn.ms < 4_500, `An empty page waited past the limit: ${undrawn.ms} ms.`);
    const again = await read("snapshot", { tabId, image: "never", full: true });
    assert(again.emptyPageNote, "A second read of the empty page has no note.");
    assert(again.ms < 1_000, `An empty page waited again: ${again.ms} ms.`);
    const drawn = await read("wait_for", { tabId, text: "Orders", timeoutMs: 15_000 });
    assert.deepEqual(drawn.names, ["Orders"]);
    assert.equal(drawn.emptyPageNote, undefined, "The note stayed after the page was drawn.");

    const check = await navigate("late-check");
    assert.equal(check.challenge?.status, "needs-user", "A bot check that a page draws late was not reported.");
    assert.equal(check.emptyPageNote, undefined, "A bot check has the empty page note.");

    const idle = await navigate("empty");
    assert(idle.emptyPageNote, "An idle empty page has no note.");
    assert(idle.ms < 1_800, `An idle empty page waited: ${idle.ms} ms.`);
    const picture = await navigate("picture");
    assert.equal(picture.emptyPageNote, undefined, "A picture has the empty page note.");
    const logo = await navigate("logo");
    assert(logo.emptyPageNote?.includes("screenshot"), "A page with only a picture has no screenshot step.");
    const textOnly = await navigate("text-only");
    assert.deepEqual([textOnly.text, textOnly.emptyPageNote], ["Only text", undefined]);
    assert(textOnly.ms < 2_000, `A page with text waited for its open request: ${textOnly.ms} ms.`);
  });

  await slowNextPage;
  await mkdir(".openbot-build", { recursive: true });
  await writeFile(".openbot-build/browser-late-draw.json", JSON.stringify({ milliseconds }, null, 2));
}
