import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AGENT_PROVIDERS } from "@openbot/contracts/ipc";
import { ContextResetBusyError } from "@openbot/contracts/team-protocol/context-reset-v1";
import {
  idleAgentBrowser,
  installFakeAgent,
  readJsonl,
  waitForProvider,
  writeProviderReport,
} from "./provider-fakes/host";

const live = process.argv.includes("--live");
const OUT = resolve(import.meta.dirname, "../.openbot-build/antigravity-check-model-e2e");
const NEON = "gemini-4-neon";
const CARBON = "gemini-4-carbon";
const HELIUM = "gemini-helium";
const HYDROGEN = "gemini-4-hydrogen";
const ALL = [NEON, CARBON, HELIUM, HYDROGEN];

interface Case {
  name: string;
  listed: readonly string[];
  model: string;
  checks: string;
  title: string;
}

const CASES: Case[] = [
  { name: "neon", listed: ALL, model: NEON, checks: HYDROGEN, title: NEON },
  { name: "carbon", listed: ALL, model: CARBON, checks: HYDROGEN, title: CARBON },
  { name: "helium", listed: ALL, model: HELIUM, checks: HELIUM, title: HELIUM },
  { name: "hydrogen", listed: ALL, model: HYDROGEN, checks: HYDROGEN, title: HYDROGEN },
  { name: "neon-without-hydrogen", listed: [NEON, CARBON, HELIUM], model: NEON, checks: NEON, title: NEON },
];

interface Prompt {
  event: string;
  kind: string;
  model: string | null;
  pid?: number;
  addedAccount?: boolean;
  at?: number;
}

interface CaseReport {
  name: string;
  recorded: Record<string, string[]>;
  sent: Record<string, string[]> | null;
}

interface AccountCaseReport {
  afterIdleStops?: string | undefined;
  afterAppRestart?: string | undefined;
  ranOn?: string | null;
  afterRemoval?: string | undefined;
}

const report: {
  passed: boolean;
  live: boolean;
  cases: CaseReport[];
  addedAccount?: AccountCaseReport;
  error?: string;
} = {
  passed: false,
  live,
  cases: [],
};
const root = await mkdtemp(join(tmpdir(), "openbot-antigravity-check-model-"));
const executable = join(root, "bin", "antigravity");
const logPath = join(root, "agent.jsonl");

if (!live) {
  process.env.HOME = join(root, "home");
  process.env.GEMINI_HOME = join(root, "home", ".gemini");
  process.env.OPENBOT_ANTIGRAVITY_PATH = executable;
  mkdirSync(process.env.HOME, { recursive: true });
}

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");
const { ProviderAccountStore } = await import("../src/backend/agent/provider-account-store");

function byKind(entries: readonly { kind: string; model: string | null }[]): Record<string, string[]> {
  const models: Record<string, string[]> = {};
  for (const { kind, model } of entries) {
    const known = models[kind] ?? [];
    models[kind] = [...new Set([...known, model ?? "none"])];
  }
  return models;
}

async function runCase(entry: Case): Promise<void> {
  const folder = join(root, entry.name);
  const home = join(folder, "home");
  mkdirSync(home, { recursive: true });
  const sentBefore = (await readJsonl<Prompt>(logPath)).length;
  if (!live)
    await installFakeAgent(executable, "antigravity-check-model", {
      FAKE_LOG: logPath,
      FAKE_MODELS: entry.listed.join(","),
    });
  const database = new OpenBotDatabase(join(folder, "user-data"));
  const store = new AgentStore(join(folder, "user-data"), home, database);
  const mailbox = new MailboxStore(join(folder, "user-data"), store.sharedRoot, store.database);
  const agents = new AgentService({
    store,
    mailbox,
    browser: idleAgentBrowser,
    preferredProvider: "antigravity",
    offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "antigravity"),
    finishCheck: true,
    memoryReviewInterval: () => 20,
  });
  let connection: DatabaseSync | null = null;
  const reader = () => {
    connection ??= new DatabaseSync(database.path);
    return connection;
  };
  const closeReader = () => connection?.close();
  const recorded = () =>
    byKind(
      reader()
        .prepare("SELECT session_id, model FROM agent_usage_records ORDER BY recorded_at")
        .all()
        .map((row) => ({ kind: String(row.session_id).split(":")[0] ?? "", model: String(row.model) }))
        .filter(({ kind }) => ["finish-check", "memory-review", "thread-title"].includes(kind)),
    );
  const waitForRecord = (kind: string) =>
    waitForProvider(`${entry.name}: the usage of the ${kind}`, () => recorded()[kind], live ? 180_000 : 30_000);
  const idle = (agentId: string) =>
    agents.listQueue(agentId).deliveries.every(({ status }) => !["queued", "starting", "running"].includes(status));
  try {
    await runCauseEffect(agents.initialize());
    const agent = await runCauseEffect(
      agents.createAgent({
        name: "Check model",
        description: "Checks the model of the background checks.",
        avatarSeed: "check-model",
        avatarHue: null,
        initialMessage: "Hello.",
        provider: "antigravity",
        model: entry.model,
      }),
    );
    const workspace = store.list().find(({ id }) => id === agent.id)?.workspacePath;
    assert.ok(workspace, "The agent has a workspace.");
    writeFileSync(join(workspace, "notes.txt"), "tomatoes\nbasil\nmint\n");
    await waitForProvider(`${entry.name}: the welcome turn to end`, () => idle(agent.id), 180_000);
    await runCauseEffect(
      agents.sendMessage({ agentId: agent.id, text: "Read notes.txt in your workspace. How many lines does it have?" }),
    );
    await waitForRecord("finish-check");
    await waitForProvider(`${entry.name}: the first turn to end`, () => idle(agent.id), 180_000);
    await runCauseEffect(agents.startTask({ agentId: agent.id, text: "Read notes.txt and name the first plant." }));
    await waitForRecord("thread-title");
    await waitForProvider(`${entry.name}: the thread to end`, () => idle(agent.id), 180_000);
    await waitForProvider(
      `${entry.name}: the chat to accept a clear`,
      () =>
        runCauseEffect(agents.clearAgentContext(agent.id)).then(
          () => true,
          (error) => {
            if (error instanceof ContextResetBusyError) return false;
            throw error;
          },
        ),
      180_000,
    );
    await waitForRecord("memory-review");
    const models = recorded();
    const sent = live
      ? null
      : byKind((await readJsonl<Prompt>(logPath)).slice(sentBefore).filter(({ event }) => event === "prompt"));
    report.cases.push({ name: entry.name, recorded: models, sent });
    const expected = { "finish-check": [entry.checks], "memory-review": [entry.checks], "thread-title": [entry.title] };
    assert.deepEqual(models, expected, `${entry.name}: the recorded models`);
    if (sent) assert.deepEqual(sent, { chat: [entry.model], ...expected }, `${entry.name}: the models Gemini ran`);
  } finally {
    await runCauseEffect(agents.stop()).catch(() => {});
    closeReader();
    database.close();
  }
}

async function runAccountCase(): Promise<void> {
  const folder = join(root, "added-account");
  const home = join(folder, "home");
  const accountModels = join(folder, "account-models");
  mkdirSync(home, { recursive: true });
  const listShort = (...added: string[]) => writeFileSync(accountModels, [HELIUM, HYDROGEN, ...added].join(","));
  const listAll = () => writeFileSync(accountModels, [NEON, HELIUM, HYDROGEN].join(","));
  listShort();
  await rm(logPath, { force: true });
  await installFakeAgent(executable, "antigravity-check-model", {
    FAKE_LOG: logPath,
    FAKE_MODELS: [HELIUM, HYDROGEN].join(","),
    FAKE_ACCOUNT_MODELS_FILE: accountModels,
  });
  const accounts = new ProviderAccountStore(join(folder, "accounts.json"), join(folder, "provider-accounts"));
  await runCauseEffect(accounts.load());
  const account = await runCauseEffect(accounts.create("antigravity"));
  assert.ok(account);
  const database = new OpenBotDatabase(join(folder, "user-data"));
  const realNow = Date.now;
  let skewMs = 0;
  Date.now = () => realNow() + skewMs;
  const startApp = async () => {
    const store = new AgentStore(join(folder, "user-data"), home, database);
    const service = new AgentService({
      store,
      mailbox: new MailboxStore(join(folder, "user-data"), store.sharedRoot, store.database),
      browser: idleAgentBrowser,
      providerAccounts: accounts,
      preferredProvider: "antigravity",
      offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "antigravity"),
      providerIdleRelease: { afterMs: 10 * 60_000, checkMs: 100 },
    });
    await runCauseEffect(service.initialize());
    return service;
  };
  let app = await startApp();
  const log = () => readJsonl<Prompt>(logPath);
  const alive = (entry: Prompt) => {
    try {
      process.kill(entry.pid ?? 0, 0);
      return true;
    } catch {
      return false;
    }
  };
  const idle = (agentId: string) =>
    app.listQueue(agentId).deliveries.every(({ status }) => !["queued", "starting", "running"].includes(status));
  const say = async (agentId: string) => {
    await runCauseEffect(app.sendMessage({ agentId, text: "Hello again." }));
    await waitForProvider("the turn to end", () => idle(agentId), 30_000);
  };
  const startCheckEnded = async (since: number) => {
    await waitForProvider(
      "the model checks after a start to end",
      async () => {
        const entries = (await log()).slice(since);
        const starts = entries.filter((entry) => entry.event === "start");
        const checks = starts.filter((entry) => entry.addedAccount);
        const readAgain = starts.some(
          (start) =>
            !start.addedAccount &&
            entries.some(
              ({ event, pid, at }) => event === "open" && pid === start.pid && (at ?? 0) - (start.at ?? 0) > 4_000,
            ),
        );
        return readAgain && checks.length > 0 && !checks.some(alive);
      },
      30_000,
    );
  };
  const create = (name: string, providerAccountId?: string) =>
    runCauseEffect(
      app.createAgent({
        name,
        description: name,
        avatarSeed: name.toLowerCase(),
        avatarHue: null,
        initialMessage: "Hello.",
        provider: "antigravity",
        model: HELIUM,
        ...(providerAccountId ? { providerAccountId } : {}),
      }),
    );
  const lists = (modelId: string) =>
    app
      .getStatus()
      .providers?.find((row) => row.id === "antigravity")
      ?.accounts?.find((row) => row.id === account.id)
      ?.models?.some((model) => model.id === modelId) === true;
  const listsNeon = () => lists(NEON);
  const modelOf = (agentId: string) => app.listAgents().find((agent) => agent.id === agentId)?.model;
  const stopIdle = async () => {
    skewMs += 11 * 60_000;
    await waitForProvider(
      "the idle processes to stop",
      async () => !(await log()).some((entry) => entry.event === "start" && alive(entry)),
      30_000,
    );
  };
  const wake = async (own: string, ...added: string[]) => {
    const since = (await log()).length;
    listShort(...added);
    await say(own);
    await startCheckEnded(since);
    await say(own);
  };
  try {
    const own = await create("Own");
    await startCheckEnded(0);
    listAll();
    const team = await create("Team", account.id);
    await waitForProvider("the account to list the model", listsNeon, 30_000);
    await waitForProvider("the first turn to end", () => idle(team.id), 30_000);
    await runCauseEffect(app.updateAgent({ agentId: team.id, model: NEON }));

    for (let stop = 0; stop < 2; stop += 1) {
      await stopIdle();
      await wake(own.id, CARBON);
      assert.ok(lists(CARBON), "the account lists a model that only the account check found");
      report.addedAccount = { afterIdleStops: modelOf(team.id) };
      assert.equal(modelOf(team.id), NEON, `the agent keeps its model after idle stop ${stop + 1}`);
      listAll();
      await say(team.id);
    }

    await runCauseEffect(app.stop());
    listShort();
    const since = (await log()).length;
    app = await startApp();
    await say(own.id);
    await startCheckEnded(since);
    await stopIdle();
    await wake(own.id);
    report.addedAccount = { ...report.addedAccount, afterAppRestart: modelOf(team.id) };
    assert.equal(modelOf(team.id), NEON, "the agent keeps its model after an app restart");
    listAll();
    await say(team.id);
    const ranOn = (await log()).findLast((entry) => entry.event === "prompt" && entry.addedAccount)?.model;
    report.addedAccount = { ...report.addedAccount, ranOn: ranOn ?? null };
    assert.equal(ranOn, NEON, "the agent runs on its model");
    await waitForProvider("the account to list the model again", listsNeon, 30_000);

    for (let stop = 0; stop < 3; stop += 1) {
      await stopIdle();
      await wake(own.id);
      if (modelOf(team.id) !== NEON) break;
      await say(team.id);
      await waitForProvider("the account to drop the model", () => !listsNeon(), 30_000);
    }
    report.addedAccount = { ...report.addedAccount, afterRemoval: modelOf(team.id) };
    assert.notEqual(modelOf(team.id), NEON, "the agent leaves a model that its account lost");
  } finally {
    await runCauseEffect(app.stop()).catch(() => {});
    Date.now = realNow;
    database.close();
  }
}

try {
  if (!live) await runAccountCase();
  for (const entry of live ? CASES.slice(0, 1) : CASES) await runCase(entry);
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
} finally {
  const output = await writeProviderReport(OUT, report, live ? "report-live.json" : "report.json");
  await rm(root, { recursive: true, force: true });
  process.stdout.write(output);
  process.exit(report.passed ? 0 : 1);
}
