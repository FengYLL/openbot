import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { ClientBrowserCommand } from "@openbot/contracts/team-protocol/client-browser-v1";
import { type BrowserContext, chromium, type Page, type Worker } from "playwright-core";
import { argument, writeReport } from "./channel-e2e-support";

const NAME = "browser-extension-download-e2e";
const EXTENSION = resolve(import.meta.dirname, "../apps/browser-extension");
const ASKS_KEY = "openbot.client-browser.asks.v1";
const SITES_KEY = "openbot.client-browser.sites.v1";
const SESSION_KEY = "openbot.session.v1";
const EARLY_MS = 2_000;
const LATE_MS = 18_000;
const SHORT_CARD_MS = 20_000;
const WAIT_MS = 45_000;
const FILE_BYTES = 300_000;
const SLOW_CHUNKS = 400;
const browserExecutable = argument("browser-executable");
const builtExtension = argument("extension");
const DIST = builtExtension ? resolve(builtExtension) : resolve(EXTENSION, "dist");

interface Scenario {
  name: string;
  link: "fast" | "slow" | "blob" | "data" | "other" | "next";
  madePage?: "blank" | "popup" | "blob";
  choice: "once" | "deny" | null;
  answerAfterMs: number;
  lockFolder?: boolean;
  files: string[];
  text: RegExp;
  flow?: (tools: FlowTools) => Promise<string>;
}

interface FlowTools {
  context: BrowserContext;
  worker: Worker;
  page: Page;
  tabId: string;
  command: (id: string, value: ClientBrowserCommand) => Promise<CommandAnswer>;
  listed: () => Promise<ListedTab[]>;
  read: () => Promise<DownloadState>;
}

interface ListedTab {
  id: string;
  url: string;
  title: string;
  active: boolean;
}

interface DownloadState {
  asks: string[];
  sites: string[];
  states: string[];
}

interface CommandAnswer {
  ok?: boolean;
  error?: string;
  result?: { text: string; tab?: { id: string } };
}

async function openManyMadeTabs({ worker, tabId, command, listed }: FlowTools): Promise<string> {
  const madeTabs = async (count: number) => {
    const until = Date.now() + 5_000;
    for (;;) {
      const made = (await listed()).filter((tab) => tab.id !== tabId);
      if (made.length === count || Date.now() > until) return made;
      await sleep(100);
    }
  };
  const openReport = () => command("open-report", { kind: "click", tabId, target: { css: "#open-blank" } });
  await openReport();
  const [first] = await madeTabs(1);
  await openReport();
  const counts = [(await madeTabs(2)).length];
  await command("open-nested", { kind: "click", tabId: first?.id ?? "", target: { css: "#open-nested" } });
  counts.push((await madeTabs(3)).length);
  await worker.evaluate("chrome.tabs.create({ url: 'chrome://version' }).then(() => undefined)");
  await openReport();
  counts.push((await madeTabs(4)).length);
  await worker.evaluate("chrome.tabs.create({ url: 'about:blank' }).then(() => undefined)");
  await command("close-opener", { kind: "close_tab", tabId });
  counts.push((await madeTabs(4)).length);
  const read = await Promise.all((await listed()).map((tab) => command("read", { kind: "snapshot", tabId: tab.id })));
  return `Listed ${counts.join(", ")}; read ${read.filter((answer) => answer.ok).length}.`;
}

async function personSavesFile({ context, tabId, command, read }: FlowTools): Promise<string> {
  await command("act", { kind: "click", tabId, target: { css: "body" } });
  const person = await context.newPage();
  await person.goto(`${apiUrl}/person`);
  await person.getByText("Save").click();
  const until = Date.now() + 5_000;
  let state = await read();
  while (!state.states.includes("complete") && !state.asks.length && Date.now() < until) {
    await sleep(100);
    state = await read();
  }
  return `The person saved a file with ${state.asks.length} cards.`;
}

async function pressSaveButton({ tabId, command, read }: FlowTools): Promise<string> {
  await command("focus blob", { kind: "press", tabId, key: "Tab" });
  await command("focus data", { kind: "press", tabId, key: "Tab" });
  await command("press", { kind: "press", tabId, key: "Enter" });
  return downloadEnd(read);
}

async function approveSlowly({ worker, page, tabId, command, read }: FlowTools, approved: string[]): Promise<string> {
  const answer = async (choice: "once" | "deny") => {
    const until = Date.now() + 10_000;
    let state = await read();
    while (!state.asks.length && !state.states.includes("complete") && Date.now() < until) {
      await sleep(50);
      state = await read();
    }
    if (choice === "once") await worker.evaluate("globalThis.passHalfMinute()");
    const reply = { kind: "openbot-browser-answer", id: state.asks[0] ?? "", choice };
    await page.evaluate(`void chrome.runtime.sendMessage(${JSON.stringify(reply)}).catch(() => undefined)`);
    while (reply.id && (await read()).asks.includes(reply.id)) await sleep(50);
  };
  const sites = Object.fromEntries(approved.map((site) => [site, "always"]));
  await worker.evaluate(`chrome.storage.local.set(${JSON.stringify({ [SITES_KEY]: sites })})`);
  const pressed = command("press", { kind: "press", tabId, key: "Enter" });
  await answer("once");
  await answer("deny");
  await pressed;
  return downloadEnd(read);
}

const HALF_MINUTE_TIMERS = `{
  const start = globalThis.setTimeout;
  const stop = globalThis.clearTimeout;
  const timers = new Map();
  globalThis.setTimeout = (run, ms, ...rest) => {
    const id = start(() => { timers.delete(id); run(...rest); }, ms);
    if (ms === 30000) timers.set(id, run);
    return id;
  };
  globalThis.clearTimeout = (id) => { timers.delete(id); stop(id); };
  globalThis.passHalfMinute = () => {
    const now = Date.now;
    Date.now = () => now.call(Date) + 31000;
    for (const [id, run] of [...timers]) { globalThis.clearTimeout(id); run(); }
  };
}`;

async function approvePageSlowly(tools: FlowTools): Promise<string> {
  await tools.worker.evaluate(HALF_MINUTE_TIMERS);
  await tools.command("focus blob", { kind: "press", tabId: tools.tabId, key: "Tab" });
  await tools.command("focus data", { kind: "press", tabId: tools.tabId, key: "Tab" });
  return approveSlowly(tools, []);
}

async function approveFrameSlowly(tools: FlowTools): Promise<string> {
  await tools.worker.evaluate(HALF_MINUTE_TIMERS);
  await tools.command("show frame", { kind: "click", tabId: tools.tabId, target: { css: "#framed" } });
  await tools.command("frame ready", { kind: "wait_for", tabId: tools.tabId, text: "Frame ready" });
  await tools.command("focus frame button", { kind: "press", tabId: tools.tabId, key: "Tab" });
  return approveSlowly(tools, [apiUrl]);
}

async function saveLater({ tabId, command, read }: FlowTools): Promise<string> {
  const clicked = await command("click", { kind: "click", tabId, target: { css: "#late" } });
  assert.equal(clicked.result?.text, 'Clicked button "Save late".', "The file starts after the click command ended.");
  return downloadEnd(read);
}

async function downloadEnd(read: FlowTools["read"]): Promise<string> {
  const until = Date.now() + 10_000;
  for (;;) {
    const { states } = await read();
    if (states.some((state) => state !== "in_progress") || Date.now() > until) return `Download: ${states.join()}.`;
    await sleep(100);
  }
}

const SCENARIOS: Scenario[] = [
  {
    name: "deny a data: file that a key press saves in a blob tab",
    link: "data",
    madePage: "blob",
    choice: "deny",
    answerAfterMs: 0,
    files: [],
    text: /^Download: interrupted\.$/u,
    flow: pressSaveButton,
  },
  ...(["blank", "blob"] as const).map(
    (madePage): Scenario => ({
      name: `deny a data: file that a page in a ${madePage} tab saves after the click ended`,
      link: "data",
      madePage,
      choice: "deny",
      answerAfterMs: 0,
      files: [],
      text: /^Download: interrupted\.$/u,
      flow: saveLater,
    }),
  ),
  {
    name: "deny a data: file that the next blob page saves when it opens",
    link: "next",
    madePage: "blob",
    choice: "deny",
    answerAfterMs: 0,
    files: [],
    text: /The download of report\.csv did not start: the person denied it\./u,
  },
  {
    name: "deny a file after an approval that took more than 30 s",
    link: "data",
    madePage: "blob",
    choice: null,
    answerAfterMs: 0,
    files: [],
    text: /^Download: interrupted\.$/u,
    flow: approvePageSlowly,
  },
  {
    name: "deny a file after an approval for an embedded frame that took more than 30 s",
    link: "data",
    madePage: "blob",
    choice: null,
    answerAfterMs: 0,
    files: [],
    text: /^Download: interrupted\.$/u,
    flow: approveFrameSlowly,
  },
  {
    name: "deny a file that a blob tab gets from another origin after a redirect",
    link: "other",
    madePage: "blob",
    choice: "deny",
    answerAfterMs: 0,
    files: [],
    text: /The download of video\.mp4 did not start: the person denied it\./u,
  },
  {
    name: "list every tab that a script made",
    link: "blob",
    choice: "deny",
    answerAfterMs: 0,
    files: [],
    text: /^Listed 2, 3, 4, 4; read 4\.$/u,
    flow: openManyMadeTabs,
  },
  {
    name: "a person saves a data: file on another page after the agent acted",
    link: "data",
    madePage: "blob",
    choice: "deny",
    answerAfterMs: 0,
    files: ["mine.csv"],
    text: /^The person saved a file with 0 cards\.$/u,
    flow: personSavesFile,
  },
  {
    name: "allow before Chrome saves the file",
    link: "fast",
    choice: "once",
    answerAfterMs: EARLY_MS,
    files: ["video.mp4"],
    text: /The person allowed the download of video\.mp4\./u,
  },
  {
    name: "deny before Chrome saves the file",
    link: "fast",
    choice: "deny",
    answerAfterMs: EARLY_MS,
    files: [],
    text: /The download of video\.mp4 did not start: the person denied it\./u,
  },
  {
    name: "allow after Chrome saved the file",
    link: "fast",
    choice: "once",
    answerAfterMs: LATE_MS,
    files: ["video.mp4"],
    text: /The person allowed the download of video\.mp4\./u,
  },
  {
    name: "deny after Chrome saved the file",
    link: "fast",
    choice: "deny",
    answerAfterMs: LATE_MS,
    files: [],
    text: /The person denied the download of video\.mp4\. Chrome had already saved the file, so OpenBot deleted it\./u,
  },
  {
    name: "deny a saved file that cannot be deleted",
    link: "fast",
    choice: "deny",
    answerAfterMs: LATE_MS,
    lockFolder: true,
    files: ["video.mp4"],
    text: /OpenBot could not delete it/u,
  },
  {
    name: "deny a slow file after 15 s",
    link: "slow",
    choice: "deny",
    answerAfterMs: LATE_MS,
    files: [],
    text: /The download of slow\.mp4 did not start: the person denied it\./u,
  },
  ...(["blank", "popup", "blob"] as const).flatMap((madePage) =>
    (["blob", "data"] as const).map(
      (link): Scenario => ({
        name: `deny a ${link}: file of a page that a script made in a ${madePage} ${madePage === "popup" ? "window" : "tab"}`,
        link,
        madePage,
        choice: "deny",
        answerAfterMs: 0,
        files: [],
        text: /The download of report\.csv did not start: the person denied it\./u,
      }),
    ),
  ),
  {
    name: "no answer",
    link: "fast",
    choice: null,
    answerAfterMs: 0,
    files: ["video.mp4"],
    text: /Chrome saved video\.mp4 in the downloads folder without an answer from the person\. Do not download it again\./u,
  },
];

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

function slowBody(): ReadableStream<Uint8Array> {
  let sent = 0;
  return new ReadableStream({
    async pull(controller) {
      if (sent >= SLOW_CHUNKS) {
        controller.close();
        return;
      }
      sent += 1;
      await sleep(100);
      controller.enqueue(new Uint8Array(1_024));
    },
  });
}

const SAVE_LINKS = {
  blob: "window.URL.createObjectURL(new Blob(['a,b']))",
  data: "'data:text/csv,a,b'",
};
const madePage = `<title>Report</title>${Object.entries(SAVE_LINKS)
  .map(
    ([id, href]) =>
      `<button id="${id}" onclick="const link = document.createElement('a'); link.download = 'report.csv'; link.href = ${href}; link.click()">Save ${id}</button>`,
  )
  .join(
    "",
  )}<button id="late" onclick="setTimeout(() => document.getElementById('data').click(), 1500)">Save late</button><button id="framed" onclick="const frame = document.createElement('iframe'); frame.src = 'http://localhost:' + new window.URL(window.origin).port + '/frame'; frame.onload = () => { frame.focus(); this.textContent = 'Frame ready'; }; window.onmessage = () => document.getElementById('data').click(); document.body.append(frame)">Frame</button><button id="other" onclick="location.href = 'http://localhost:' + new window.URL(window.origin).port + '/moved'">Get</button><button id="next" onclick="location.href = window.URL.createObjectURL(new Blob([document.getElementById('data').outerHTML + '<script>document.querySelector(&quot;button&quot;).click()</' + 'script>'], { type: 'text/html' }))">Next</button><button id="open-nested" onclick="const made = window.open(''); made.document.write('<title>Nested</title>Nested'); made.document.close()">Nested</button>`;
const MADE_PAGE_BUTTONS = `<script>
const page = ${JSON.stringify(madePage)};
const button = (id, open) => { const made = document.createElement("button"); made.id = id; made.textContent = id; made.onclick = open; document.body.append(made); };
const write = (made) => { made.document.write(page); made.document.close(); };
button("open-blank", () => write(window.open("")));
button("open-popup", () => write(window.open("", "", "width=800,height=600")));
button("open-blob", () => { window.open(URL.createObjectURL(new Blob([page], { type: "text/html" }))); });
</script>`;

const FRAME_PAGE = `<button onclick="parent.postMessage('save', '*')">Save from the frame</button>`;
const PERSON_PAGE = `<meta name="referrer" content="no-referrer"><title>Person</title><a href="data:text/csv,1,2" download="mine.csv">Save</a>`;

const mock = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 60,
  fetch(request) {
    const path = new URL(request.url).pathname;
    const attachment = (name: string) => ({
      "content-type": "video/mp4",
      "content-disposition": `attachment; filename="${name}"`,
    });
    if (path === "/fast") return new Response(new Uint8Array(FILE_BYTES), { headers: attachment("video.mp4") });
    if (path === "/slow") return new Response(slowBody(), { headers: attachment("slow.mp4") });
    if (path === "/frame") return new Response(FRAME_PAGE, { headers: { "content-type": "text/html" } });
    if (path === "/moved") return Response.redirect("/fast", 302);
    if (path === "/person") return new Response(PERSON_PAGE, { headers: { "content-type": "text/html" } });
    if (path === "/page")
      return new Response(
        `<title>Video</title>${["fast", "slow"].map((id) => `<button id="${id}" onclick="location.href='/${id}'">Download ${id}</button>`).join("")}${MADE_PAGE_BUTTONS}`,
        { headers: { "content-type": "text/html" } },
      );
    if (path === "/v2/remote/hosts/") return Response.json({ hosts: [] });
    return Response.json({ error: "not_found" }, { status: 404 });
  },
});
const apiUrl = `http://127.0.0.1:${mock.port}`;
const otherUrl = `http://localhost:${mock.port}`;

async function runScenario(scenario: Scenario) {
  const profile = mkdtempSync(resolve(tmpdir(), "openbot-extension-download-"));
  const downloads = resolve(profile, "downloads");
  mkdirSync(resolve(profile, "Default"));
  mkdirSync(downloads);
  writeFileSync(
    resolve(profile, "Default/Preferences"),
    JSON.stringify({ download: { default_directory: downloads, prompt_for_download: false } }),
  );
  const context = await chromium.launchPersistentContext(profile, {
    ...(browserExecutable ? { executablePath: browserExecutable } : { channel: "chromium" }),
    args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
  });
  try {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker", { timeout: WAIT_MS }));
    const stored = {
      [SESSION_KEY]: { token: "download-e2e", user: { id: "download-e2e", email: "download-e2e@example.com" } },
      [SITES_KEY]: { [apiUrl]: "always", [otherUrl]: "always" },
    };
    await worker.evaluate(`chrome.storage.local.set(${JSON.stringify(stored)})`);
    if (scenario.choice === null)
      await worker.evaluate(
        `{ const start = globalThis.setTimeout; globalThis.setTimeout = (run, ms, ...rest) => start(run, ms > 60000 ? ${SHORT_CARD_MS} : ms, ...rest); }`,
      );
    const page = await context.newPage();
    await page.goto(`chrome-extension://${new URL(worker.url()).host}/microphone.html`);
    const cdp = await context.newCDPSession(page);
    await cdp.send("Browser.setDownloadBehavior", { behavior: "default" });
    const command = (id: string, value: ClientBrowserCommand) =>
      page.evaluate<CommandAnswer>(
        `chrome.runtime.sendMessage(${JSON.stringify({
          kind: "openbot-browser-run",
          event: { type: "client-browser-command", id, agentId: "agent", agentName: "Agent", command: value },
          labels: { title: "Ask", body: "Ask", working: "Work", takeOver: "Take", userControl: "User", done: "Done" },
        })})`,
      );
    const read = () =>
      worker.evaluate<DownloadState>(
        `Promise.all([chrome.storage.local.get(${JSON.stringify(ASKS_KEY)}), chrome.downloads.search({})]).then(([items, found]) => ({ asks: (items[${JSON.stringify(ASKS_KEY)}] ?? []).map((ask) => ask.id), sites: (items[${JSON.stringify(ASKS_KEY)}] ?? []).map((ask) => ask.site), states: found.map((item) => item.state) }))`,
      );
    const opened = await command("open", { kind: "open", url: `${apiUrl}/page` });
    const openedId = opened.result?.tab?.id;
    assert.ok(openedId, `The agent must open the page: ${opened.error ?? ""}`);
    const listed = async () =>
      (await page.evaluate<{ tabs: ListedTab[] }>(`chrome.runtime.sendMessage({ kind: "openbot-browser-presence" })`))
        .tabs;
    let tabId = openedId;
    if (scenario.madePage) {
      await command("open-made", { kind: "click", tabId, target: { css: `#open-${scenario.madePage}` } });
      const tabs = await listed();
      const made = tabs.find((tab) => tab.active && tab.id !== openedId);
      assert.equal(made?.url, scenario.madePage === "blob" ? `blob:${apiUrl}` : "about:blank", "The list has the tab.");
      tabId = made?.id ?? "";
      assert.equal(tabs.length, 2, "The list has no blank tab that no page opened.");
    }

    if (scenario.link === "other") await command("act on the file host", { kind: "open", url: `${otherUrl}/page` });

    const startedAt = Date.now();
    const answers: CommandAnswer[] = [];
    const run = scenario.flow
      ? scenario
          .flow({ context, worker, page, tabId, command, listed, read })
          .then((text) => ({ ok: true, result: { text } }))
      : command("click", { kind: "click", tabId, target: { css: `#${scenario.link}` } });
    const click = run.then((value) => {
      answers.push(value);
    });
    let askedAt: number | null = null;
    let savedWhileAsking = false;
    let answered = false;
    while (!answers.length && Date.now() - startedAt < WAIT_MS) {
      const { asks, sites, states } = await read();
      if (scenario.madePage && !scenario.flow)
        assert.ok(!sites.some((site) => site !== apiUrl), `A card names ${sites.join()}.`);
      if (asks.length > 0) askedAt ??= Date.now();
      if (asks.length > 0 && states.includes("complete")) savedWhileAsking = true;
      if (scenario.choice && !answered && askedAt && Date.now() - askedAt >= scenario.answerAfterMs) {
        answered = true;
        if (scenario.lockFolder) chmodSync(downloads, 0o555);
        const reply = { kind: "openbot-browser-answer", id: asks[0], choice: scenario.choice };
        await page.evaluate(`void chrome.runtime.sendMessage(${JSON.stringify(reply)}).catch(() => undefined)`);
      }
      await sleep(200);
    }
    assert.equal(answers.length, 1, "The click command must end.");
    await click;
    const text = answers[0]?.result?.text ?? "";
    while (scenario.files.length > 0 && !(await read()).states.includes("complete") && Date.now() - startedAt < WAIT_MS)
      await sleep(200);
    const files = readdirSync(downloads).map((file) => ({ file, bytes: statSync(resolve(downloads, file)).size }));
    return { name: scenario.name, savedWhileAsking, text, files, states: (await read()).states };
  } finally {
    chmodSync(downloads, 0o755);
    await context.close().catch(() => undefined);
    rmSync(profile, { recursive: true, force: true });
  }
}

if (!builtExtension) {
  const build = spawnSync("bun", ["run", "build", "--", "--mode", "development"], {
    cwd: EXTENSION,
    env: { ...process.env, VITE_OPENBOT_API_URL: apiUrl, VITE_OPENBOT_X_RULES_URL: `${apiUrl}/x-rules` },
    stdio: "inherit",
  });
  assert.equal(build.status, 0, "The extension build failed.");
}

const results = await Promise.allSettled(SCENARIOS.map(runScenario));
const failures: string[] = [];
results.forEach((result, index) => {
  const scenario = SCENARIOS[index];
  if (!scenario) return;
  if (result.status === "rejected") {
    failures.push(`${scenario.name}: ${String(result.reason)}`);
    return;
  }
  const { text, files, savedWhileAsking } = result.value;
  if (!scenario.text.test(text)) failures.push(`${scenario.name}: the agent got "${text}"`);
  if (files.map(({ file }) => file).join() !== scenario.files.join())
    failures.push(`${scenario.name}: the folder has ${JSON.stringify(files)}`);
  if (files.some(({ file, bytes }) => file.endsWith(".mp4") && bytes !== FILE_BYTES))
    failures.push(`${scenario.name}: the file is not complete`);
  const late = scenario.link === "fast" && (scenario.choice === null || scenario.answerAfterMs === LATE_MS);
  if (savedWhileAsking !== late) failures.push(`${scenario.name}: saved while the card waited is ${savedWhileAsking}`);
});
const report = writeReport(NAME, {
  passed: failures.length === 0,
  failures,
  scenarios: results.map((result) => (result.status === "fulfilled" ? result.value : { error: String(result.reason) })),
});
process.stdout.write(`${report}\n`);
await mock.stop(true);
assert.deepEqual(failures, []);
