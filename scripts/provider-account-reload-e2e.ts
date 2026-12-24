import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { agentProviderName, type ProviderAccountState } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { ConversationRuntime } from "../src/backend/agent/conversation-runtime";
import { ProviderAccountStore } from "../src/backend/agent/provider-account-store";
import { type AgentClientFactory, ProviderRuntime } from "../src/backend/agent/provider-runtime";
import { AgentStore } from "../src/backend/agent-store";
import { CodexAppServerClient } from "../src/backend/app-server-client";
import { ClaudeAgentClient } from "../src/backend/claude-client";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import { BUILT_IN_PROVIDER_DRIVERS, NO_PROVIDER_CREDENTIALS } from "../src/backend/provider-drivers";

import { claudeUsageQuery, writeProviderReport } from "./provider-fakes/host";

const executableVars = { codex: "OPENBOT_CODEX_PATH", claude: "OPENBOT_CLAUDE_PATH" };
type Provider = keyof typeof executableVars;
const homeVars = { codex: "CODEX_HOME", claude: "CLAUDE_CONFIG_DIR" };
const providersToCheck = ["codex", "claude"] as const;
const cliVersion = {
  codex: ["codex-cli 0.163.0", "codex-cli 0.164.0"],
  claude: ["2.1.304 (Claude Code)", "2.1.305 (Claude Code)"],
};
const fixtureName = "fixture-account.json";
const cliSource = `
const { join } = require("node:path");
const { existsSync, readFileSync, writeFileSync } = require("node:fs");
function readLogin() {
  const identity = JSON.parse(readFileSync(join(folder, "fixture-account.json"), "utf8"));
  return identity.email;
}
if (process.argv.includes("--version")) {
  console.log(version);
  process.exit(0);
}
if (provider === "claude") {
  if (process.argv.slice(2).join(" ") !== "auth status --json") process.exit(2);
  const email = readLogin();
  console.log(JSON.stringify({ subscriptionType: "pro", email, loggedIn: email !== null }));
  process.exit(Number(email === null));
}
const methods = {
  initialize: () => ({}),
  "model/list": () => ({
    data: [
      { displayName: "GPT-5.5", model: "gpt-5.5" },
      ...(folder.includes("default-") ? [] : [{ displayName: "GPT-6.2 Astra", model: "gpt-6.2-astra" }]),
    ],
  }),
  "config/batchWrite": () => ({}),
  "config/read": () => ({ layers: [], config: { mcp_servers: {} } }),
  "plugin/list": () => ({ marketplaces: [] }),
  "account/read": () => {
    const email = readLogin();
    return { account: email === null ? null : { email, type: "chatgpt" } };
  },
  "account/rateLimits/read": () => ({ rateLimitsByLimitId: null, rateLimits: null }),
};
function handle({ method, id }) {
  if (id === undefined) return;
  if (!Object.hasOwn(methods, method)) {
    return { id, error: { code: -32601, message: "Unsupported fixture method" } };
  }
  if (method === "account/rateLimits/read" && existsSync(join(folder, "usage-refused"))) {
    writeFileSync(join(folder, "usage-read"), "");
    return { id, error: { message: "Usage service refused the read", code: -32603 } };
  }
  return { id, result: methods[method]() };
}
require("node:readline").createInterface({ input: process.stdin }).on("line", input => {
  const response = handle(JSON.parse(input));
  if (response) console.log(JSON.stringify(response));
});
`;

async function saveAccount(home: string, email: string | null) {
  await mkdir(home, { recursive: true });
  await writeFile(join(home, fixtureName), JSON.stringify({ email }));
}

export async function checkProviderAccountReload(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "openbot-account-reload-"));
  const out = resolve(import.meta.dirname, "../.openbot-build/provider-update-busy-e2e");
  const defaultHome = (id: Provider) => join(root, `default-${id}`);
  const changes = new EventEmitter();
  const results: Array<{ name: string; passed: boolean }> = [];
  const savedEnvironment = Object.values(executableVars).map((variable) => [variable, process.env[variable]] as const);
  const accountsPath = join(root, "accounts.json");
  const accountsRoot = join(root, "accounts");
  const profile = join(root, "profile");
  const database = new OpenBotDatabase(profile);
  const agents = new AgentStore(profile, join(root, "home"), database);

  async function install(updated: boolean) {
    for (const id of providersToCheck) {
      const file = join(root, `${id}${updated ? "-updated" : ""}.cjs`);
      const source = [
        `#!${process.execPath}`,
        `const provider = ${JSON.stringify(id)};`,
        `const version = ${JSON.stringify(cliVersion[id][Number(updated)])};`,
        `const folder = process.env.${homeVars[id]};`,
        cliSource,
      ];
      await writeFile(file, source.join("\n"), { mode: 0o755 });
      process.env[executableVars[id]] = file;
    }
  }

  let claudeUsageRefused = false;
  let claudeUsageReads = 0;

  const clientFactory: AgentClientFactory = (provider, cli, _, accountEnvironment) => {
    const environment = (id: Provider) => ({ [homeVars[id]]: defaultHome(id), ...accountEnvironment });
    if (provider === "codex") return new CodexAppServerClient(cli.executable, 5000, environment(provider));
    assert.equal(provider, "claude");
    return new ClaudeAgentClient(
      cli,
      claudeUsageQuery(() => {
        if (!claudeUsageRefused) return { rate_limits_available: false };
        claudeUsageReads += 1;
        return { rate_limits_available: true };
      }),
      undefined,
      5_000,
      () => [],
      undefined,
      undefined,
      undefined,
      join(root, "claude-state"),
      () => environment("claude"),
    );
  };

  function createRuntime(accounts: ProviderAccountStore) {
    const noop = () => undefined;
    const complete = () => Effect.void;
    const inactive = () => false;
    const conversation = new ConversationRuntime(agents, noop, () => agents.list());
    const offProviders = BUILT_IN_PROVIDER_DRIVERS.flatMap(({ id }) => (id === "claude" || id === "codex" ? [] : [id]));
    return new ProviderRuntime({
      conversation,
      clientFactory,
      accounts,
      offProviders,
      requestTimeoutMs: 5000,
      credentials: NO_PROVIDER_CREDENTIALS,
      preferredProvider: "codex",
      bundledExecutables: {},
      emitError: noop,
      emit: changes.emit.bind(changes, "status"),
      redactMcp: (value) => value,
      hooks: {
        bindClient: noop,
        sharedRoot: () => join(root, "shared"),
        captureConfigRevision: () => 0,
        isAgentBusy: inactive,
        isStopping: inactive,
        isProviderBusy: inactive,
        isProviderAssigned: () => true,
        onProviderLost: noop,
        onProviderResumed: noop,
        onProviderActivated: complete,
        onClientStopped: complete,
        onProvidersReady: complete,
        onAgentClientLost: complete,
      },
    });
  }

  async function waitForStatus(missing: string, ready: () => boolean) {
    const pending = Promise.withResolvers<void>();
    const check = () => {
      if (ready()) pending.resolve();
    };
    const timeout = setTimeout(() => pending.reject(new Error(missing)), 5000);
    changes.on("status", check);
    try {
      check();
      await pending.promise;
    } finally {
      clearTimeout(timeout);
      changes.off("status", check);
    }
  }

  const accountRows = (runtime: ProviderRuntime, id: Provider) =>
    runtime.status().providers?.find((provider) => provider.id === id)?.accounts;

  function waitForAccounts(runtime: ProviderRuntime, expected: ProviderAccountState) {
    return waitForStatus(`The second accounts did not reach ${expected}.`, () =>
      providersToCheck.every((id) => {
        const accounts = accountRows(runtime, id);
        return accounts?.length === 2 && accounts[0]?.state === "connected" && accounts[1]?.state === expected;
      }),
    );
  }

  async function stop(instance: ProviderRuntime) {
    for (const child of await runCauseEffect(instance.dispose())) await runCauseEffect(child.stop());
  }

  async function loadAccounts() {
    const accounts = new ProviderAccountStore(accountsPath, accountsRoot);
    await runCauseEffect(accounts.load());
    return accounts;
  }
  const snapshots = (list: ProviderAccountStore) =>
    Promise.all(list.list().map((entry) => readFile(join(list.home(entry), fixtureName), "utf8")));

  let passed = false;
  let runtime: ProviderRuntime | undefined;
  try {
    await install(false);
    const initial = await loadAccounts();
    for (const id of providersToCheck) {
      await saveAccount(defaultHome(id), `${id}-default@example.invalid`);
      const secondary = await runCauseEffect(initial.create(id));
      assert.ok(secondary);
      await runCauseEffect(initial.rename(id, secondary.id, `${id} secondary`));
      await saveAccount(initial.home(secondary), `${id}-secondary@example.invalid`);
    }
    const savedList = await readFile(accountsPath);
    async function verifySavedAccounts(scenario: string) {
      const current = await readFile(accountsPath);
      assert.ok(current.equals(savedList), `The saved account list changed during ${scenario}.`);
    }
    const baseline = await snapshots(initial);
    const scenarios = [
      { name: "cold start" },
      { name: "reload" },
      { name: "CLI version change", update: true },
      { name: "on-demand start", lazy: true },
    ];
    for (const { name, update, lazy } of scenarios) {
      if (update) await install(true);
      const accounts = await loadAccounts();
      runtime = createRuntime(accounts);
      if (!lazy) await runCauseEffect(runtime.start());
      else for (const id of providersToCheck) await runCauseEffect(runtime.ensureProvider(id));
      await waitForAccounts(runtime, "connected");
      const status = runtime.status().providers;
      for (const id of providersToCheck) {
        const provider = status?.find((entry) => entry.id === id);
        assert.ok(provider?.accounts);
        const [primary, extra] = provider.accounts;
        assert.equal(primary?.email, `${id}-default@example.invalid`);
        assert.equal(extra?.email, `${id}-secondary@example.invalid`);
        assert.equal(extra?.id, initial.list(id)[0]?.id);
        assert.equal(extra?.label, `${id} secondary`);
        if (update) assert.equal(provider.version, id === "claude" ? "2.1.305" : "0.164.0");
      }
      await verifySavedAccounts(name);
      assert.deepEqual(await snapshots(accounts), baseline);
      await stop(runtime);
      runtime = undefined;
      results.push({ passed: true, name });
    }

    const lostLogin = await loadAccounts();
    runtime = createRuntime(lostLogin);
    await runCauseEffect(runtime.start());
    await waitForAccounts(runtime, "connected");
    await runCauseEffect(agents.initialize());
    const agent = await runCauseEffect(
      agents.createAgent({ name: "Writer", description: "", avatarSeed: "account-a", avatarHue: null }),
    );
    for (const account of lostLogin.list()) await saveAccount(lostLogin.home(account), null);
    for (const provider of providersToCheck) {
      const accountId = lostLogin.list(provider)[0]?.id;
      assert.ok(accountId);
      await assert.rejects(
        runCauseEffect(runtime.ensureAgentClient({ ...agent, provider, providerAccountId: accountId })),
        /account is signed out\. Sign in again\./,
      );
    }
    await waitForAccounts(runtime, "signed-out");
    for (const account of lostLogin.list()) await saveAccount(lostLogin.home(account), "restored@example.invalid");
    results.push({ name: "an agent start that finds no login marks the account signed out", passed: true });
    await stop(runtime);
    runtime = undefined;

    const turnLostLogin = new ProviderAccountStore(accountsPath, accountsRoot);
    await runCauseEffect(turnLostLogin.load());
    runtime = createRuntime(turnLostLogin);
    await runCauseEffect(runtime.start());
    await waitForAccounts(runtime, "connected");
    for (const provider of providersToCheck) {
      const accountId = turnLostLogin.list(provider)[0]?.id;
      assert.ok(accountId);
      const client = await runCauseEffect(
        runtime.ensureAgentClient({ ...agent, provider, providerAccountId: accountId }),
      );
      assert.ok(client instanceof EventEmitter);
      const turnFailed = (message: string) =>
        client.emit("notification", { method: "error", params: { threadId: "thread", turnId: "turn", message } });
      turnFailed("API Error: 403 Forbidden");
      const row = () =>
        runtime
          ?.status()
          .providers?.find((status) => status.id === provider)
          ?.accounts?.find((a) => a.id === accountId);
      assert.equal(row()?.state, "connected");
      turnFailed(sourceText("error.provider.signInExpired", { provider: agentProviderName(provider) }));
      assert.equal(row()?.state, "signed-out");
    }
    results.push({ name: "a turn that finds no login marks the account signed out", passed: true });
    await stop(runtime);
    runtime = undefined;

    const refusedUsage = new ProviderAccountStore(accountsPath, accountsRoot);
    await runCauseEffect(refusedUsage.load());
    const codexSecondary = refusedUsage.list("codex")[0];
    assert.ok(codexSecondary);
    await writeFile(join(refusedUsage.home(codexSecondary), "usage-refused"), "");
    claudeUsageRefused = true;
    runtime = createRuntime(refusedUsage);
    await runCauseEffect(runtime.start());
    await waitForAccounts(runtime, "connected");
    assert.ok(claudeUsageReads > 0, "the Claude account check read the usage");
    await readFile(join(refusedUsage.home(codexSecondary), "usage-read"));
    claudeUsageRefused = false;
    await rm(join(refusedUsage.home(codexSecondary), "usage-refused"));
    results.push({ name: "a background check whose usage read fails keeps the account connected", passed: true });
    await stop(runtime);
    runtime = undefined;

    for (const [expected, name] of [
      ["signed-out", "signed-out secondary accounts finish checking and stay saved"],
      ["error", "failed secondary checks show errors and keep the primary accounts connected"],
    ] as const) {
      const accounts = await loadAccounts();
      for (const record of accounts.list()) {
        const dir = accounts.home(record);
        if (expected === "error") await writeFile(join(dir, fixtureName), "invalid fixture");
        else await saveAccount(dir, null);
      }
      runtime = createRuntime(accounts);
      await runCauseEffect(runtime.start());
      await waitForAccounts(runtime, expected);
      await verifySavedAccounts(name);
      results.push({ passed: true, name });
      if (expected === "error") {
        const recovering = runtime;
        for (const record of accounts.list()) {
          await saveAccount(accounts.home(record), "recovered@example.invalid");
          const { provider, id: providerAccountId } = record;
          await runCauseEffect(recovering.ensureAgentClient({ ...agent, provider, providerAccountId }));
          if (provider === "codex")
            await waitForStatus("The recovered account did not list its own model.", () =>
              Boolean(accountRows(recovering, provider)?.[1]?.models?.some((model) => model.id === "gpt-6.2-astra")),
            );
        }
        await waitForAccounts(recovering, "connected");
        for (const id of providersToCheck)
          assert.equal(accountRows(recovering, id)?.[1]?.email, "recovered@example.invalid");
        results.push({
          passed: true,
          name: "an agent that starts on a failed account makes the account available again",
        });
      }
      await stop(runtime);
      runtime = undefined;
    }
    passed = true;
  } finally {
    try {
      if (runtime) await stop(runtime);
    } finally {
      for (const [key, value] of savedEnvironment) {
        if (value !== undefined) process.env[key] = value;
        else delete process.env[key];
      }
      database.close();
      const summary = { results, checkedAt: new Date().toISOString(), passed };
      await writeProviderReport(out, summary, "account-reload-report.json");
      await rm(root, { force: true, recursive: true });
    }
  }
}

if (import.meta.main) await checkProviderAccountReload();
