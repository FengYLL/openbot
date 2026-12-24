import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AppAppearance } from "@openbot/contracts/ipc";
import { createOpenBotLogger } from "@openbot/logging";
import { chromium, type Locator, type Page } from "playwright-core";
import { argument } from "./channel-e2e-support";
import { assertMutationAllowed, connectToDevApp } from "./dev-automation/cdp-client";
import { readDevInstanceRecords } from "./dev-automation/instance-registry";

const NAME = "server-switch-loading";
const ROOT = resolve(import.meta.dirname, "..");
const OUT = resolve(ROOT, ".openbot-build", NAME);
const REMOTE_FRAME_PREFIX = "openbot:remote-frame:v1:";
const SETTLED_MS = 1_000;
const SWITCH_LIMIT_MS = 15_000;
const COVER = ".app-loading";
const SWEEP = ".theme-sweep-canvas";
const HELD = ":active-view-transition-type(theme-sweep-held)";
const SERVER_KEYS = process.platform === "darwin" ? "Control+Meta" : "Control+Shift";
const storybook = argument("storybook")?.replace(/\/$/, "");
const surfaces = (argument("surfaces") ?? "desktop,web").split(",");
const logger = createOpenBotLogger(NAME);
const interrupts: InterruptReport[] = [];

interface Cover {
  scene: string;
  at: number;
  goneAt: number | null;
  inPane: boolean;
  left: number;
  width: number;
}

interface SwitchLog {
  active: boolean;
  startedAt: number;
  lastBusyAt: number;
  frames: number;
  framesWithoutRail: number;
  sweepAt: number | null;
  waveAt: number | null;
  waveShowsLoading: boolean;
  chatDrawnInWave: boolean;
  lateWaveFrames: number;
  sweepGoneAt: number | null;
  covers: Cover[];
}

interface SwitchReport extends SwitchLog {
  name: string;
  paneLeft: number;
  failures: string[];
}

interface InterruptReport {
  name: string;
  active: string | null;
  failures: string[];
}

declare global {
  interface Window {
    __switchLog?: SwitchLog;
  }
}

function recordSwitch(): void {
  if (window.__switchLog) window.__switchLog.active = false;
  const now = performance.now();
  const log: SwitchLog = {
    active: true,
    startedAt: now,
    lastBusyAt: now,
    frames: 0,
    framesWithoutRail: 0,
    sweepAt: null,
    waveAt: null,
    waveShowsLoading: false,
    chatDrawnInWave: false,
    lateWaveFrames: 0,
    sweepGoneAt: null,
    covers: [],
  };
  window.__switchLog = log;
  const seen = new Map<Element, Cover>();
  let lastFrame = now;
  let waveComposer: Element | null = null;
  const readFrame = () => {
    if (!log.active) return;
    const frameMs = performance.now() - lastFrame;
    lastFrame += frameMs;
    const at = Math.round(lastFrame - log.startedAt);
    log.frames += 1;
    if (document.querySelector(".theme-sweep-canvas")) {
      log.sweepAt ??= at;
      log.lastBusyAt = lastFrame;
      if (log.waveAt !== null && frameMs > 34) log.lateWaveFrames += 1;
      if (log.waveAt === null && !document.documentElement.matches(":active-view-transition-type(theme-sweep-held)")) {
        log.waveAt = at;
        log.waveShowsLoading = document.querySelector(".app-loading") !== null;
        waveComposer = document.querySelector(".composer");
      }
      const composer = document.querySelector(".composer");
      if (log.waveShowsLoading && composer !== null && composer !== waveComposer) log.chatDrawnInWave = true;
    } else if (log.sweepAt !== null) log.sweepGoneAt ??= at;
    const rail = document.querySelector('button[aria-label^="Open server menu"]')?.getBoundingClientRect();
    if (!rail?.width || document.elementFromPoint(rail.left + rail.width / 2, rail.top + 4)?.closest(".app-loading"))
      log.framesWithoutRail += 1;
    for (const [screen, cover] of seen) if (!screen.isConnected) cover.goneAt ??= at;
    for (const screen of document.querySelectorAll<HTMLElement>(".app-loading")) {
      log.lastBusyAt = lastFrame;
      if (seen.has(screen)) continue;
      const { left, width } = screen.getBoundingClientRect();
      const cover: Cover = {
        scene: screen.dataset.scene ?? "",
        at,
        goneAt: null,
        inPane: screen.closest(".app-frame-panes") !== null,
        left: Math.round(left),
        width: Math.round(width),
      };
      seen.set(screen, cover);
      log.covers.push(cover);
    }
    requestAnimationFrame(readFrame);
  };
  requestAnimationFrame(readFrame);
}

async function openServerRow(page: Page, server: string): Promise<Locator> {
  await page.keyboard.press("Escape");
  await page.locator('button[aria-label^="Open server menu"]').first().click();
  const row = page.locator(".server-menu-row").filter({ hasText: server }).first();
  await row.waitFor({ timeout: SWITCH_LIMIT_MS });
  return row;
}

async function openServerName(page: Page): Promise<string | null> {
  return page.evaluate(async () => (await window.openbot.servers.list()).find((entry) => entry.active)?.name ?? null);
}

async function serverDigit(page: Page, id: string): Promise<string> {
  const index = await page.evaluate(
    async (serverId) => (await window.openbot.servers.list()).findIndex((entry) => entry.id === serverId),
    id,
  );
  return String(index + 1);
}

async function interruptSwitch(
  page: Page,
  name: string,
  server: string,
  expected: string,
  interrupt: () => Promise<unknown>,
): Promise<InterruptReport> {
  const row = await openServerRow(page, server);
  await row.click();
  await page.waitForFunction(
    ({ sweep, held }) =>
      document.querySelector(sweep) !== null &&
      document.documentElement.matches(":active-view-transition") &&
      !document.documentElement.matches(held),
    { sweep: SWEEP, held: HELD },
    { polling: "raf", timeout: SWITCH_LIMIT_MS },
  );
  await interrupt();
  const failures: string[] = [];
  await page
    .waitForFunction(
      (busy) => document.querySelector(busy) === null && !document.documentElement.matches(":active-view-transition"),
      `${COVER}, ${SWEEP}`,
      { polling: 100, timeout: SWITCH_LIMIT_MS },
    )
    .catch(() => failures.push("the wave does not end and blocks the app"));
  await page.screenshot({ path: resolve(OUT, `${name}-end.png`) });
  const active = await openServerName(page);
  if (active !== expected) failures.push(`${active} is open, not ${expected}`);
  if (failures.length > 0) {
    await page.reload();
    await page.locator('button[aria-label^="Open server menu"]').first().waitFor({ timeout: SWITCH_LIMIT_MS });
  } else {
    await openServerRow(page, expected);
    await page.keyboard.press("Escape");
  }
  return { name, active, failures };
}

async function pressServerKey(page: Page, id: string): Promise<void> {
  await page.keyboard.press(`${SERVER_KEYS}+Digit${await serverDigit(page, id)}`);
}

async function changeThemeDuringSwitch(page: Page, server: string): Promise<InterruptReport> {
  const { appearance } = await page.evaluate(() => window.openbot.getAppAppearancePreference());
  const dark = await page.evaluate(() => document.documentElement.dataset.openbotColorScheme !== "light");
  const setAppearance = (next: AppAppearance) =>
    page.evaluate((value) => window.openbot.setAppAppearancePreference({ appearance: value }), next);
  try {
    return await interruptSwitch(page, "desktop-theme-in-wave", server, server, () =>
      setAppearance(dark ? "light" : "dark"),
    );
  } finally {
    await setAppearance(appearance);
  }
}

async function switchTo(
  page: Page,
  name: string,
  server: string,
  sweeps = true,
  slowServer = false,
): Promise<SwitchReport> {
  const row = await openServerRow(page, server);
  await page.evaluate(recordSwitch);
  await row.click();
  await page.waitForTimeout(600);
  await page.screenshot({ path: resolve(OUT, `${name}-600ms.png`) });
  await page.waitForFunction(
    ({ busy, settledMs }) =>
      document.querySelector(busy) === null &&
      performance.now() - (window.__switchLog?.lastBusyAt ?? Number.POSITIVE_INFINITY) > settledMs,
    { busy: `${COVER}, ${SWEEP}`, settledMs: SETTLED_MS },
    { polling: 100, timeout: SWITCH_LIMIT_MS },
  );
  await page.screenshot({ path: resolve(OUT, `${name}-end.png`) });
  const { log, paneLeft } = await page.evaluate(() => {
    const current = window.__switchLog;
    if (!current) throw new Error("The switch was not recorded.");
    current.active = false;
    const panes = document.querySelector(".app-frame-panes")?.getBoundingClientRect();
    return { log: current, paneLeft: Math.round(panes?.left ?? 0) };
  });
  await page.locator('button[aria-label^="Open server menu"]').first().click();
  const opened = page.locator('.server-menu-row[aria-current="true"]').filter({ hasText: server }).first();
  await opened.waitFor({ timeout: SWITCH_LIMIT_MS });
  await page.keyboard.press("Escape");
  const failures: string[] = [];
  if (sweeps && (log.sweepAt === null || log.sweepGoneAt === null)) failures.push("the sweep does not run to its end");
  if (!sweeps && log.sweepAt !== null) failures.push("the sweep runs with reduced motion");
  if (sweeps && !slowServer && log.waveShowsLoading) failures.push("the wave starts before the chat is ready");
  if (log.chatDrawnInWave) failures.push("the chat draws during the wave");
  if (log.framesWithoutRail > 0) failures.push(`${log.framesWithoutRail} frames hide the page rail`);
  if (log.covers.length > 1) failures.push(`${log.covers.length} loading screens show`);
  for (const cover of log.covers) {
    if (cover.scene === "layers") failures.push("the start animation shows");
    if (cover.width === 0) failures.push("the loading screen is not visible");
    if (!cover.inPane || cover.left < paneLeft) failures.push("the loading screen covers the full window");
  }
  return { ...log, name, paneLeft, failures };
}

async function checkDesktop(): Promise<SwitchReport[]> {
  const instance = readDevInstanceRecords().find(
    (record) => record.service === "test-client" && resolve(record.projectRoot) === ROOT,
  );
  assert.ok(
    instance,
    "Start `OPENBOT_DEV_CLIENT_TRANSPORT=webrtc OPENBOT_DEV_RTT_MS=300 bun run dev:test-client` first.",
  );
  assertMutationAllowed({
    command: "server-switch-loading switches",
    allowMutations: process.argv.includes("--allow-mutations"),
    instanceNamed: true,
    target: instance.instanceId,
  });
  const session = await connectToDevApp(instance.remoteDebuggingPort, logger, {
    expectedRendererPort: instance.rendererPort,
    ownerPid: instance.pid,
  });
  const { page } = session;
  try {
    const servers = await page.evaluate(() => window.openbot.servers.list());
    const remote = servers.find((server) => server.kind === "remote");
    const local = servers.find((server) => server.kind === "local");
    assert.ok(remote && local, "The test client needs its own server and one joined server.");
    const reports: SwitchReport[] = [];
    if (remote.active) reports.push(await switchTo(page, "desktop-first-local", local.name));
    await page.evaluate(
      ({ prefix, id }) => {
        for (const key of Object.keys(localStorage))
          if (key.startsWith(prefix) && key.endsWith(id)) localStorage.removeItem(key);
      },
      { prefix: REMOTE_FRAME_PREFIX, id: remote.id },
    );
    reports.push(await switchTo(page, "desktop-joined-first-open", remote.name, true, true));
    reports.push(await switchTo(page, "desktop-local", local.name));
    reports.push(await switchTo(page, "desktop-joined-saved", remote.name, true, true));
    interrupts.push(
      await interruptSwitch(page, "desktop-second-switch-in-wave", local.name, remote.name, () =>
        pressServerKey(page, remote.id),
      ),
    );
    interrupts.push(await changeThemeDuringSwitch(page, local.name));
    return reports;
  } finally {
    await session.close();
  }
}

async function checkWeb(): Promise<SwitchReport[]> {
  assert.ok(storybook, "Pass --storybook=<url> from `bun run storybook:static`, or --surfaces=desktop.");
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-US" });
    const checkStory = async (story: string, reducedMotion = false) => {
      const page = await context.newPage();
      if (reducedMotion) await page.emulateMedia({ reducedMotion: "reduce" });
      const slowServer = story === "slow-server-switch";
      const label = reducedMotion ? `web-${story}-reduced-motion` : `web-${story}`;
      await page.goto(`${storybook}/iframe.html?id=web-workspace--${story}&viewMode=story`, {
        timeout: 60_000,
        waitUntil: "commit",
      });
      await page.locator(".composer").first().waitFor({ timeout: 60_000 });
      await page.locator(COVER).waitFor({ state: "detached", timeout: SWITCH_LIMIT_MS });
      const there = await switchTo(page, label, "Second server", !reducedMotion, slowServer);
      const back = await switchTo(page, `${label}-back`, "First server", !reducedMotion, slowServer);
      await page.close();
      return [there, back];
    };
    const checkNarrowAgentList = async () => {
      const page = await context.newPage();
      await page.setViewportSize({ width: 640, height: 800 });
      await page.goto(`${storybook}/iframe.html?id=web-workspace--slow-server-switch&viewMode=story`, {
        timeout: 60_000,
        waitUntil: "commit",
      });
      await page.locator(".composer").first().waitFor({ timeout: 60_000 });
      await page.locator(COVER).waitFor({ state: "detached", timeout: SWITCH_LIMIT_MS });
      await page.getByRole("button", { name: "Agents", exact: true }).first().click();
      const report = await switchTo(page, "web-narrow-agent-list", "Second server", true, true);
      if (report.covers.length === 0) report.failures.push("no loading screen shows");
      await page.close();
      return report;
    };
    return [
      await checkNarrowAgentList(),
      ...(await checkStory("folder-servers")),
      ...(await checkStory("slow-server-switch")),
      ...(await checkStory("slow-server-switch", true)),
    ];
  } finally {
    await browser.close();
  }
}

mkdirSync(OUT, { recursive: true });
const errors: string[] = [];
const attempt = (surface: string, check: () => Promise<SwitchReport[]>) =>
  surfaces.includes(surface)
    ? check().catch((error: unknown) => {
        errors.push(`${surface}: ${error instanceof Error ? error.message : String(error)}`);
        return [];
      })
    : Promise.resolve([]);
const switches = [...(await attempt("desktop", checkDesktop)), ...(await attempt("web", checkWeb))];
const passed =
  errors.length === 0 &&
  switches.length > 0 &&
  [...switches, ...interrupts].every((entry) => entry.failures.length === 0);
const report = resolve(OUT, `report-${surfaces.join("-")}.json`);
writeFileSync(report, `${JSON.stringify({ passed, errors, switches, interrupts }, null, 2)}\n`);
for (const entry of switches) {
  const covers = entry.covers.map((cover) => `${cover.scene} ${cover.at}-${cover.goneAt} ms`).join(", ") || "no cover";
  const sweep =
    entry.sweepAt === null
      ? "no sweep"
      : `sweep ${entry.sweepAt}-${entry.sweepGoneAt} ms, wave at ${entry.waveAt} ms, ${entry.lateWaveFrames} late frames`;
  process.stdout.write(
    `${entry.failures.length === 0 ? "PASS" : "FAIL"} ${entry.name}: ${sweep}, ${covers}${entry.failures.map((failure) => `; ${failure}`).join("")}\n`,
  );
}
for (const entry of interrupts)
  process.stdout.write(
    `${entry.failures.length === 0 ? "PASS" : "FAIL"} ${entry.name}: ${entry.active} is open${entry.failures.map((failure) => `; ${failure}`).join("")}\n`,
  );
for (const error of errors) process.stdout.write(`${error}\n`);
process.stdout.write(`Report: ${report}\n`);
process.exitCode = passed ? 0 : 1;
