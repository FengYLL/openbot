import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { join } from "node:path";
import { TLSSocket } from "node:tls";
import { promisify } from "node:util";
import { redactText } from "@openbot/logging";
import { app, BrowserWindow, type DownloadItem, type Session, type WebContents, webContents } from "electron";
import { BrowserHost } from "../src/backend/browser-host";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { PrivateSessionPool } from "../src/backend/private-session-pool";
import { HumanCheckWindow } from "../src/main/human-check-window";
import { LocalSignInWindows } from "../src/main/local-sign-in-window";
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
const USES = 12;
const SLOW_FILE_BYTES = 200_000;
const SITE = "site.probe.test";
app.commandLine.appendSwitch("host-resolver-rules", `MAP ${SITE} 127.0.0.1`);

interface PageData {
  cookie: string;
  local: string | null;
  caches: number;
  databases: number;
  workers: number;
}

interface SeenRequest {
  path: string;
  cookie: string | null;
  authorization: string | null;
  tlsResumed: boolean;
}

const NO_DATA: PageData = { cookie: "", local: null, caches: 0, databases: 0, workers: 0 };
const observed: { sessions: Record<string, number>; closeMs?: number[]; oldWipe?: unknown; fullWipe?: unknown } = {
  sessions: {},
};
let seen: SeenRequest[] = [];
let finishSlowFile: (() => void) | undefined;

const page = `<!doctype html><meta charset="utf-8"><title>Site</title><script>
window.found = (async () => ({
  cookie: document.cookie,
  local: localStorage.getItem("mark"),
  caches: (await caches.keys()).length,
  databases: (await indexedDB.databases()).length,
  workers: (await navigator.serviceWorker.getRegistrations()).length,
}))();
window.mark = async () => {
  await window.found;
  document.cookie = "script=1; max-age=9999; path=/";
  localStorage.setItem("mark", "1");
  await caches.open("mark");
  await new Promise((resolve) => {
    const request = indexedDB.open("mark");
    request.onsuccess = () => { request.result.close(); resolve(); };
  });
  await navigator.serviceWorker.register("/worker.js");
  await navigator.serviceWorker.ready;
};
</script>`;

function site(request: IncomingMessage, response: ServerResponse): void {
  const path = request.url ?? "/";
  const secure = request.socket instanceof TLSSocket;
  seen.push({
    path,
    cookie: request.headers.cookie ?? null,
    authorization: request.headers.authorization ?? null,
    tlsResumed: request.socket instanceof TLSSocket && request.socket.isSessionReused(),
  });
  if (path === "/worker.js") {
    response.setHeader("Content-Type", "text/javascript");
    response.end("self.addEventListener('install', () => self.skipWaiting());");
    return;
  }
  if (path === "/slow-file") {
    response.setHeader("Content-Type", "application/octet-stream");
    response.setHeader("Content-Disposition", "attachment; filename=slow.bin");
    response.setHeader("Content-Length", SLOW_FILE_BYTES);
    response.write(Buffer.alloc(SLOW_FILE_BYTES / 2, 1));
    finishSlowFile = () => response.end(Buffer.alloc(SLOW_FILE_BYTES / 2, 2));
    return;
  }
  if (path === "/protected" && !request.headers.authorization) {
    response.writeHead(401, { "WWW-Authenticate": 'Basic realm="fixture"' });
    response.end();
    return;
  }
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.setHeader("Set-Cookie", "server=1; Max-Age=9999; HttpOnly; Path=/");
  if (secure) response.setHeader("Strict-Transport-Security", "max-age=9999");
  response.end(page);
}

const server = createServer(site);
let browser: BrowserHost | undefined;
let window: BrowserWindow | undefined;

void launchFixture(fixtureRoot, main);

async function main(): Promise<void> {
  phase("entry-start");
  const secureServer = createHttpsServer(await certificate(), site);
  try {
    const port = await listenOnLoopback(server);
    const securePort = await listenOnLoopback(secureServer);
    const origin = `http://127.0.0.1:${port}`;
    await app.whenReady();
    window = hiddenFixtureWindow();
    browser = new BrowserHost(window, join(fixtureRoot, "downloads"), join(fixtureRoot, "tabs.json"));
    const host = browser;

    phase("network-state");
    observed.oldWipe = await networkStateAfter((used) => used.clearStorageData(), securePort);
    assert.notDeepEqual(observed.oldWipe, CLEAN_NETWORK, "The check does not see what a partial wipe leaves.");
    observed.fullWipe = await networkStateAfter(null, securePort);
    assert.deepEqual(observed.fullWipe, CLEAN_NETWORK);
    recordCases("network-check-sees-partial-wipe", "wiped-session-has-no-network-state");

    phase("private-tab");
    await usesOneCleanSession("private tab", async (visit) => {
      const before = new Set(webContents.getAllWebContents());
      const tab = await runCauseEffect(host.openPrivate(`${origin}/`));
      const contents = webContents.getAllWebContents().find((item) => !before.has(item));
      assert(contents);
      await visit(contents);
      await runCauseEffect(host.close(tab.id));
    });
    recordCases("private-tab-reuses-clean-session");

    const first = await privatePage(host, `${origin}/`);
    const second = await privatePage(host, `${origin}/`);
    assert.notEqual(first.contents.session, second.contents.session, "Two open private tabs share a session.");
    await runCauseEffect(host.close(first.id));
    assert.deepEqual(await marks(second.contents), NO_DATA);
    await runCauseEffect(host.close(second.id));
    recordCases("open-private-tabs-stay-apart");

    const downloading = await privatePage(host, `${origin}/`);
    const downloadSession = downloading.contents.session;
    await downloading.contents.executeJavaScript("window.mark()");
    const started = once(downloadSession, "will-download");
    downloading.contents.downloadURL(`${origin}/slow-file`);
    const item: DownloadItem = (await started)[1];
    await runCauseEffect(host.close(downloading.id));
    assert.equal(item.getState(), "progressing", "The download stopped when its private tab closed.");
    assert.equal((await downloadSession.cookies.get({})).length, 0);
    const during = await privatePage(host, `${origin}/`);
    assert.notEqual(during.contents.session, downloadSession, "A session with a download was given again.");
    const saved = item.getSavePath();
    const wipedAfterDownload = lastWipeStep(downloadSession);
    const done = once(item, "done");
    assert(finishSlowFile);
    finishSlowFile();
    assert.equal((await done)[1], "completed");
    assert.equal((await readFile(saved)).length, SLOW_FILE_BYTES);
    await wipedAfterDownload;
    const after = await privatePage(host, `${origin}/`);
    assert.equal(after.contents.session, downloadSession, "The session of an ended download was not used again.");
    assert.deepEqual(await marks(after.contents), NO_DATA);
    await runCauseEffect(host.close(after.id));
    await runCauseEffect(host.close(during.id));
    recordCases("download-continues-after-private-tab-closes");

    const closeMs: number[] = [];
    for (let index = 0; index < USES; index += 1) {
      const tab = await privatePage(host, `${origin}/`);
      const from = performance.now();
      await runCauseEffect(host.close(tab.id));
      closeMs.push(Math.round(performance.now() - from));
    }
    observed.closeMs = closeMs;

    const privateSessions = new Set<Session>();
    const collectSession = (created: Session) => privateSessions.add(created);
    app.on("session-created", collectSession);
    for (let index = 0; index < USES; index += 1)
      await assert.rejects(runCauseEffect(host.openPrivate("http://127.0.0.1:9/")));
    app.off("session-created", collectSession);
    assert.equal(privateSessions.size, 0, "A private tab that does not open leaves a session.");
    recordCases("failed-private-tab-returns-session");

    phase("sign-in-window");
    const signIns = new LocalSignInWindows();
    await usesOneCleanSession("sign-in window", async (visit, index) => {
      const created = nextWindow();
      const opened = runCauseEffect(signIns.open({ serverId: "server", tabId: `tab-${index}` }, `${origin}/`));
      const contents = (await created).webContents;
      await loaded(contents);
      assert.equal(contents.session.isPersistent(), false);
      assert.equal(contents.session.cookies.listenerCount("changed"), 1);
      assert.equal(contents.session.listenerCount("will-download"), 2);
      await visit(contents);
      await runCauseEffect(signIns.discard());
      await opened;
    });
    recordCases("sign-in-window-reuses-clean-session");

    phase("human-check-window");
    const checks = new HumanCheckWindow({ parent: () => null, locale: () => "en" });
    await usesOneCleanSession("human check", async (visit) => {
      const created = nextWindow();
      const passed = runCauseEffect(checks.open(`${origin}/human-check`));
      const contents = (await created).webContents;
      await loaded(contents);
      await visit(contents);
      const wiped = lastWipeStep(contents.session);
      BrowserWindow.fromWebContents(contents)?.close();
      assert.equal(await passed, false);
      await wiped;
    });
    recordCases("human-check-reuses-clean-session");

    phase("open-page");
    const pool = new PrivateSessionPool("fixture-open");
    const used = pool.take();
    const open = await visitPage(used, `${origin}/`);
    await runCauseEffect(pool.release(used, []));
    assert.notEqual(pool.take(), used, "A session with an open page was given again.");
    const contents = open.webContents;
    open.destroy();
    await runCauseEffect(pool.release(used, [contents]));
    assert.equal(pool.take(), used);
    recordCases("open-page-keeps-its-session");

    const refused = pool.take();
    refused.clearAuthCache = () => Promise.reject(new Error("fixture"));
    await runCauseEffect(pool.release(refused, []));
    assert.notEqual(pool.take(), refused, "A session with a failed wipe was given again.");
    recordCases("failed-wipe-drops-session");

    await writeFixtureReport(reportPath, {
      status: "passed",
      runId,
      sourceSha: argument("source-sha"),
      harnessRuntime: argument("harness-runtime"),
      bunVersion: argument("bun-version"),
      electronVersion: process.versions.electron,
      platform: process.platform,
      cases,
      observed,
      evidenceBoundary:
        "Real Electron sessions with a loopback HTTP and HTTPS site. Private tabs, sign-in windows and human checks run one after the other and each page reports the data that it finds. The memory of the process is not measured here.",
    });
    await destroyFixture(browser, window);
    app.exit(0);
  } catch (error) {
    const message = redactText(error instanceof Error ? (error.stack ?? error.message) : String(error));
    process.stderr.write(`${message}\n`);
    await writeFixtureReport(reportPath, {
      status: "failed",
      runId,
      phase: currentPhase(),
      cases,
      observed,
      error: message,
    });
    app.exit(1);
  } finally {
    server.close();
    secureServer.close();
  }
}

const CLEAN_NETWORK = { cookie: null, authorization: null, tlsResumed: false, upgradedToHttps: false };

async function networkStateAfter(wipe: ((used: Session) => Promise<void>) | null, securePort: number) {
  const pool = new PrivateSessionPool("fixture-network");
  const used = pool.take();
  used.setCertificateVerifyProc((_request, callback) => callback(0));
  const secure = `https://${SITE}:${securePort}`;
  const closing: WebContents[] = [];
  for (const path of ["/", "/protected"]) {
    const visited = await visitPage(used, `${secure}${path}`, true);
    closing.push(visited.webContents);
    visited.destroy();
  }
  if (wipe) await wipe(used);
  else {
    await runCauseEffect(pool.release(used, closing));
    assert.equal(pool.take(), used, "The wiped session was not given again.");
  }
  await used.closeAllConnections();
  seen = [];
  (await visitPage(used, `${secure}/protected`)).destroy();
  const request = seen.find((item) => item.path === "/protected");
  assert(request);
  const plain = await visitPage(used, `http://${SITE}:${securePort}/`);
  const upgradedToHttps = plain.webContents.getURL().startsWith("https:");
  plain.destroy();
  const { cookie, authorization, tlsResumed } = request;
  return { cookie, authorization, tlsResumed, upgradedToHttps };
}

async function usesOneCleanSession(
  name: string,
  use: (visit: (contents: WebContents) => Promise<void>, index: number) => Promise<void>,
): Promise<void> {
  const sessions = new Set<Session>();
  for (let index = 0; index < USES; index += 1) {
    seen = [];
    await use(async (contents) => {
      sessions.add(contents.session);
      assert.deepEqual(await marks(contents), NO_DATA, `The ${name} found data of an earlier use.`);
      assert.equal(seen[0]?.cookie, null, `The ${name} sent a cookie of an earlier use.`);
      await contents.executeJavaScript("window.mark()");
      assert.ok((await contents.session.cookies.get({})).length >= 2);
    }, index);
  }
  observed.sessions[name] = sessions.size;
  assert.equal(sessions.size, 1, `The ${name} made ${sessions.size} sessions for ${USES} uses.`);
}

function lastWipeStep({ cookies }: Session): Promise<void> {
  const read = cookies.get.bind(cookies);
  return new Promise((resolve) => {
    cookies.get = async (filter) => {
      cookies.get = read;
      const left = await read(filter);
      setImmediate(resolve);
      return left;
    };
  });
}

function marks(contents: WebContents): Promise<PageData> {
  return contents.executeJavaScript("window.found");
}

async function privatePage(host: BrowserHost, url: string) {
  const before = new Set(webContents.getAllWebContents());
  const { id } = await runCauseEffect(host.openPrivate(url));
  const contents = webContents.getAllWebContents().find((item) => !before.has(item));
  assert(contents);
  return { id, contents };
}

async function visitPage(used: Session, url: string, signIn = false): Promise<BrowserWindow> {
  const visited = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, session: used },
  });
  visited.webContents.on("login", (event, _details, _authInfo, callback) => {
    if (!signIn) return;
    event.preventDefault();
    callback("fixture", "fixture");
  });
  await visited.loadURL(url).catch(() => undefined);
  return visited;
}

function nextWindow(): Promise<BrowserWindow> {
  return new Promise((resolve) => app.once("browser-window-created", (_event, created) => resolve(created)));
}

async function loaded(contents: WebContents): Promise<void> {
  if (contents.isLoading() || !contents.getURL()) await once(contents, "did-stop-loading");
}

async function certificate() {
  const key = join(fixtureRoot, "key.pem");
  const cert = join(fixtureRoot, "certificate.pem");
  await promisify(execFile)("openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "1",
    "-subj",
    `/CN=${SITE}`,
    "-keyout",
    key,
    "-out",
    cert,
  ]);
  return { key: await readFile(key), cert: await readFile(cert) };
}
