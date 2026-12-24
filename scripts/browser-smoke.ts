import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { SECRET_PARTS, SKIP_TASK_SCENARIOS_FLAG, TASK_SCENARIOS } from "./browser-smoke-tasks";
import { withoutElectronRuntimeFlags } from "./electron-spawn-env";

const scriptsRoot = dirname(fileURLToPath(import.meta.url));
const projectRoot = dirname(scriptsRoot);

type Output = "inherit" | "filter-stderr" | string[];
type RunApp = (args: string[]) => Promise<number>;
type SmokeTask = { name: string; run: (app: RunApp) => Promise<number> };

const FIRST_DISPLAY = 100;
const DISPLAYS_PER_LANE = 50;
const skipSlowScriptPage = process.argv.includes("--skip-slow-script-page");
const jobs = jobCount();
const outputRoot = await mkdtemp(join(tmpdir(), "openbot-browser-build-"));
try {
  const outputPath = join(outputRoot, "browser-smoke.mjs");
  const smokeRoot = join(outputRoot, "single-process");
  const persistenceRoot = join(outputRoot, "cross-process");
  const buildCode = await run(process.execPath, [
    "build",
    join(scriptsRoot, "browser-smoke-electron.ts"),
    "--target=node",
    "--format=esm",
    "--external=electron",
    `--outfile=${outputPath}`,
  ]);
  if (buildCode !== 0) throw new Error("Unable to build browser smoke test.");

  const electron = join(projectRoot, "node_modules", ".bin", "electron");
  const electronFlags = process.platform === "linux" ? ["--no-sandbox"] : [];
  const runApp: RunApp = (args) => run(electron, [...electronFlags, outputPath, ...args], "filter-stderr");
  if (jobs !== null) {
    const tasks: SmokeTask[] = [
      {
        name: "core",
        run: (app) =>
          app([`--smoke-root=${join(outputRoot, "core")}`, "--skip-secret-handoff", SKIP_TASK_SCENARIOS_FLAG]),
      },
      ...SECRET_PARTS.map((part) => scenarioTask("secret-handoff", `--secret-part=${part}`)),
      ...(skipSlowScriptPage ? [] : [scenarioTask("slow-script-page")]),
      ...TASK_SCENARIOS.map((scenario) => scenarioTask(scenario)),
      { name: "persistence", run: (app) => runPersistencePhases(app, persistenceRoot) },
    ];
    process.exitCode = await runTasks(tasks, jobs, async (args, lane, lines) => {
      const display = String(FIRST_DISPLAY + lane * DISPLAYS_PER_LANE);
      const temporaryFolder = join(outputRoot, `tmp-${lane}`);
      await mkdir(temporaryFolder, { recursive: true });
      return run("xvfb-run", ["-n", display, "-a", electron, ...electronFlags, outputPath, ...args], lines, {
        ...process.env,
        TMPDIR: temporaryFolder,
      });
    });
  } else {
    const exitCode = await runApp([`--smoke-root=${smokeRoot}`, ...process.argv.slice(2)]);
    if (exitCode !== 0) {
      process.exitCode = exitCode;
    } else if (!process.argv.some((argument) => argument.startsWith("--scenario="))) {
      process.exitCode = await runPersistencePhases(runApp, persistenceRoot);
      if (!skipSlowScriptPage && process.exitCode === 0) {
        process.exitCode = await runApp([
          `--smoke-root=${join(outputRoot, "slow-script-page")}`,
          "--scenario=slow-script-page",
        ]);
      }
    }
  }
} finally {
  await rm(outputRoot, { recursive: true, force: true });
}

function jobCount(): number | null {
  const value = process.argv.find((argument) => argument.startsWith("--jobs="))?.slice("--jobs=".length);
  if (value === undefined) return null;
  const count = z.coerce.number().int().min(1).max(8).parse(value);
  const others = process.argv.slice(2).filter((argument) => !/^--(jobs=.*|skip-slow-script-page)$/.test(argument));
  if (others.length > 0) throw new Error(`--jobs runs every scenario. Remove ${others.join(", ")}.`);
  if (process.platform !== "linux") {
    throw new Error("--jobs needs Linux, because each process needs its own xvfb-run display to keep the focus.");
  }
  return count;
}

function scenarioTask(scenario: string, ...options: string[]): SmokeTask {
  const name = [scenario, ...options.map((option) => option.slice(option.indexOf("=") + 1))].join("-");
  return {
    name,
    run: (app) => app([`--smoke-root=${join(outputRoot, name)}`, `--scenario=${scenario}`, ...options]),
  };
}

async function runTasks(
  tasks: readonly SmokeTask[],
  lanes: number,
  start: (args: string[], lane: number, lines: string[]) => Promise<number>,
): Promise<0 | 1> {
  const waiting = [...tasks];
  const failed: string[] = [];
  const runLane = async (lane: number): Promise<void> => {
    for (let task = waiting.shift(); task; task = waiting.shift()) {
      const lines: string[] = [];
      const started = Date.now();
      const exitCode = await task.run((args) => start(args, lane, lines));
      if (exitCode !== 0) failed.push(task.name);
      const seconds = ((Date.now() - started) / 1_000).toFixed(1);
      const result = exitCode === 0 ? "passed" : `failed with exit code ${exitCode}`;
      process.stdout.write(`${[`Browser smoke task ${task.name} ${result} in ${seconds} s.`, ...lines].join("\n")}\n`);
    }
  };
  await Promise.all(Array.from({ length: lanes }, (_, lane) => runLane(lane)));
  process.stdout.write(
    failed.length === 0
      ? `All ${tasks.length} browser smoke tasks passed.\n`
      : `Browser smoke tasks failed: ${failed.join(", ")}.\n`,
  );
  return failed.length === 0 ? 0 : 1;
}

async function runPersistencePhases(app: RunApp, root: string): Promise<number> {
  const persistenceServer = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/persistence") {
      response.writeHead(404).end();
      return;
    }
    const phase = url.searchParams.get("phase");
    if (phase === "write") {
      response.setHeader(
        "set-cookie",
        "openbot_persistence=kept; Max-Age=31536000; Expires=Tue, 19 Jan 2038 03:14:07 GMT; Path=/; SameSite=Lax",
      );
    } else if (phase === "clear") {
      response.setHeader("set-cookie", "openbot_persistence=; Max-Age=0; Path=/; SameSite=Lax");
    }
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(persistencePage());
  });
  try {
    const persistenceOrigin = await listen(persistenceServer);
    for (const phase of ["write", "read-clear", "verify-cleared"]) {
      const exitCode = await app([
        `--smoke-root=${root}`,
        `--persistence-origin=${persistenceOrigin}`,
        `--persistence-phase=${phase}`,
      ]);
      if (exitCode !== 0) return exitCode;
    }
    return 0;
  } finally {
    await close(persistenceServer);
  }
}

function persistencePage(): string {
  return `<!doctype html><body>loading<script>
  const phase = new URL(location.href).searchParams.get("phase");
  const databaseName = "openbot-persistence-smoke";
  function openDatabase() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(databaseName, 1);
      request.onupgradeneeded = () => request.result.createObjectStore("state");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  async function writeDatabase() {
    const database = await openDatabase();
    const transaction = database.transaction("state", "readwrite");
    transaction.objectStore("state").put("kept", "session");
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
    database.close();
  }
  async function readDatabase() {
    const database = await openDatabase();
    const transaction = database.transaction("state", "readonly");
    const request = transaction.objectStore("state").get("session");
    const value = await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error);
    });
    database.close();
    return value;
  }
  function deleteDatabase() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase(databaseName);
      request.onsuccess = resolve;
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error("IndexedDB deletion was blocked."));
    });
  }
  async function main() {
    if (phase === "write") {
      localStorage.setItem("openbot-persistence", "kept");
      await writeDatabase();
    } else if (phase === "clear") {
      localStorage.removeItem("openbot-persistence");
      await deleteDatabase();
    }
    const indexedDbValue = phase === "clear" ? null : await readDatabase();
    document.body.textContent = JSON.stringify({
      ready: true,
      cookie: document.cookie,
      localStorage: localStorage.getItem("openbot-persistence"),
      indexedDb: indexedDbValue,
    });
  }
  main().catch((error) => {
    document.body.textContent = JSON.stringify({ ready: false, error: String(error) });
  });
</script></body>`;
}

function listen(server: ReturnType<typeof createServer>): Promise<string> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = z.object({ port: z.number().int() }).parse(server.address());
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

function close(server: ReturnType<typeof createServer>): Promise<void> {
  if (!server.listening) return Promise.resolve();
  return new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

function run(
  executable: string,
  arguments_: string[],
  output: Output = "inherit",
  environment: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const collected = Array.isArray(output) ? output : null;
    const child = spawn(executable, arguments_, {
      stdio: ["inherit", collected ? "pipe" : "inherit", output === "inherit" ? "inherit" : "pipe"],
      env: withoutElectronRuntimeFlags(environment),
    });
    for (const stream of [child.stdout, child.stderr]) {
      if (!stream) continue;
      const writeLine = collected
        ? (line: string) => collected.push(line)
        : (line: string) => process.stderr.write(`${line}\n`);
      createInterface({ input: stream }).on("line", withoutExpectedElectronNoise(writeLine));
    }
    child.once("error", reject);
    child.once(collected ? "close" : "exit", (code) => resolve(code ?? 1));
  });
}

function withoutExpectedElectronNoise(writeLine: (line: string) => unknown): (line: string) => void {
  let suppressTraceHint = false;
  return (line) => {
    const isExpectedAbort =
      /^\(node:\d+\) electron: Failed to load URL: http:\/\/127\.0\.0\.1:\d+\/abort with error: ERR_EMPTY_RESPONSE$/.test(
        line,
      );
    if (isExpectedAbort) {
      suppressTraceHint = true;
      return;
    }
    const isMacOsBackupServiceNoise =
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d+ Electron Helper\[\d+:\d+\] XPC error for connection com\.apple\.backupd\.sandbox\.xpc: Connection invalid$/.test(
        line,
      );
    if (isMacOsBackupServiceNoise) return;
    if (suppressTraceHint && line.startsWith("(Use `Electron --trace-warnings")) {
      suppressTraceHint = false;
      return;
    }
    suppressTraceHint = false;
    writeLine(line);
  };
}
