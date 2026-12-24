import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFile, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { providerFailureStatus } from "../src/backend/agent/provider-status";
import type { AgentClient } from "../src/backend/agent-client";
import { agentLaunchPath, type CodexCliInfo, resolveCodexCli } from "../src/backend/cli";
import { DashboardRefresher, dashboardCommandEnvironment } from "../src/backend/dashboard-refresher";
import { DASHBOARD_FILE, DashboardStore } from "../src/backend/dashboard-store";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { NO_PROVIDER_CREDENTIALS, requireProviderDriver } from "../src/backend/provider-drivers";
import { writeProviderReport } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.openbot-build/codex-login-path-e2e");
const ROOT_VARIABLE = "OPENBOT_CODEX_LOGIN_PATH_E2E_ROOT";

if (process.env[ROOT_VARIABLE] === undefined) {
  const root = await mkdtemp(join(tmpdir(), "openbot-codex-login-path-e2e-"));
  const home = join(root, "home");
  await mkdir(home, { recursive: true });
  await writeFile(
    join(home, ".bash_profile"),
    `echo read >> "${join(root, "shell-reads.txt")}"\nexport PATH="${join(home, "tools")}:/usr/bin:/bin"\n`,
  );
  for (const name of [".zprofile", ".zshrc", ".profile"]) await writeFile(join(home, name), "");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    [ROOT_VARIABLE]: root,
    HOME: home,
    SHELL: "/bin/bash",
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
  };
  delete env.ZDOTDIR;
  delete env.OPENBOT_CODEX_PATH;
  const child = spawnSync(process.execPath, [import.meta.filename], { stdio: "inherit", env });
  await rm(root, { recursive: true, force: true });
  process.exit(child.status ?? 1);
}

const root = process.env[ROOT_VARIABLE];
type Status = ReturnType<typeof providerFailureStatus>;
interface Report {
  passed: boolean;
  cases: {
    loginPath?: { executable: string; version: string; sessionPath: string };
    fallbackFolder?: { executable: string; sessionPath: string };
    scheduledRefresh?: { refreshes: number; shellReads: number; startSeesNewFolder: boolean; cardAfterEdit: string };
    statusMessages?: { managed: Status; system: Status; missing: Status };
  };
  error?: string;
}
const report: Report = { passed: false, cases: {} };
const clients: AgentClient[] = [];

async function lineCount(path: string): Promise<number> {
  return (await readFile(path, "utf8")).split("\n").length - 1;
}

async function scheduledRefreshCase(home: string): Promise<NonNullable<Report["cases"]["scheduledRefresh"]>> {
  const shellReads = join(root, "shell-reads.txt");
  const runs = join(root, "card-runs.txt");
  const late = join(home, "late-tools");
  await mkdir(late, { recursive: true });
  await writeFile(join(late, "openbot-e2e-late-tool"), "#!/bin/sh\necho found\n");
  await chmod(join(late, "openbot-e2e-late-tool"), 0o755);
  const store = new DashboardStore(join(root, DASHBOARD_FILE));
  await runCauseEffect(store.initialize());
  const refresher = new DashboardRefresher({
    store,
    context: (_agentId, caller) =>
      agentLaunchPath(process.platform, caller).pipe(
        Effect.orDie,
        Effect.map((path) => ({ cwd: root, env: dashboardCommandEnvironment(path) })),
      ),
  });
  const cardId = "login-path-card";
  const command = `echo run >> "${runs}"; echo $(grep -c run "${runs}"); openbot-e2e-late-tool 2>/dev/null || echo missing`;
  await runCauseEffect(
    store.mutate({
      type: "add",
      card: {
        id: cardId,
        agentId: "login-path-agent",
        title: "Runs",
        body: { kind: "stat", value: "0" },
        refresh: { command, everySeconds: 60 },
      },
    }),
  );
  const shown = () => store.getSnapshot().cards.find((card) => card.id === cardId)?.body;
  const refreshed = (run: number) =>
    new Promise<string>((done, fail) => {
      const deadline = setTimeout(() => fail(new Error(`Card refresh ${run} did not finish.`)), 10_000);
      const check = () => {
        const body = shown();
        if (body?.kind !== "stat" || body.value !== String(run)) return;
        clearTimeout(deadline);
        stopListening();
        done(body.caption ?? "");
      };
      const stopListening = store.onChanged(check);
      check();
    });
  const realNow = Date.now;
  let skipped = 0;
  Date.now = () => realNow() + skipped;
  let columns = 1;
  const nextMinute = async (run: number) => {
    const skipMinute = () => {
      skipped += 61_000;
      columns = columns === 1 ? 2 : 1;
      return runCauseEffect(store.mutate({ type: "resize", cardId, cols: columns, rows: 1 }));
    };
    const skipping = setInterval(() => void skipMinute(), 200);
    try {
      return await refreshed(run);
    } finally {
      clearInterval(skipping);
    }
  };
  try {
    refresher.start();
    assert.equal(await refreshed(1), "missing");
    const readsAtStart = await lineCount(shellReads);
    const lastRun = 6;
    for (let run = 2; run <= lastRun; run += 1) await nextMinute(run);
    const addedReads = (await lineCount(shellReads)) - readsAtStart;
    assert.equal(
      addedReads,
      0,
      "Periodic card refreshes use the login PATH again while the profile files are the same.",
    );
    await appendFile(join(home, ".bash_profile"), `export PATH="${late}:$PATH"\n`);
    const startPath = await runCauseEffect(agentLaunchPath());
    const startSeesNewFolder = startPath?.split(":").includes(late) ?? false;
    assert.ok(startSeesNewFolder, "An agent that starts after a profile edit gets the new PATH.");
    const cardAfterEdit = await nextMinute(lastRun + 1);
    assert.equal(cardAfterEdit, "found", "The next card refresh finds the new tool.");
    return { refreshes: lastRun, shellReads: addedReads, startSeesNewFolder, cardAfterEdit };
  } finally {
    Date.now = realNow;
    await runCauseEffect(refresher.dispose());
  }
}

async function writeStandIn(folder: string, name: string, codexFolder: string, recorded: string): Promise<string> {
  await mkdir(folder, { recursive: true });
  await mkdir(codexFolder, { recursive: true });
  const interpreter = join(folder, name);
  await writeFile(interpreter, '#!/bin/sh\nexec /bin/sh "$@"\n');
  await chmod(interpreter, 0o755);
  const codex = join(codexFolder, "codex");
  await writeFile(
    codex,
    [
      `#!/usr/bin/env ${name}`,
      'if [ "$1" = "--version" ]; then echo "codex-cli 0.200.0"; exit 0; fi',
      `printf %s "$PATH" > "${recorded}.tmp"`,
      `mv "${recorded}.tmp" "${recorded}"`,
      "exec cat > /dev/null",
      "",
    ].join("\n"),
  );
  await chmod(codex, 0o755);
  return codex;
}

async function appServerPath(cli: CodexCliInfo, recorded: string): Promise<string> {
  const client = requireProviderDriver("codex").createClient(cli, 30_000, NO_PROVIDER_CREDENTIALS);
  clients.push(client);
  client.start();
  return await new Promise<string>((done, fail) => {
    let expired = false;
    const deadline = setTimeout(() => {
      expired = true;
      fail(new Error("The Codex app-server process did not start."));
    }, 10_000);
    const poll = () =>
      readFile(recorded, "utf8").then(
        (text) => {
          clearTimeout(deadline);
          done(text);
        },
        () => {
          if (!expired) setTimeout(poll, 50);
        },
      );
    poll();
  });
}

try {
  assert.notEqual(process.platform, "win32", "Windows has no login shell; this script covers macOS and Linux.");
  const home = join(root, "home");
  const tools = join(home, "tools");

  const loginRecorded = join(root, "login-path.txt");
  const loginCodex = await writeStandIn(tools, "openbot-e2e-node", tools, loginRecorded);
  const loginCli = await runCauseEffect(resolveCodexCli({ bundledExecutable: null }));
  assert.equal(loginCli.executable, loginCodex, "Codex is found on the login shell's PATH from $SHELL.");
  assert.equal(loginCli.version, "0.200.0", "`codex --version` runs with the login shell's PATH.");
  const loginSession = await appServerPath(loginCli, loginRecorded);
  assert.ok(loginSession.split(":").includes(tools), "The app-server process starts with the login PATH.");
  report.cases.loginPath = { executable: loginCli.executable, version: loginCli.version, sessionPath: loginSession };

  await rm(loginCodex);
  const volta = join(home, ".volta", "bin");
  const voltaRecorded = join(root, "volta-path.txt");
  const voltaCodex = await writeStandIn(volta, "openbot-e2e-volta-node", volta, voltaRecorded);
  const voltaCli = await runCauseEffect(resolveCodexCli({ bundledExecutable: null }));
  assert.equal(voltaCli.executable, voltaCodex, "Codex is found in the Volta fallback folder.");
  const voltaSession = await appServerPath(voltaCli, voltaRecorded);
  assert.ok(voltaSession.split(":").includes(volta), "The app-server process starts with Codex's own folder.");
  report.cases.fallbackFolder = { executable: voltaCli.executable, sessionPath: voltaSession };

  const broken = join(root, "broken-codex");
  await writeFile(broken, "#!/bin/sh\nexit 1\n");
  await chmod(broken, 0o755);
  const failure = async (input: Parameters<typeof resolveCodexCli>[0]) => {
    const error = await Effect.runPromise(Effect.flip(resolveCodexCli(input)));
    return providerFailureStatus("codex", error.cause, null);
  };
  const managed = await failure({ systemCandidates: [], bundledExecutable: broken });
  assert.deepEqual(managed, {
    state: "error",
    version: null,
    message: sourceText("error.provider.codexManagedNotStarted"),
  });
  const system = await failure({ systemCandidates: [broken], bundledExecutable: null });
  assert.deepEqual(system, {
    state: "error",
    version: null,
    message: sourceText("error.provider.codexNotStartedHint"),
  });
  const missing = await failure({ systemCandidates: [], bundledExecutable: null });
  assert.deepEqual(missing, { state: "error", version: null, message: sourceText("error.provider.codexMissing") });
  report.cases.statusMessages = { managed, system, missing };

  report.cases.scheduledRefresh = await scheduledRefreshCase(home);
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
} finally {
  for (const client of clients) await runCauseEffect(client.stop()).catch(() => undefined);
}

process.stdout.write(await writeProviderReport(OUT, report));
process.exit(report.passed ? 0 : 1);
