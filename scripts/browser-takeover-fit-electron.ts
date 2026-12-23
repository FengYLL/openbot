import assert from "node:assert/strict";
import { createServer } from "node:http";
import { join } from "node:path";
import { redactText } from "@openbot/logging";
import { Effect } from "effect";
import { app, type BrowserWindow, nativeImage, type WebContents, webContents } from "electron";
import { z } from "zod";
import { BrowserHost } from "../src/backend/browser-host";
import { runCauseEffect } from "../src/backend/effect-boundary";
import type { DynamicToolCallParams } from "../src/backend/protocol";
import {
  argument,
  destroyFixture,
  fixturePaths,
  fixtureProgress,
  hiddenFixtureWindow,
  launchFixture,
  listenOnLoopback,
  writeFixtureReport,
} from "./browser-electron-fixture";

const { fixtureRoot, reportPath } = fixturePaths();
const runId = argument("run-id");
const { cases, phase, recordCases, currentPhase } = fixtureProgress(runId);
const PANEL = { x: 0, y: 0, width: 900, height: 700 };
const LOW_PANEL = { x: 0, y: 0, width: 900, height: 500 };
const PAGE = { width: 1500, height: 2000 };
const SUBMIT = { x: 1200, y: 1800 };
const CORNER = { x: PAGE.width - 20, y: PAGE.height - 20 };
const fitIn = (panel: { width: number; height: number }) =>
  Math.min(panel.width / PAGE.width, panel.height / PAGE.height);
const PREVIEW_EDGE = { x: 940, y: 300 };
const pageHits = z.array(z.string());

const page = `<!doctype html><meta charset="utf-8"><title>Verify</title>
<style>body{margin:0;background:#fff}button,i{position:fixed;margin:0;border:0}
#submit{left:1100px;top:1750px;width:200px;height:100px}
#edge{right:0;top:0;width:60px;height:900px;background:#f00}
#corner{right:0;bottom:0;width:60px;height:60px;background:#f00}</style>
<button id="submit">Submit code</button><i id="corner"></i><i id="edge"></i>
<script>window.hits=[];addEventListener("click",(event)=>hits.push(event.target.id||"page"),true);</script>`;

const server = createServer((_request, response) => {
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.end(page);
});

let browser: BrowserHost | undefined;
let window: BrowserWindow | undefined;
let calls = 0;

void launchFixture(fixtureRoot, main);

async function main(): Promise<void> {
  phase("entry-start");
  try {
    const origin = `http://127.0.0.1:${await listenOnLoopback(server)}`;
    await app.whenReady();
    window = hiddenFixtureWindow(1000, 800);
    const host = new BrowserHost(window, join(fixtureRoot, "downloads"), join(fixtureRoot, "tabs.json"));
    browser = host;
    const tool = async (name: string, args: DynamicToolCallParams["arguments"], hooks = {}) => {
      const result = await runCauseEffect(
        host.handleDynamicTool(
          {
            namespace: "openbot_browser",
            tool: name,
            arguments: args,
            ownerAgentId: "fixture-agent",
            threadId: "fixture-thread",
            turnId: "fixture-turn",
            callId: `fit-${++calls}`,
          },
          hooks,
        ),
      );
      assert.equal(result.success, true, `${name}: ${JSON.stringify(result.contentItems).slice(0, 400)}`);
      return result;
    };
    const show = (bounds: typeof PANEL) =>
      runCauseEffect(host.setVisible({ visible: true, bounds, target: "main", offersUserControl: true }));
    const contentsOf = (url: string) => {
      const contents = webContents.getAllWebContents().find((item) => item.getURL() === url);
      assert(contents, "Missing fixture contents.");
      return contents;
    };
    const open = async (width: number, height: number) => {
      const tab = await runCauseEffect(host.open(`${origin}/page-${++calls}`, "fixture-thread", "fixture-agent"));
      await runCauseEffect(host.activate(tab.id));
      await show(PANEL);
      await tool("set_environment", { tabId: tab.id, preset: "custom", width, height });
      return { id: tab.id, contents: contentsOf(tab.url) };
    };
    const submitButton = { kind: "css" as const, selector: "#submit" };

    phase("takeover");
    const { id, contents } = await open(PAGE.width, PAGE.height);
    assert.equal(await clicked(contents, SUBMIT, fitIn(PANEL)), "page", "The page was fitted before the takeover.");
    recordCases("agent-size-is-not-scaled-before-takeover");

    await runCauseEffect(host.beginTakeover(id));
    await untilClicked(contents, fitIn(PANEL));
    assert.deepEqual(await layout(contents), [PAGE.width, PAGE.height]);
    recordCases("takeover-shows-the-whole-page", "takeover-keeps-the-page-layout");

    await show(LOW_PANEL);
    await untilClicked(contents, fitIn(LOW_PANEL));
    await show(PANEL);
    await untilClicked(contents, fitIn(PANEL));
    recordCases("panel-resize-changes-the-scale");

    const preview = await runCauseEffect(host.capturePreview(id));
    const small = nativeImage.createFromDataURL(preview.dataUrl);
    assert(isRed(small, PREVIEW_EDGE), "The preview showed the page in a corner.");
    recordCases("preview-shows-the-whole-width");

    phase("live-view");
    let frame: { image: Uint8Array; width: number; height: number } | undefined;
    const stopView = await runCauseEffect(
      host.startView(id, (next) => {
        frame = next;
      }),
    );
    await until("a live view frame of the whole page", async () => {
      await contents.executeJavaScript(
        "window.turn = 1 - (window.turn ?? 0); document.body.style.outline = window.turn + 'px solid'",
      );
      if (!frame) return false;
      const image = nativeImage.createFromBuffer(Buffer.from(frame.image));
      const { width, height } = image.getSize();
      return isRed(image, { x: (CORNER.x * width) / PAGE.width, y: (CORNER.y * height) / PAGE.height });
    });
    await contents.executeJavaScript("hits.length = 0");
    for (const action of ["move", "down", "up"] as const) {
      await runCauseEffect(
        host.dispatchViewInput(id, {
          type: "pointer",
          action,
          ...SUBMIT,
          button: "left",
          clickCount: 1,
          deltaX: 0,
          deltaY: 0,
          modifiers: 0,
        }),
      );
    }
    await until("the live view click", async () => (await takeHits(contents)).includes("submit"));
    await runCauseEffect(stopView());
    await untilClicked(contents, fitIn(PANEL));
    recordCases("live-view-keeps-the-whole-page", "live-view-click-lands", "page-fits-again-after-live-view");

    phase("hand-back");
    await takeHits(contents);
    host.endTakeover(id);
    const shot = await tool("screenshot", { tabId: id });
    const picture = shot.contentItems.find((item) => item.type === "inputImage");
    assert(picture?.type === "inputImage", "Missing screenshot.");
    const full = nativeImage.createFromDataURL(picture.imageUrl);
    assert.deepEqual(full.getSize(), PAGE);
    assert(isRed(full, CORNER), "The agent screenshot after the takeover was scaled.");
    await tool("click", { tabId: id, target: submitButton });
    assert((await takeHits(contents)).includes("submit"), "The agent click after the takeover missed.");
    assert.equal(host.listTabs().find((tab) => tab.id === id)?.environment?.viewport.width, PAGE.width);
    recordCases("screenshot-after-takeover-is-full-size", "agent-click-after-takeover-lands", "saved-size-stays");

    phase("take-over");
    await runCauseEffect(host.takeUserControl(id, { kind: "local" }));
    await untilClicked(contents, fitIn(PANEL));
    await takeHits(contents);
    let waited = false;
    const agentClick = tool(
      "click",
      { tabId: id, target: submitButton },
      {
        onUserControl: (tabId: string) => {
          waited = true;
          return host.awaitUserControlRelease(tabId).pipe(Effect.as({ success: true, contentItems: [] }));
        },
      },
    );
    await until("the agent click to wait", () => waited);
    host.releaseUserControl(id);
    await agentClick;
    await tool("click", { tabId: id, target: submitButton });
    assert.deepEqual(await takeHits(contents), ["submit"]);
    recordCases("take-over-shows-the-whole-page", "agent-click-after-release-lands");

    phase("busy-agent");
    let stepEnded = false;
    const step = tool(
      "wait_for",
      { tabId: id, target: { kind: "css", selector: "#never" }, timeoutMs: 20_000 },
      { onUserControl: () => Effect.succeed({ success: true, contentItems: [] }) },
    ).finally(() => {
      stepEnded = true;
    });
    await until("the agent step to start", () => host.getControlState().sessions.length > 0);
    const taken = runCauseEffect(host.takeUserControl(id, { kind: "local" }));
    await untilClicked(contents, fitIn(PANEL));
    assert.equal(stepEnded, false, "The page was fitted only after the agent step.");
    await contents.executeJavaScript(
      "document.body.append(Object.assign(document.createElement('p'), { id: 'never', textContent: 'Now' }))",
    );
    await Promise.all([step, taken]);
    host.releaseUserControl(id);
    recordCases("take-over-during-an-agent-step-scales-at-once");

    phase("press");
    press(contents, { x: 100, y: 100 }, 1);
    await until("the press to hold the page", () => host.listTabs().some((tab) => tab.id === id && tab.userControl));
    assert.equal(await clicked(contents, SUBMIT, fitIn(PANEL)), "page", "A press changed the scale under the pointer.");
    await runCauseEffect(host.takeUserControl(id, { kind: "local" }));
    await untilClicked(contents, fitIn(PANEL));
    host.releaseUserControl(id);
    recordCases("press-does-not-scale", "take-over-after-press-scales");

    phase("teach");
    await runCauseEffect(host.startTeach(id, { kind: "local" }));
    await untilClicked(contents, fitIn(PANEL));
    await runCauseEffect(host.capturePreview(id));
    const steps = host.stopTeach(id, { kind: "local" }, true);
    assert(
      steps.some((step) => step.kind === "click" && step.name === "Submit code"),
      JSON.stringify(steps),
    );
    recordCases("teach-records-the-clicked-control");

    phase("hidden-panel");
    await runCauseEffect(host.beginTakeover(id));
    await untilClicked(contents, fitIn(PANEL));
    await runCauseEffect(host.setVisible({ visible: false, target: "main" }));
    await until("the hidden page to return to full size", async () => {
      const image = nativeImage.createFromDataURL((await runCauseEffect(host.capturePreview(id))).dataUrl);
      return isRed(image, PREVIEW_EDGE);
    });
    await show(PANEL);
    await untilClicked(contents, fitIn(PANEL));
    recordCases("hidden-and-shown-page-fits-again");

    phase("popup");
    await contents.executeJavaScript(`void window.open("${origin}/popup", "popup")`, true);
    await until("the popup", () => webContents.getAllWebContents().some((item) => item.getURL() === `${origin}/popup`));
    const popup = contentsOf(`${origin}/popup`);
    await until("the popup page", () => !popup.isLoading());
    await untilClicked(popup, fitIn(PANEL));
    const popupTab = host.listTabs().find((tab) => tab.url === `${origin}/popup`);
    assert(popupTab, "Missing popup tab.");
    await takeHits(popup);
    await tool("click", { tabId: popupTab.id, target: submitButton });
    assert.deepEqual(await takeHits(popup), ["submit"]);
    host.endTakeover(id);
    recordCases("popup-of-a-takeover-fits", "agent-click-in-the-popup-lands");

    phase("small-page");
    const smallPage = await open(640, 600);
    await runCauseEffect(host.beginTakeover(smallPage.id));
    await smallPage.contents.executeJavaScript(
      "document.getElementById('submit').style.cssText = 'left:400px;top:400px'",
    );
    assert.equal(await clicked(smallPage.contents, { x: 500, y: 450 }, 1), "submit");
    host.endTakeover(smallPage.id);
    recordCases("small-page-is-not-enlarged");

    await writeFixtureReport(reportPath, {
      status: "passed",
      runId,
      sourceSha: argument("source-sha"),
      harnessRuntime: argument("harness-runtime"),
      bunVersion: argument("bun-version"),
      electron: process.versions.electron,
      cases,
    });
  } catch (error) {
    await writeFixtureReport(reportPath, {
      status: "failed",
      runId,
      phase: currentPhase(),
      cases,
      reason: redactText(String(error)),
    });
    process.exitCode = 1;
  } finally {
    phase("native-cleanup");
    await destroyFixture(browser, window);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    app.exit(Number(process.exitCode ?? 0));
  }
}

function press(contents: WebContents, at: { x: number; y: number }, scale: number): void {
  const place = { x: Math.round(at.x * scale), y: Math.round(at.y * scale) };
  contents.sendInputEvent({ type: "mouseMove", ...place });
  contents.sendInputEvent({ type: "mouseDown", ...place, button: "left", clickCount: 1 });
  contents.sendInputEvent({ type: "mouseUp", ...place, button: "left", clickCount: 1 });
}

async function takeHits(contents: WebContents): Promise<string[]> {
  return pageHits.parse(await contents.executeJavaScript("window.hits.splice(0)"));
}

async function clicked(contents: WebContents, at: { x: number; y: number }, scale: number): Promise<string> {
  await takeHits(contents);
  let hit: string | undefined;
  await until("a click on the page", async () => {
    press(contents, at, scale);
    await contents.executeJavaScript(
      "new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))",
    );
    hit = (await takeHits(contents)).at(-1);
    return hit !== undefined;
  });
  return hit ?? "";
}

function untilClicked(contents: WebContents, scale: number): Promise<void> {
  return until(
    `the Submit button at scale ${scale}`,
    async () => (await clicked(contents, SUBMIT, scale)) === "submit",
  );
}

async function layout(contents: WebContents): Promise<number[]> {
  return z.array(z.number()).parse(await contents.executeJavaScript("[innerWidth, innerHeight]"));
}

function pixel(image: Electron.NativeImage, at: { x: number; y: number }): [number, number, number] {
  const { width } = image.getSize();
  const offset = (Math.floor(at.y) * width + Math.floor(at.x)) * 4;
  const bitmap = image.toBitmap();
  return [bitmap[offset + 2] ?? 0, bitmap[offset + 1] ?? 0, bitmap[offset] ?? 0];
}

function isRed(image: Electron.NativeImage, at: { x: number; y: number }): boolean {
  const [red, green, blue] = pixel(image, at);
  return red > 200 && green < 80 && blue < 80;
}

async function until(label: string, ready: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (await ready()) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error(`Timed out waiting for ${label}.`);
}
