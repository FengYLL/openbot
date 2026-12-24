import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import {
  BROWSER_VIEW_DIALOG_QUERY,
  BROWSER_VIEW_FILE_CHOOSER_QUERY,
  type BrowserViewDialog,
  type BrowserViewFileChooser,
  decodeBrowserViewHostMessage,
  encodeBrowserViewInput,
} from "@openbot/contracts/team-protocol/browser-view-v1";
import { sourceText } from "@openbot/i18n/source";
import { redactText } from "@openbot/logging";
import { Effect } from "effect";
import {
  app,
  type BaseWindow,
  type BrowserWindow,
  dialog,
  type MessageBoxOptions,
  type MessageBoxReturnValue,
  type WebContents,
  webContents,
} from "electron";
import { z } from "zod";
import { BrowserUploads } from "../src/backend/agent/browser-uploads";
import { BrowserHost } from "../src/backend/browser-host";
import { runCauseEffect } from "../src/backend/effect-boundary";
import type { DynamicToolCallParams, DynamicToolResult } from "../src/backend/protocol";
import { BrowserViewGateway } from "../src/main/browser-view-gateway";
import { browserPageRefusalText } from "../src/main/team-api/browser-page-refusal";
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
const pagePreload = argument("page-preload");
const runId = argument("run-id");

const { cases, phase, recordCases, currentPhase } = fixtureProgress(runId);
const THREAD_ID = "fixture-thread";
const TURN_ID = "fixture-turn";
const STATE_WAIT_MS = 10_000;
const VIEW_TOKEN = "fixture-view-token";
const VIEW_MEMBER = "fixture-member";

const PAGE = `<!doctype html><meta charset="utf-8"><title>start</title>
<button id="confirm" onclick="document.title = 'confirm:' + confirm('Delete the test item?')">Confirm</button>
<button id="alert" onclick="alert('Saved'); document.title = 'alert:done'">Alert</button>
<button id="chain" onclick="if (confirm('First?')) alert('Second'); document.title = 'chain:done'">Chain</button>
<button id="secret" onclick="document.title = 'secret:' + confirm('Use password=hunter2 here?')">Secret</button>
<button id="later" onclick="setTimeout(() => { document.title = 'later:' + confirm('Later?') })">Later</button>
<button id="prompt" onclick="document.title = 'prompt:' + prompt('Name?')">Prompt</button>
<button id="prompt-loop" onclick="let name = null; let tries = 0; try { while (!name) { name = prompt('Name?'); tries += 1; } } finally { document.title = 'prompt-loop:' + tries; }">Prompt loop</button>
<button id="prompt-alert-loop" onclick="let name = null; let tries = 0; try { while (!name) { name = prompt('Name?'); tries += 1; if (!name) { alert('Name is required'); const until = performance.now() + 400; while (performance.now() < until) {} } } } finally { document.title = 'prompt-alert-loop:' + tries; }">Prompt alert loop</button>
<button id="prompt-fetch-loop" onclick="let tries = 0; (async () => { let ok = false; while (!ok) { prompt('Password?'); tries += 1; ok = (await fetch('/check')).ok; } })().catch(() => { document.title = 'prompt-fetch-loop:' + tries; })">Prompt fetch loop</button>
<button id="prompt-optional" onclick="const note = prompt('Note (optional)') || ''; fetch('/status?note=' + note, { method: 'POST' }).then(() => { document.title = 'status:contacted'; })">Mark as contacted</button>
<form action="/done" onsubmit="return confirm('Send the form?')"><button id="submit">Send</button></form>`;

const FILES_PAGE = `<!doctype html><meta charset="utf-8"><title>start</title>
<button id="upload" style="width: 200px; height: 60px" onclick="document.getElementById('file').click()">Upload</button>
<input id="file" type="file" multiple accept="image/*,.txt" hidden
  oncancel="document.title = 'cancelled'"
  onchange="Promise.all([...this.files].map(async (file) => file.name + '=' + await file.text())).then((files) => { document.title = 'files:' + files.join(','); })">`;

const UNSAVED_PAGE = `<!doctype html><meta charset="utf-8"><title>unsaved</title>
<input id="note"><a id="leave" href="/done">Leave</a><a id="jump" href="#below">Jump</a><p id="below">Below</p>
<script>window.guard = (event) => event.preventDefault(); addEventListener("beforeunload", guard);</script>`;

const SIGN_IN_PASSWORD = "Fixture-pass-41";
const SIGN_IN_PAGE = `<!doctype html><meta charset="utf-8"><title>sign-in</title>
<form onsubmit="return false"><input id="user" autocomplete="username" value="fixture">
<input id="pw" type="password" autocomplete="current-password">
<button id="go" type="button" onclick="alert('Wrong password ' + document.getElementById('pw').value); document.title = 'refused'">Sign in</button></form>`;

let passwordChecks = 0;
let gateLoads = 0;
let statusSaves = 0;

const server = createServer((request, response) => {
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  if (request.url === "/sign-in") response.end(SIGN_IN_PAGE);
  else if (request.url === "/check") {
    passwordChecks += 1;
    response.statusCode = 403;
    response.end();
  } else if (request.url === "/status?note=" && request.method === "POST") {
    statusSaves += 1;
    response.end();
  } else if (request.url === "/framed")
    response.end('<!doctype html><meta charset="utf-8"><title>framed</title><iframe src="/inner"></iframe>');
  else if (request.url === "/inner")
    response.end(
      `<!doctype html><meta charset="utf-8"><title>inner</title><button onclick="document.title = 'inner:' + prompt('Name?')">Ask in frame</button><button onclick="let tries = 0; try { while (tries < 1000 && prompt('Name?') === null) tries += 1; } finally { document.title = 'inner-loop:' + tries; }">Ask again in frame</button>`,
    );
  else if (request.url === "/gate") {
    gateLoads += 1;
    response.end(
      `<!doctype html><meta charset="utf-8"><title>gate</title><script>if (prompt('Password?') !== 'secret') location.reload();</script>`,
    );
  } else if (request.url === "/done") response.end('<!doctype html><meta charset="utf-8"><title>done</title>');
  else if (request.url === "/greet")
    response.end("<!doctype html><title>start</title><script>alert('Welcome'); document.title = 'greeted'</script>");
  else if (request.url?.startsWith("/unsaved")) response.end(UNSAVED_PAGE);
  else if (request.url?.startsWith("/files")) response.end(FILES_PAGE);
  else response.end(PAGE);
});

interface NativeBox {
  message: string;
  aborted: boolean;
  answer: (response: number) => void;
}
const boxes: NativeBox[] = [];
const boxListeners = new Set<() => void>();
dialog.showMessageBox = (...args: Array<BaseWindow | MessageBoxOptions>): Promise<MessageBoxReturnValue> => {
  const options = args.find((item): item is MessageBoxOptions => "message" in item);
  return new Promise((resolve) => {
    const box: NativeBox = {
      message: options?.message ?? "",
      aborted: false,
      answer: (response) => resolve({ response, checkboxChecked: false }),
    };
    options?.signal?.addEventListener(
      "abort",
      () => {
        box.aborted = true;
        resolve({ response: options.cancelId ?? 0, checkboxChecked: false });
      },
      { once: true },
    );
    boxes.push(box);
    for (const listener of boxListeners) listener();
  });
};

let browser: BrowserHost | undefined;
let window: BrowserWindow | undefined;
let sequence = 0;

void launchFixture(fixtureRoot, main);

async function main(): Promise<void> {
  phase("entry-start");
  try {
    const fixturePort = await listenOnLoopback(server);
    const origin = `http://127.0.0.1:${fixturePort}`;
    await app.whenReady();
    phase("electron-ready");
    window = hiddenFixtureWindow();
    browser = new BrowserHost(window, join(fixtureRoot, "downloads"), join(fixtureRoot, "tabs.json"), { pagePreload });
    const host = browser;

    const call = (
      tool: string,
      args: DynamicToolCallParams["arguments"],
      turnId = TURN_ID,
    ): Promise<DynamicToolResult> =>
      Effect.runPromise(
        host.handleDynamicTool({
          namespace: "openbot_browser",
          tool,
          arguments: args,
          ownerAgentId: "fixture-agent",
          threadId: THREAD_ID,
          turnId,
          callId: `dialogs-${++sequence}`,
        } satisfies DynamicToolCallParams),
      );
    const text = (result: DynamicToolResult): string => {
      const item = result.contentItems.find((content) => content.type === "inputText");
      assert(item?.type === "inputText", "Missing tool result text.");
      return item.text;
    };
    const dialogResult = z.object({
      tabId: z.string(),
      dialog: z.object({ id: z.string().optional(), type: z.enum(["alert", "confirm"]), message: z.string() }),
      note: z.string(),
    });
    const parsedDialog = (result: DynamicToolResult) => {
      assert.equal(result.success, true, text(result));
      return dialogResult.parse(JSON.parse(text(result)));
    };
    const agentDialog = (result: DynamicToolResult) => {
      const parsed = parsedDialog(result);
      assert(parsed.dialog.id, "The agent got no dialog id. Check Electron's -cancel-dialogs listener.");
      return { ...parsed.dialog, id: parsed.dialog.id };
    };
    const failure = (result: DynamicToolResult, pattern: RegExp) => {
      assert.equal(result.success, false, "The tool call did not fail.");
      assert.match(text(result), pattern);
    };
    const click = (tabId: string, selector: string, turnId = TURN_ID) =>
      call("click", { tabId, target: { kind: "css", selector } }, turnId);
    const answer = (tabId: string, dialogId: string, accept: boolean, turnId = TURN_ID) =>
      call("handle_dialog", { tabId, dialogId, accept }, turnId);
    const open = async (path = `/page-${++sequence}`): Promise<{ tabId: string; contents: WebContents }> => {
      const tab = await runCauseEffect(host.open(`${origin}${path}`, THREAD_ID, "fixture-agent"));
      const contents = webContents.getAllWebContents().find((item) => item.getURL() === tab.url);
      assert(contents, "Missing fixture contents.");
      return { tabId: tab.id, contents };
    };
    const title = async (contents: WebContents) => String(await contents.executeJavaScript("document.title"));

    phase("cases");

    {
      const { tabId, contents } = await open();
      const box = nextBox();
      const opened = agentDialog(await click(tabId, "#confirm"));
      assert.equal(opened.type, "confirm");
      assert.equal(opened.message, "Delete the test item?");
      recordCases("action-returns-dialog");
      assert.equal((await box).message, "Delete the test item?");
      assert.equal((await box).aborted, false);
      recordCases("native-box-shown-for-person");
      const refused = await call("snapshot", { tabId, image: "never" });
      failure(refused, /Answer it first with handle_dialog/);
      assert.match(text(refused), new RegExp(opened.id));
      recordCases("other-tool-refused-while-open");
      failure(await answer(tabId, opened.id, true, "other-turn"), /Only a person can answer/);
      recordCases("other-turn-cannot-answer");
      failure(await answer(tabId, "not-a-dialog", true), /This dialog is closed/);
      recordCases("unknown-dialog-id-refused");
      const answered = await answer(tabId, opened.id, true);
      assert.equal(answered.success, true, text(answered));
      assert.equal(JSON.parse(text(answered)).answered, "accepted");
      assert.equal(await title(contents), "confirm:true");
      recordCases("accept-presses-ok");
      assert.equal((await box).aborted, true, "Electron's box stayed open after the answer.");
      recordCases("native-box-closed-after-answer");

      const dismissed = agentDialog(await click(tabId, "#confirm"));
      assert.equal(JSON.parse(text(await answer(tabId, dismissed.id, false))).answered, "dismissed");
      assert.equal(await title(contents), "confirm:false");
      recordCases("dismiss-presses-cancel");

      const alert = agentDialog(await click(tabId, "#alert"));
      assert.equal(alert.type, "alert");
      assert.equal((await answer(tabId, alert.id, true)).success, true);
      assert.equal(await title(contents), "alert:done");
      recordCases("alert-answered");

      const first = agentDialog(await click(tabId, "#chain"));
      const second = agentDialog(await answer(tabId, first.id, true));
      assert.equal(second.type, "alert");
      assert.equal(second.message, "Second");
      assert.notEqual(second.id, first.id);
      assert.equal((await answer(tabId, second.id, true)).success, true);
      assert.equal(await title(contents), "chain:done");
      recordCases("chained-dialog-returned");

      const later = agentDialog(await click(tabId, "#later"));
      assert.equal(later.message, "Later?");
      assert.equal((await answer(tabId, later.id, true)).success, true);
      assert.equal(await title(contents), "later:true");
      recordCases("dialog-after-input-returned");

      const secret = agentDialog(await click(tabId, "#secret"));
      assert(!secret.message.includes("hunter2"), "The dialog text kept a secret.");
      assert.match(secret.message, /\[redacted\]/);
      assert.equal((await answer(tabId, secret.id, false)).success, true);
      recordCases("dialog-text-redacted");

      const prompt = await click(tabId, "#prompt");
      assert.equal(prompt.success, true, text(prompt));
      assert.equal(JSON.parse(text(prompt)).dialog, undefined, "The agent got a prompt dialog.");
      assert.doesNotMatch(text(prompt), /prompt\(\) is not supported/);
      assert.match(text(prompt), /page got Cancel and may have continued.*Check the page before you report the result/);
      assert.equal(await title(contents), "prompt:null");
      assert.equal(
        await contents.executeJavaScript("prompt.toString()"),
        "function prompt() { [native code] }",
        "The page can see that OpenBot replaced prompt.",
      );
      recordCases("prompt-not-claimed", "prompt-cancels-with-agent-note");

      const submit = agentDialog(await click(tabId, "#submit"));
      const submitted = await answer(tabId, submit.id, true);
      assert.equal(submitted.success, true, text(submitted));
      assert.match(JSON.parse(text(submitted)).url, /\/done\??$/);
      recordCases("form-navigation-kept-after-accept");

      const greeting = agentDialog(await call("navigate", { tabId, url: `${origin}/greet` }));
      assert.equal(greeting.message, "Welcome");
      const greeted = await answer(tabId, greeting.id, true);
      assert.equal(greeted.success, true, text(greeted));
      assert.equal(await title(contents), "greeted");
      recordCases("dialog-during-navigation-returned");
    }

    {
      const { tabId, contents } = await open();
      const loop = await click(tabId, "#prompt-loop");
      assert.equal(loop.success, true, text(loop));
      assert.match(text(loop), /cannot show this pop-up/);
      assert.equal(await title(contents), "prompt-loop:3");
      const after = await call("snapshot", { tabId, image: "never" });
      assert.equal(after.success, true, text(after));
      recordCases("prompt-retry-loop-ends");
    }

    {
      const { tabId, contents } = await open();
      let result = await click(tabId, "#prompt-alert-loop");
      let alerts = 0;
      while (JSON.parse(text(result)).dialog !== undefined) {
        alerts += 1;
        assert.ok(alerts <= 3, "The prompt and alert loop did not end.");
        const required = agentDialog(result);
        assert.equal(required.message, "Name is required");
        result = await answer(tabId, required.id, true);
      }
      assert.equal(alerts, 3);
      assert.equal(await title(contents), "prompt-alert-loop:3");
      recordCases("prompt-alert-loop-ends");
    }

    {
      const { tabId, contents } = await open();
      const checksBefore = passwordChecks;
      assert.equal((await click(tabId, "#prompt-fetch-loop")).success, true);
      await waitUntil(async () => (await title(contents)).startsWith("prompt-fetch-loop:"));
      assert.equal(await title(contents), "prompt-fetch-loop:3");
      assert.equal(passwordChecks - checksBefore, 3);
      recordCases("prompt-async-retry-loop-ends");
    }

    {
      const { tabId, contents } = await open();
      const framed = await call("navigate", { tabId, url: `${origin}/framed` });
      assert.equal(framed.success, true, text(framed));
      const innerReady = async () => {
        const inner = contents.mainFrame.frames[0];
        if (!inner?.url.endsWith("/inner")) return false;
        return (await inner.executeJavaScript("document.readyState")) === "complete";
      };
      await waitUntil(innerReady);
      const inner = contents.mainFrame.frames[0];
      assert.ok(inner, "Missing the inner frame.");
      assert.equal(await inner.executeJavaScript("prompt.toString()"), "function prompt() { [native code] }");
      assert.equal(
        await inner.executeJavaScript(
          "(() => { try { return String(prompt('Name?')); } catch (error) { return error.message; } })()",
        ),
        "prompt() is not supported.",
        "A frame got a prompt answer with no user input.",
      );
      recordCases("prompt-in-loaded-frame-throws-with-no-input");
      const asked = await call("click", { tabId, target: { kind: "role", role: "button", name: "Ask in frame" } });
      assert.equal(asked.success, true, text(asked));
      assert.equal(await inner.executeJavaScript("document.title"), "inner:null");
      assert.match(text(asked), /cannot show this pop-up/);
      recordCases("prompt-in-loaded-frame-cancels");
      const askedAgain = await call("click", {
        tabId,
        target: { kind: "role", role: "button", name: "Ask again in frame" },
      });
      assert.equal(askedAgain.success, true, text(askedAgain));
      assert.equal(await inner.executeJavaScript("document.title"), "inner-loop:3");
      recordCases("prompt-retry-loop-in-loaded-frame-ends");
    }

    {
      const { tabId } = await open();
      const loadsBefore = gateLoads;
      const gate = await call("navigate", { tabId, url: `${origin}/gate` });
      assert.equal(gate.success, true, text(gate));
      const gateSnapshot = await call("snapshot", { tabId, image: "never" });
      assert.equal(gateSnapshot.success, true, text(gateSnapshot));
      assert.equal(gateLoads - loadsBefore, 1, "A prompt() while the page loads made it reload again.");
      assert.match(`${text(gate)}\n${text(gateSnapshot)}`, /cannot show this pop-up/);
      assert.match(`${text(gate)}\n${text(gateSnapshot)}`, /its action did not finish/);
      recordCases("prompt-at-load-reload-gate-stops");
    }

    {
      const { tabId, contents } = await open();
      const savesBefore = statusSaves;
      const optional = await click(tabId, "#prompt-optional");
      assert.equal(optional.success, true, text(optional));
      await waitUntil(async () => (await title(contents)) === "status:contacted");
      assert.equal(statusSaves - savesBefore, 1);
      assert.match(text(optional), /may have continued without the text/);
      assert.doesNotMatch(text(optional), /did not finish/);
      recordCases("prompt-optional-note-save-not-reported-as-failed");
    }

    {
      const { tabId, contents } = await open();
      const script = await call("run_script", { tabId, script: "await click('#confirm'); return 'after';" });
      assert.equal(script.success, false);
      const run = z
        .object({ status: z.literal("dialog"), dialog: z.object({ id: z.string() }) })
        .parse(JSON.parse(text(script)));
      assert.equal((await answer(tabId, run.dialog.id, true)).success, true);
      assert.equal(await title(contents), "confirm:true");
      recordCases("run-script-stops-at-dialog");
    }

    {
      const { tabId, contents } = await open();
      const box = nextBox();
      const opened = agentDialog(await click(tabId, "#confirm"));
      host.endControl(THREAD_ID, TURN_ID);
      assert.equal((await box).aborted, false, "The turn end closed Electron's box.");
      failure(await answer(tabId, opened.id, true, "turn-2"), /Only a person can answer/);
      const personRefusal = await call("snapshot", { tabId, image: "never" }, "turn-2");
      failure(personRefusal, /only a person can answer it/);
      assert.match(text(personRefusal), /A confirm dialog .*"Delete the test item\?"/);
      assert(!text(personRefusal).includes(opened.id), "The agent got the id of a person's dialog.");
      recordCases("turn-end-hands-off");
      (await box).answer(0);
      await waitUntil(async () => (await title(contents)) === "confirm:true");
      recordCases("person-answers-after-handoff");
      await waitUntil(async () => (await call("snapshot", { tabId, image: "never" }, "turn-2")).success);
      recordCases("tools-work-after-person-answer");
    }

    {
      const { contents } = await open();
      const box = nextBox();
      const clicked = contents.executeJavaScript("document.getElementById('confirm').click()", true);
      assert.equal((await box).aborted, false);
      (await box).answer(1);
      await clicked;
      assert.equal(await title(contents), "confirm:false");
      recordCases("person-dialog-stays-native");
    }

    {
      const { tabId, contents } = await open();
      const box = nextBox();
      await contents.executeJavaScript(
        "setTimeout(() => { alert('Session expired password=hunter2'); document.title = 'noticed' })",
      );
      await waitUntil(async () => (await title(contents)) === "noticed");
      assert.equal((await box).aborted, true, "Electron's box stayed open after the page alert.");
      recordCases("page-alert-accepted-in-agent-tab");
      const snapshot = await call("snapshot", { tabId, image: "never" });
      assert.equal(snapshot.success, true, text(snapshot));
      assert.match(text(snapshot), /Session expired/);
      assert(!text(snapshot).includes("hunter2"), "The alert text kept a secret.");
      recordCases("page-alert-reported-to-agent");
    }

    {
      const { tabId, contents } = await open("/sign-in");
      const box = nextBox();
      const secret = await runCauseEffect(
        host.prepareSecret({
          namespace: "openbot_browser",
          tool: "submit_secret",
          arguments: {
            tabId,
            method: "password",
            targets: [{ kind: "css", selector: "#pw" }],
            submission: "click",
            submitTarget: { kind: "css", selector: "#go" },
          },
          ownerAgentId: "fixture-agent",
          threadId: THREAD_ID,
          turnId: TURN_ID,
          callId: `dialogs-${++sequence}`,
        }),
      );
      assert.equal(await runCauseEffect(secret.submit(SIGN_IN_PASSWORD, false)), "submitted");
      assert.equal(await title(contents), "refused");
      assert.equal((await box).aborted, true, "Electron's box stayed open after the sign-in alert.");
      recordCases("secure-submit-alert-accepted");
      const alert = secret.pageAlert();
      assert.match(alert ?? "", /Wrong password/);
      assert(!alert?.includes(SIGN_IN_PASSWORD), "The sign-in alert text kept the password.");
      recordCases("secure-submit-alert-returned-without-secret");
      const snapshot = await call("snapshot", { tabId, image: "never" });
      assert.equal(snapshot.success, true, text(snapshot));
      assert(!text(snapshot).includes(SIGN_IN_PASSWORD), "The snapshot kept the password.");
      recordCases("secure-submit-tab-usable-after-alert");
    }

    {
      const { tabId, contents } = await open();
      await runCauseEffect(host.activate(tabId));
      await runCauseEffect(host.setVisible({ visible: true, bounds: { x: 0, y: 0, width: 800, height: 600 } }));
      contents.focus();
      const shownBefore = boxes.length;
      const box = nextBox();
      let personKeySeen = false;
      const notePersonKey = (_event: Electron.Event, input: Electron.Input) => {
        if (input.type === "keyDown") personKeySeen = true;
      };
      contents.on("before-input-event", notePersonKey);
      phase("person-input-alert-key");
      contents.sendInputEvent({ type: "keyDown", keyCode: "Space" });
      contents.sendInputEvent({ type: "keyUp", keyCode: "Space" });
      await waitUntil(async () => personKeySeen);
      contents.off("before-input-event", notePersonKey);
      phase("person-input-alert-open");
      await contents.executeJavaScript("setTimeout(() => document.getElementById('alert').click())");
      await waitUntil(async () => boxes.length > shownBefore);
      phase("cases");
      assert.equal((await box).aborted, false, "A person's alert in an agent tab got OK with no person.");
      (await box).answer(0);
      await waitUntil(async () => (await title(contents)) === "alert:done");
      await runCauseEffect(host.setVisible({ visible: false }));
      recordCases("person-input-alert-in-agent-tab-stays-native");
    }

    {
      const tab = await runCauseEffect(host.open(`${origin}/person-${++sequence}`));
      const contents = webContents.getAllWebContents().find((item) => item.getURL() === tab.url);
      assert(contents, "Missing person tab contents.");
      const box = nextBox();
      const shown = contents.executeJavaScript("alert('Hello'); document.title = 'person:alert'", true);
      assert.equal((await box).aborted, false);
      (await box).answer(0);
      await shown;
      assert.equal(await title(contents), "person:alert");
      recordCases("person-tab-alert-stays-native");
      await runCauseEffect(host.close(tab.id));
    }

    {
      const { tabId, contents } = await open();
      contents.debugger.attach("1.3");
      await contents.debugger.sendCommand("Page.enable");
      const box = nextBox();
      const opened = parsedDialog(await click(tabId, "#confirm", "turn-3"));
      assert.equal(opened.dialog.id, undefined, "The agent got a dialog of another debugger.");
      assert.match(opened.note, /only a person can answer/);
      assert.equal((await box).aborted, false);
      (await box).answer(0);
      await waitUntil(async () => (await title(contents)) === "confirm:true");
      contents.debugger.detach();
      recordCases("external-debugger-leaves-dialog-to-person");
    }

    {
      const { tabId } = await open();
      const box = nextBox();
      agentDialog(await click(tabId, "#confirm", "turn-4"));
      const closed = await call("close_tab", { tabId }, "turn-4");
      assert.equal(closed.success, true, text(closed));
      assert(!host.listTabs().some((tab) => tab.id === tabId));
      const shown = await box;
      await waitUntil(async () => shown.aborted);
      recordCases("close-tab-with-open-dialog");
    }

    {
      const { tabId, contents } = await open();
      const box = nextBox();
      void contents.executeJavaScript("document.getElementById('confirm').click()", true).catch(() => undefined);
      const shown = await box;
      await runCauseEffect(host.close(tabId));
      await waitUntil(async () => shown.aborted);
      recordCases("person-dialog-closed-with-tab");
    }

    {
      const { tabId, contents } = await open();
      const drafts = new Map<string, { path: string; name: string; size: number }>();
      for (const name of ["one.txt", "two.txt"]) {
        const path = join(fixtureRoot, `draft-${name}`);
        await writeFile(path, name);
        drafts.set(name, { path, name, size: name.length });
      }
      const uploads = new BrowserUploads({
        browser: host,
        attachments: { openSources: () => Effect.succeed([]) },
        isStopping: () => false,
        hasTakeover: () => false,
      });
      const discarded: string[] = [];
      const gateway = new BrowserViewGateway({
        browser: host,
        authenticate: (token) => (token === VIEW_TOKEN ? { id: VIEW_MEMBER } : null),
        uploadFiles: (uploadTabId, attachmentIds, assign) =>
          Effect.gen(function* () {
            const files = attachmentIds.map((id) => drafts.get(id));
            if (!files.every((file) => file !== undefined))
              return yield* Effect.fail({ cause: new Error("Missing draft.") });
            yield* uploads.assignPersonFiles(uploadTabId, files, assign);
          }),
        discardFiles: (attachmentIds) => Effect.sync(() => void discarded.push(...attachmentIds)),
      });
      const viewServer = createServer();
      viewServer.on("upgrade", (request, socket, head) => {
        const url = new URL(request.url ?? "/", "http://127.0.0.1");
        if (gateway.handlesUpgrade(url)) gateway.handleUpgrade(request, socket, head, url);
        else socket.destroy();
      });
      await new Promise<void>((resolve) => viewServer.listen(0, "127.0.0.1", resolve));
      const viewAddress = viewServer.address();
      assert(viewAddress && typeof viewAddress === "object", "View server address missing.");
      try {
        const box = nextBox();
        const opened = agentDialog(await click(tabId, "#confirm", "turn-view"));
        await box;
        const session = gateway.createSession({ memberId: VIEW_MEMBER, teamSessionId: "fixture-session", tabId });
        const socket = new WebSocket(
          `ws://127.0.0.1:${viewAddress.port}${session.streamPath}?${BROWSER_VIEW_DIALOG_QUERY}=1`,
          [`openbot-token.${VIEW_TOKEN}`],
        );
        socket.binaryType = "arraybuffer";
        const dialogs: Array<BrowserViewDialog | null> = [];
        let frames = 0;
        socket.addEventListener("message", (message) => {
          if (typeof message.data !== "string") {
            frames += 1;
            return;
          }
          const hostMessage = decodeBrowserViewHostMessage(message.data);
          if (hostMessage?.type === "dialog") dialogs.push(hostMessage.dialog);
        });
        await waitUntil(async () => dialogs.length > 0);
        assert.deepEqual(dialogs[0], { id: opened.id, type: "confirm", message: "Delete the test item?" });
        assert.equal(frames, 0, "The view drew the page while the dialog stopped it.");
        recordCases("view-shows-open-dialog-before-first-frame");

        socket.send(encodeBrowserViewInput({ type: "dialog", id: opened.id, accept: true }));
        await waitUntil(async () => frames > 0 && dialogs.at(-1) === null);
        assert.equal(await title(contents), "confirm:true");
        assert.equal((await box).aborted, true, "Electron's box stayed open after the person answered.");
        recordCases("view-answer-starts-the-view");

        const pageBox = nextBox();
        const shownBefore = dialogs.length;
        void contents.executeJavaScript("document.getElementById('confirm').click()", true).catch(() => undefined);
        await waitUntil(async () => dialogs.length > shownBefore);
        const pageDialog = dialogs.at(-1);
        assert(pageDialog, "The view got no dialog that the page opened while a person watched.");
        assert.equal(pageDialog.message, "Delete the test item?");
        socket.send(encodeBrowserViewInput({ type: "dialog", id: pageDialog.id, accept: false }));
        await waitUntil(async () => dialogs.at(-1) === null);
        assert.equal(await title(contents), "confirm:false");
        assert.equal((await pageBox).aborted, true, "Electron's box stayed open after the person answered.");
        recordCases("view-shows-dialog-that-opens-while-watched");

        const alertBox = nextBox();
        const shownBeforeAlert = dialogs.length;
        const target: { x: number; y: number } = await contents.executeJavaScript(
          "(() => { const r = document.getElementById('alert').getBoundingClientRect(); return { x: (r.x + r.width / 2) / innerWidth, y: (r.y + r.height / 2) / innerHeight }; })()",
          true,
        );
        for (const action of ["down", "up"] as const)
          socket.send(
            encodeBrowserViewInput({
              type: "pointer",
              action,
              ...target,
              button: "left",
              clickCount: 1,
              deltaX: 0,
              deltaY: 0,
              modifiers: 0,
            }),
          );
        await waitUntil(async () => dialogs.length > shownBeforeAlert);
        const personAlert = dialogs.at(-1);
        assert(personAlert, "The view got no alert that the person's click opened.");
        assert.equal(personAlert.type, "alert");
        assert.equal(personAlert.message, "Saved");
        assert.equal(
          (await alertBox).aborted,
          false,
          "The host answered the person's alert before the view showed it.",
        );
        socket.send(encodeBrowserViewInput({ type: "dialog", id: personAlert.id, accept: true }));
        await waitUntil(async () => (await title(contents)) === "alert:done");
        assert.equal((await alertBox).aborted, true, "Electron's box stayed open after the person answered.");
        recordCases("view-person-alert-in-agent-tab-shown");
        socket.close();

        const files = await runCauseEffect(host.open(`${origin}/files`, THREAD_ID, "fixture-agent"));
        const filesPage = webContents.getAllWebContents().find((item) => item.getURL() === files.url);
        assert(filesPage, "Missing file page contents.");
        const watchFiles = async (query: string) => {
          const filesSession = gateway.createSession({
            memberId: VIEW_MEMBER,
            teamSessionId: "fixture-session",
            tabId: files.id,
          });
          const view = new WebSocket(`ws://127.0.0.1:${viewAddress.port}${filesSession.streamPath}${query}`, [
            `openbot-token.${VIEW_TOKEN}`,
          ]);
          view.binaryType = "arraybuffer";
          const reports: Array<{ chooser: BrowserViewFileChooser | null; failed: boolean }> = [];
          let drawn = false;
          view.addEventListener("message", (message) => {
            if (typeof message.data !== "string") {
              drawn = true;
              return;
            }
            const hostMessage = decodeBrowserViewHostMessage(message.data);
            if (hostMessage?.type === "fileChooser")
              reports.push({ chooser: hostMessage.chooser, failed: hostMessage.failed });
          });
          await waitUntil(async () => drawn);
          const press = async () => {
            const at: { x: number; y: number } = await filesPage.executeJavaScript(
              "(() => { const r = document.getElementById('upload').getBoundingClientRect(); return { x: (r.x + r.width / 2) / innerWidth, y: (r.y + r.height / 2) / innerHeight }; })()",
            );
            for (const action of ["down", "up"] as const)
              view.send(
                encodeBrowserViewInput({
                  type: "pointer",
                  action,
                  ...at,
                  button: "left",
                  clickCount: 1,
                  deltaX: 0,
                  deltaY: 0,
                  modifiers: 0,
                }),
              );
          };
          const chooser = async (): Promise<BrowserViewFileChooser> => {
            const before = reports.length;
            await press();
            await waitUntil(async () => reports.length > before);
            const shown = reports.at(-1)?.chooser;
            assert(shown, "The view got no file chooser after the person's click.");
            return shown;
          };
          const reply = async (id: string, attachmentIds: string[]) => {
            view.send(encodeBrowserViewInput({ type: "files", id, attachmentIds }));
            await waitUntil(async () => reports.at(-1)?.chooser === null);
            return reports.at(-1)?.failed;
          };
          return { view, reports, press, chooser, reply };
        };

        const person = await watchFiles(`?${BROWSER_VIEW_FILE_CHOOSER_QUERY}=1`);
        const picked = await person.chooser();
        assert.equal(picked.multiple, true);
        assert.equal(picked.accept, "image/*,.txt");
        recordCases("view-shows-file-chooser");
        assert.equal(await person.reply(picked.id, ["one.txt", "two.txt"]), false);
        await waitUntil(async () => (await title(filesPage)) === "files:one.txt=one.txt,two.txt=two.txt");
        recordCases("view-files-reach-the-page");
        assert.equal(await person.reply((await person.chooser()).id, []), false);
        await waitUntil(async () => (await title(filesPage)) === "cancelled");
        recordCases("view-file-chooser-cancelled");
        await filesPage.executeJavaScript("document.title = 'again'");
        assert.equal(await person.reply((await person.chooser()).id, ["missing.txt"]), true);
        await waitUntil(async () => (await title(filesPage)) === "cancelled");
        recordCases("view-file-upload-failure-reported");
        await filesPage.executeJavaScript(`document.getElementById("upload").onclick = () => {
          const input = document.createElement("input");
          input.type = "file";
          input.onchange = () => { document.title = "unattached:" + input.files[0].name; };
          input.click();
        }; undefined`);
        const unattached = await person.chooser();
        assert.equal(unattached.multiple, false);
        await filesPage.debugger.sendCommand("HeapProfiler.collectGarbage");
        assert.equal(await person.reply(unattached.id, ["one.txt"]), false, "The page's unattached input was lost.");
        await waitUntil(async () => (await title(filesPage)) === "unattached:one.txt");
        recordCases("view-files-reach-an-unattached-input");
        const current = await person.chooser();
        person.view.send(encodeBrowserViewInput({ type: "files", id: unattached.id, attachmentIds: ["two.txt"] }));
        assert.equal(await person.reply(current.id, ["one.txt"]), false, "A late answer broke the next request.");
        assert.deepEqual(discarded, ["two.txt"]);
        recordCases("view-late-files-are-discarded");
        await person.chooser();
        await filesPage.loadURL(`${origin}/files-next`);
        await waitUntil(async () => person.reports.at(-1)?.chooser === null);
        recordCases("view-file-chooser-closed-by-navigation");
        person.view.close();
        await waitUntil(async () => person.view.readyState === WebSocket.CLOSED);

        const released = await watchFiles("");
        await filesPage.executeJavaScript(
          "document.getElementById('upload').addEventListener('click', () => { document.title = 'pressed'; })",
        );
        await released.press();
        await waitUntil(async () => (await title(filesPage)) === "pressed");
        await filesPage.executeJavaScript("new Promise((resolve) => setTimeout(resolve, 300))");
        assert.equal(released.reports.length, 0, "A view that cannot pick files got a file chooser.");
        recordCases("view-without-file-support-gets-no-chooser");
        released.view.close();
      } finally {
        await runCauseEffect(gateway.stop());
        viewServer.closeAllConnections();
        await new Promise<void>((resolve) => viewServer.close(() => resolve()));
      }
    }

    {
      const { tabId, contents } = await open();
      const url = `${origin}/unsaved`;
      const other = `${origin}/done`;
      const note = /stayed open: the link, download or form that this action started did not open/;
      const refusal = /stayed open and the navigation did not start/;
      const stays = async () => {
        assert.equal(contents.getURL(), url);
        assert.equal(await contents.executeJavaScript("document.getElementById('note').value"), "draft");
      };
      const typeDraft = () =>
        call("type", { tabId, target: { kind: "css", selector: "#note" }, text: "draft", mode: "replace" });
      const allText = (result: DynamicToolResult) =>
        result.contentItems.map((item) => (item.type === "inputText" ? item.text : "")).join("\n");
      const ownNote = (result: DynamicToolResult) =>
        result.contentItems.some((item) => item.type === "inputText" && item.text.startsWith("The page warns"));
      const refusedAtOnce = async <A>(run: () => Promise<A>): Promise<A> => {
        const startedAt = Date.now();
        const result = await run();
        assert(Date.now() - startedAt < 5_000, "The refusal waited for a time limit.");
        await stays();
        return result;
      };

      assert.equal((await call("navigate", { tabId, url: other })).success, true);
      assert.equal((await call("navigate", { tabId, url })).success, true);
      const typed = await typeDraft();
      assert.equal(typed.success, true, text(typed));
      assert.doesNotMatch(allText(typed), note);
      for (const target of [{ direction: "reload" }, { direction: "back" }, { url: other }])
        failure(await refusedAtOnce(() => call("navigate", { tabId, ...target })), refusal);
      const history = allText(await call("snapshot", { tabId }));
      assert.match(history, refusal);
      assert.doesNotMatch(history, /close the tab to discard/, "The agent got the text for a person.");
      recordCases("agent-navigation-refused-by-unsaved-page");

      const clicked = await refusedAtOnce(() => click(tabId, "#leave"));
      assert.equal(clicked.success, true, text(clicked));
      assert.match(allText(clicked), note);
      const shown = await refusedAtOnce(() =>
        call("click", { tabId, target: { kind: "css", selector: "#leave" }, snapshot: true }),
      );
      assert.equal(ownNote(shown), true, "The click with a snapshot got no note.");
      const script = await refusedAtOnce(() =>
        call("run_script", { tabId, script: 'await click(css("#leave")); await hover(css("#note"));' }),
      );
      assert.equal(ownNote(script), true, "The script got no note.");
      assert.match(allText(await click(tabId, "#leave")), note);
      const read = await call("run_script", { tabId, script: "return await evaluate(() => document.title);" });
      assert.equal(read.success, true, text(read));
      assert.equal(ownNote(read), false, "A script that only reads the page got the note of an earlier click.");
      recordCases("agent-click-refused-by-unsaved-page");

      assert.doesNotMatch(allText(await call("hover", { tabId, target: { kind: "css", selector: "#note" } })), note);
      const kept = sourceText("error.backend.browserPageKeptOpen");
      assert.equal(browserPageRefusalText(kept), kept);
      for (const run of [
        () => host.reload(tabId),
        () => host.navigate(tabId, "back"),
        () => host.loadUrl(tabId, other),
      ])
        await refusedAtOnce(() =>
          assert.rejects(runCauseEffect(run()), (error: unknown) => error instanceof Error && error.message === kept),
        );
      recordCases("person-navigation-refused-by-unsaved-page");

      const jumped = await click(tabId, "#jump");
      assert.equal(contents.getURL(), `${url}#below`);
      assert.doesNotMatch(allText(jumped), note);
      await contents.executeJavaScript("removeEventListener('beforeunload', guard)");
      const left = await click(tabId, "#leave");
      assert.equal(contents.getURL(), other);
      assert.doesNotMatch(allText(left), note);
      recordCases("saved-page-leaves-without-a-note");

      assert.equal((await call("navigate", { tabId, url })).success, true);
      await typeDraft();
      assert.equal((await call("close_tab", { tabId })).success, true);
      assert.equal(contents.isDestroyed(), true);
      recordCases("unsaved-page-closes");
    }

    {
      const { tabId } = await open();
      const box = nextBox();
      agentDialog(await click(tabId, "#confirm", "turn-5"));
      browser = undefined;
      await runCauseEffect(host.destroy());
      assert.equal((await box).aborted, true, "Electron's box stayed open after the browser closed.");
      recordCases("destroy-with-open-dialog");
    }

    const report = {
      status: "passed",
      runId,
      sourceSha: argument("source-sha"),
      harnessRuntime: argument("harness-runtime"),
      bunVersion: argument("bun-version"),
      electron: process.versions.electron,
      cases,
      scope:
        "Owned hidden native process, temporary profile, and a loopback page. BrowserHost tool calls, Electron's own dialog listeners, and a stand-in for the native box. No provider calls.",
    };
    await writeFixtureReport(reportPath, report);
  } catch (error) {
    await writeFixtureReport(reportPath, {
      status: "failed",
      runId,
      sourceSha: argument("source-sha"),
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

function nextBox(): Promise<NativeBox> {
  const index = boxes.length;
  return new Promise((resolve) => {
    const check = () => {
      const box = boxes[index];
      if (!box) return;
      boxListeners.delete(check);
      resolve(box);
    };
    boxListeners.add(check);
  });
}

async function waitUntil(check: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + STATE_WAIT_MS;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`State did not change in phase ${currentPhase()}.`);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}
