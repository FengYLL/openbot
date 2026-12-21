import assert from "node:assert/strict";
import { type ChildProcess, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { buildDesktopProbe, reportDesktopProbe, startDesktopProbe, until } from "./desktop-probe";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, ".openbot-build", "exit-watchdog-e2e");
const STUCK_EXIT_LIMIT_MS = 15_000;
const CLEAN_EXIT_LIMIT_MS = 5_000;
const WATCHDOG_LINE = "did not exit within";
const EXIT_COMMANDS = ["quit", "exit", "process-exit"] as const;

interface ExitResult {
  command: string;
  stalled: boolean;
  code: number | null;
  signal: NodeJS.Signals | null;
  exitMs: number;
  watchdogLine: boolean;
}

await mkdir(OUT, { recursive: true });
const root = await mkdtemp(join(tmpdir(), "openbot-exit-watchdog-"));
const bundle = join(root, "exit-watchdog-electron.mjs");
const fifo =
  process.platform === "win32" ? `\\\\.\\pipe\\openbot-exit-watchdog-${process.pid}` : join(root, "approval.fifo");
let stallServer: Server | undefined;
const children = new Set<ChildProcess>();
let launches = 0;
const results: { exits: ExitResult[]; relaunchHasLock?: boolean } = { exits: [] };
let passed = false;
let error: string | undefined;

try {
  buildDesktopProbe("exit-watchdog", bundle);
  stallServer = await startStallSource();

  for (const stalled of [false, true]) {
    for (const command of EXIT_COMMANDS) {
      const userData = join(root, `user-data-${command}-${stalled ? "stalled" : "clean"}`);
      const app = await launch(userData);
      assert.equal(app.hasLock, true, "the launch has the single-instance lock");
      if (stalled) app.child.stdin?.write("stall\n");
      const startedAt = Date.now();
      app.child.stdin?.write(`${command}\n`);
      const limit = stalled ? STUCK_EXIT_LIMIT_MS : CLEAN_EXIT_LIMIT_MS;
      const ended = await Promise.race([app.exited, sleep(limit).then(() => null)]);
      const exitMs = Date.now() - startedAt;
      const mainLog = join(userData, "logs", "main", "main.log");
      const result: ExitResult = {
        command,
        stalled,
        code: ended?.code ?? null,
        signal: ended?.signal ?? null,
        exitMs,
        watchdogLine: existsSync(mainLog) && readFileSync(mainLog, "utf8").includes(WATCHDOG_LINE),
      };
      results.exits.push(result);
      assert.ok(ended, `${command} (${stalled ? "stalled" : "clean"}) did not end within ${limit} ms`);
      if (stalled) {
        if (process.platform === "win32")
          assert.ok(result.code !== 0 && result.code !== null, `${command}: the watchdog stops a stuck exit`);
        else assert.equal(result.signal, "SIGKILL", `${command}: the watchdog stops a stuck exit`);
        result.watchdogLine = await until(
          () => existsSync(mainLog) && readFileSync(mainLog, "utf8").includes(WATCHDOG_LINE),
          `${command}: the watchdog line in the main log`,
        );
      } else {
        assert.equal(result.code, 0, `${command}: a clean exit keeps code 0`);
      }
    }
  }

  for (const result of results.exits.filter((exit) => !exit.stalled)) {
    const mainLog = join(root, `user-data-${result.command}-clean`, "logs", "main", "main.log");
    result.watchdogLine = existsSync(mainLog) && readFileSync(mainLog, "utf8").includes(WATCHDOG_LINE);
    assert.equal(result.watchdogLine, false, `${result.command}: a clean exit adds no watchdog line`);
  }

  const relaunch = await launch(join(root, "user-data-process-exit-stalled"));
  results.relaunchHasLock = relaunch.hasLock;
  assert.equal(relaunch.hasLock, true, "a launch after the stopped exit has the single-instance lock");
  relaunch.child.stdin?.end("quit\n");
  assert.equal((await relaunch.exited).code, 0, "the relaunch quits cleanly");
  passed = true;
} catch (cause) {
  error = cause instanceof Error ? cause.message : String(cause);
} finally {
  for (const child of children) {
    if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  stallServer?.close();
  await rm(root, { recursive: true, force: true });
  await reportDesktopProbe(OUT, { passed, results, error });
}

async function startStallSource(): Promise<Server | undefined> {
  if (process.platform !== "win32") {
    const fifoMade = spawnSync("mkfifo", [fifo]);
    assert.equal(fifoMade.status, 0, `mkfifo failed: ${fifoMade.stderr.toString()}`);
    return undefined;
  }
  const server = createServer((socket) => socket.on("error", () => undefined));
  await new Promise<void>((listening, failed) => {
    server.once("error", failed);
    server.listen(fifo, () => listening());
  });
  return server;
}

async function launch(userData: string) {
  launches += 1;
  const readyFile = join(root, `ready-${launches}.json`);
  const probe = startDesktopProbe({
    bundle,
    userData,
    readyFile,
    log: join(OUT, "electron.log"),
    append: true,
    switches: [`--fifo=${fifo}`],
  });
  children.add(probe.child);
  const hasLock = await probe.ready((ready) => {
    assert.ok(isDynamicRecord(ready) && typeof ready.hasLock === "boolean", "the ready file has the lock state");
    return ready.hasLock;
  });
  return { child: probe.child, exited: probe.exited, hasLock };
}
