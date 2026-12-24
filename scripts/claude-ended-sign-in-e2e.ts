import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { chmod, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  AGENT_PROVIDERS,
  type AgentBackupModels,
  DEFAULT_PROVIDER_ACCOUNT_ID,
  defaultProviderModel,
  TURN_FAILURE_NOTICE_ITEM_TYPE,
} from "@openbot/contracts/ipc";
import { TEAM_PROTOCOL_VERSION_HEADER } from "@openbot/contracts/team-protocol";
import { CLAUDE_API_KEY_ACCOUNT_ID } from "@openbot/contracts/team-protocol/claude-api-key-v1";
import { teamCapabilityHeaders } from "@openbot/contracts/team-protocol/current";
import { PROVIDERS_ADMIN_CAPABILITY, PROVIDERS_ADMIN_ROUTES } from "@openbot/contracts/team-protocol/providers-v1";
import { TEAM_PROTOCOL_V10 } from "@openbot/contracts/team-protocol/v10";
import { sourceText } from "@openbot/i18n/source";
import { userErrorMessage } from "@openbot/user-errors";
import { plugin } from "bun";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import { completeLines } from "./complete-lines";

const OUT = resolve(import.meta.dirname, "../.openbot-build/claude-ended-sign-in-e2e");
const KEY = "sk-ant-e2e-ended-sign-in-6b20";
const MODEL = defaultProviderModel("claude");
const EXPIRED = sourceText("error.provider.signInExpired", { provider: "Claude" });
const root = await mkdtemp(join(tmpdir(), "openbot-claude-ended-sign-in-"));
const home = join(root, "home");
const claudeHome = join(root, "own-sign-in");
const startLog = join(root, "claude-starts.jsonl");
const executable = join(root, "claude");
const refusalFile = join(root, "refusal");
const loginErrorsFile = join(root, "login-errors");
const servedFile = join(root, "served.json");
const sessionLog = join(root, "claude-sessions.log");
const heldTurnEnd = join(root, "held-turn-end");
for (const name of Object.keys(process.env)) if (/^(ANTHROPIC|CLAUDE)/.test(name)) delete process.env[name];
process.env.HOME = home;
process.env.CLAUDE_CONFIG_DIR = claudeHome;
process.env.OPENBOT_CLAUDE_PATH = executable;
mkdirSync(home, { recursive: true });
mkdirSync(claudeHome, { recursive: true });

plugin({
  name: "claude-ended-sign-in-electron-boundary",
  setup(build) {
    class Inert {}
    build.module("electron", () => ({
      loader: "object",
      exports: {
        app: { getPath: () => tmpdir(), getVersion: () => "0.0.0-e2e", isPackaged: false, on: () => undefined },
        BrowserWindow: Object.assign(class extends Inert {}, { getAllWindows: () => [] }),
        MessageChannelMain: class extends Inert {},
        Notification: Object.assign(class extends Inert {}, { isSupported: () => false }),
        clipboard: {},
        dialog: {},
        ipcMain: { handle: () => undefined, removeHandler: () => undefined, on: () => undefined },
        nativeImage: {},
        net: {},
        powerMonitor: { on: () => undefined },
        safeStorage: { isEncryptionAvailable: () => false },
        screen: {},
        session: {},
        shell: { openExternal: async () => undefined },
        systemPreferences: {},
        webContents: { getAllWebContents: () => [] },
      },
    }));
  },
});

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { ProviderAccountStore } = await import("../src/backend/agent/provider-account-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");
const { NO_PROVIDER_CREDENTIALS } = await import("../src/backend/provider-drivers");
const { routeProviders } = await import("../src/main/team-api/route-providers");

const FAKE_CLAUDE = `#!${process.execPath}
const fs = require("node:fs");
const { join } = require("node:path");
const { randomUUID } = require("node:crypto");
const args = process.argv.slice(2);
const NL = String.fromCharCode(10);
if (args.includes("--version")) { process.stdout.write("2.1.354 (Claude Code)" + NL); process.exit(0); }
const folder = process.env.CLAUDE_CONFIG_DIR;
const key = process.env.ANTHROPIC_API_KEY;
const settingsPath = join(folder, ".claude.json");
const credentialsPath = join(folder, ".credentials.json");
const readJson = (path) => { try { return JSON.parse(fs.readFileSync(path, "utf8")); } catch { return {}; } };
const command = args.join(" ");
if (command === "auth logout") {
  const { oauthAccount, ...settings } = readJson(settingsPath);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(settingsPath, JSON.stringify(settings));
  fs.rmSync(credentialsPath, { force: true });
  process.exit(0);
}
if (command.startsWith("auth login")) {
  if (fs.existsSync(${JSON.stringify(loginErrorsFile)})) {
    process.stdout.write("If the browser didn't open, visit:" + NL + "https://claude.example/authorize?state=e2e-login-state" + NL);
    process.stderr.write(fs.readFileSync(${JSON.stringify(loginErrorsFile)}, "utf8"));
    process.exit(1);
  }
  const credentials = readJson(credentialsPath);
  credentials.claudeAiOauth = { ...credentials.claudeAiOauth, accessToken: "rt-login", refreshToken: "rt-login" };
  fs.writeFileSync(credentialsPath, JSON.stringify(credentials));
  process.exit(0);
}
const plan = Boolean(readJson(credentialsPath).claudeAiOauth?.refreshToken);
if (command === "auth status --json") {
  process.stdout.write(JSON.stringify(key
    ? { loggedIn: true, authMethod: "api_key", apiProvider: "firstParty", apiKeySource: "ANTHROPIC_API_KEY" }
    : [process.env, readJson(join(folder, "settings.json")).env ?? {}].some((env) => env.CLAUDE_CODE_OAUTH_TOKEN || env.ANTHROPIC_AUTH_TOKEN)
      ? { loggedIn: true, authMethod: "oauth_token", apiProvider: "firstParty" }
    : plan
      ? { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", email: "owner@example.invalid", subscriptionType: "max" }
      : { loggedIn: false, authMethod: "none", apiProvider: "firstParty" }));
  process.exit(0);
}
fs.appendFileSync(${JSON.stringify(sessionLog)}, "session" + NL);
const write = (message) => process.stdout.write(JSON.stringify(message) + NL);
const option = (name) => { const index = args.indexOf(name); return index < 0 ? null : args[index + 1]; };
const sessionId = option("--resume") ?? option("--session-id") ?? randomUUID();
const models = [{ value: ${JSON.stringify(MODEL)}, resolvedModel: ${JSON.stringify(MODEL)}, displayName: "Claude", description: "" }];
const served = () => readJson(${JSON.stringify(servedFile)});
let model = option("--model") ?? args.find((arg) => arg.startsWith("--model="))?.slice("--model=".length) ?? null;
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf(NL);
  while (newline >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    newline = buffer.indexOf(NL);
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.type === "control_request") {
      if (message.request?.subtype === "set_model") model = message.request.model ?? model;
      write({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: { models, commands: [], agents: [], ...served().answer } } });
    } else if (message.type === "user") {
      fs.appendFileSync(${JSON.stringify(startLog)}, JSON.stringify({ text: JSON.stringify(message.message), key: key === undefined ? "absent" : key === ${JSON.stringify(KEY)} ? "saved" : "other", model, process: process.pid }) + NL);
      const answer = () => {
      const missing = served().refused === model ? "There's an issue with the selected model (" + model + "). It may not exist or you may not have access to it." : null;
      const local = JSON.stringify(message.message).includes("LOCAL-COMMAND");
      const refusal = local || (key && key === served().acceptedKey) || (served().refusedKey && key !== served().refusedKey) ? null : missing ?? (() => { try { return fs.readFileSync(${JSON.stringify(refusalFile)}, "utf8"); } catch { return null; } })();
      if (refusal !== null) {
        write({ type: "assistant", error: missing ? "model_not_found" : served().refusalError ?? "authentication_failed", parent_tool_use_id: null, session_id: sessionId, uuid: randomUUID(),
          message: { id: randomUUID(), type: "message", role: "assistant", model: "<synthetic>", content: [{ type: "text", text: refusal }],
            stop_reason: "stop_sequence", stop_sequence: "", usage: { input_tokens: 0, output_tokens: 0 } } });
        write({ type: "result", subtype: "success", is_error: true, result: refusal, session_id: sessionId, uuid: randomUUID(),
          duration_ms: 1, duration_api_ms: 1, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 0, output_tokens: 0 }, permission_denials: [] });
        return;
      }
      const text = JSON.stringify(message.message);
      if (text.includes("BACKGROUND-")) write({ type: "system", subtype: "background_tasks_changed", session_id: sessionId, uuid: randomUUID(),
        tasks: text.includes("BACKGROUND-START") ? [{ task_id: "task-1", task_type: "local_bash", description: "Watch" }] : [] });
      if (!local) write({ type: "assistant", parent_tool_use_id: null, session_id: sessionId, uuid: randomUUID(),
        message: { id: randomUUID(), type: "message", role: "assistant", model: ${JSON.stringify(MODEL)}, content: [{ type: "text", text: "Done." }],
          stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
      write({ type: "result", subtype: "success", is_error: false, result: "Done.", session_id: sessionId, uuid: randomUUID(),
        duration_ms: 1, duration_api_ms: 1, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 0, output_tokens: 0 }, permission_denials: [] });
      };
      if (!JSON.stringify(message.message).includes("HELD-")) { answer(); continue; }
      const poll = setInterval(() => { if (fs.existsSync(${JSON.stringify(heldTurnEnd)})) { clearInterval(poll); answer(); } }, 20);
    }
  }
});
process.stdin.on("end", () => process.exit(0));
`;

interface TurnLog {
  readonly text: string;
  readonly key: "absent" | "saved" | "other";
  readonly model: string | null;
  readonly process: number;
}

const report: { checks: { name: string; passed: boolean; detail?: unknown }[]; passed: boolean; error?: string } = {
  checks: [],
  passed: false,
};

function pass(name: string, condition: boolean, detail?: unknown) {
  report.checks.push({ name, passed: condition, detail });
  assert.ok(condition, `${name}: ${JSON.stringify(detail)}`);
}

const unused = () => Effect.die(new Error("Not used by this check."));
const OWNER = {
  id: "owner",
  username: "owner",
  email: null,
  name: null,
  role: "owner" as const,
  createdAt: "2026-01-01T00:00:00.000Z",
  disabled: false,
};
const browser: AgentBrowserHost = {
  listTabs: () => [],
  toolCanUseTab: () => false,
  beginTakeover: unused,
  endTakeover: () => {},
  resolveUploadTarget: unused,
  handleDynamicTool: unused,
  userControlTabFor: () => null,
  awaitUserControlRelease: unused,
  onChanged: () => () => {},
  onControlChanged: () => () => {},
  onDocumentChanged: () => () => {},
  clearControls: () => {},
  endControl: () => {},
  close: () => Effect.void,
  clearAgentSession: () => Effect.void,
  shareTab: () => undefined,
  unshareThread: () => undefined,
  agentTab: () => null,
};

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

function turnsWith(text: string): TurnLog[] {
  let log = "";
  try {
    log = readFileSync(startLog, "utf8");
  } catch {
    return [];
  }
  return completeLines(log)
    .filter(Boolean)
    .map((line): TurnLog => JSON.parse(line))
    .filter((turn) => turn.text.includes(text));
}

function writeSignIn(refreshToken: string, folder = claudeHome) {
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, ".claude.json"),
    JSON.stringify({ oauthAccount: { emailAddress: "owner@example.invalid", organizationUuid: "org-owner" } }),
  );
  writeFileSync(
    join(folder, ".credentials.json"),
    JSON.stringify({
      claudeAiOauth: { accessToken: refreshToken, refreshToken, expiresAt: 0, subscriptionType: "max" },
    }),
  );
}

type KeyRouteService = InstanceType<typeof AgentService>;
type KeyRouteCredentials = NonNullable<NonNullable<Parameters<typeof routeProviders>[1]>["providers"]>["credentials"];

async function callKeyRoute(
  path: string,
  body: { provider: string; key?: string },
  agents: KeyRouteService,
  credentials: KeyRouteCredentials,
) {
  const notUsed = (): never => {
    throw new Error("Not used by this check.");
  };
  const server = createServer((request, response) => {
    const reply = (status: number, value: object | null) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
      return "handled" as const;
    };
    void routeProviders(
      {
        request,
        response,
        method: request.method ?? "GET",
        url: new URL(request.url ?? "/", "http://127.0.0.1"),
        protocol: TEAM_PROTOCOL_V10,
        capabilities: new Set([PROVIDERS_ADMIN_CAPABILITY]),
        member: OWNER,
        token: "",
        sessionId: "",
        sessionExpiresAt: "",
        fromChrome: false,
        sentMessage: () => {},
        agentLevel: notUsed,
        json: reply,
        empty: (status) => reply(status, null),
      },
      {
        providers: {
          service: agents,
          credentials,
          runtimes: {
            getStatus: notUsed,
            download: unused,
            cancel: unused,
            checkForUpdates: unused,
            startKeyProviderCli: () => Effect.succeed(false),
            measureDownload: () => Effect.succeed({ bytes: 0, versions: 0 }),
            removeDownload: () => Effect.die("unused"),
          },
          customProviders: {
            list: notUsed,
            save: unused,
            peerUpdate: unused,
            peerHarnessUpdate: unused,
            peerModelSettingsUpdate: unused,
            remove: unused,
            listUnreadable: notUsed,
            removeUnreadable: unused,
          },
          pasteSignIn: false,
        },
      },
    ).catch((error: unknown) => reply(500, { error: error instanceof Error ? error.message : String(error) }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [TEAM_PROTOCOL_VERSION_HEADER]: String(TEAM_PROTOCOL_V10),
        ...teamCapabilityHeaders(TEAM_PROTOCOL_V10, [PROVIDERS_ADMIN_CAPABILITY]),
      },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.text() };
  } finally {
    server.close();
  }
}

async function openService(name: string, startKey: string | null, startVariables: Record<string, string> = {}) {
  const userData = join(root, name);
  let key = startKey;
  let variables = startVariables;
  const accounts = new ProviderAccountStore(
    join(userData, "openbot-provider-accounts-v1.json"),
    join(userData, "provider-accounts"),
  );
  await runCauseEffect(accounts.load());
  const database = new OpenBotDatabase(userData);
  const store = new AgentStore(userData, home, database);
  const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
  const agents = new AgentService({
    store,
    mailbox,
    browser,
    providerAccounts: accounts,
    credentials: {
      ...NO_PROVIDER_CREDENTIALS,
      apiKey: (provider) => (provider === "claude" ? key : null),
      accountKeys: { get: () => null, set: () => Effect.void },
      providerEnvironment: (provider) => (provider === "claude" ? variables : {}),
    },
    preferredProvider: "claude",
    offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "claude"),
  });
  const claude = () => agents.getStatus().providers?.find((row) => row.id === "claude");
  const account = (id: string) => claude()?.accounts?.find((row) => row.id === id);
  const send = async (agentId: string, text: string) => {
    const receipt = await runCauseEffect(agents.sendMessage({ agentId, text }));
    const deliveryId = receipt.deliveries[0]?.id;
    assert.ok(deliveryId, `No delivery for "${text}".`);
    const delivery = await waitFor(`"${text}" to end`, () => {
      const current = mailbox.getDelivery(deliveryId)?.delivery;
      return current && (current.status === "completed" || current.status === "failed") ? current : null;
    });
    return { status: delivery.status, error: delivery.error ?? null, turns: turnsWith(text) };
  };
  const lastNotice = async (agentId: string) =>
    (await runCauseEffect(agents.readConversation(agentId))).messages.findLast(
      (message) => message.itemType === TURN_FAILURE_NOTICE_ITEM_TYPE,
    )?.text;
  const create = async (agentName: string, firstMessage: string, model: string = MODEL) => {
    const agent = await runCauseEffect(
      agents.createAgent({
        name: agentName,
        description: agentName,
        avatarSeed: agentName.toLowerCase(),
        avatarHue: null,
        initialMessage: firstMessage,
        provider: "claude",
        model,
      }),
    );
    await waitFor(`the first turn of ${agentName}`, () => turnsWith(firstMessage).length > 0);
    await waitFor(`${agentName} to be idle`, () =>
      agents
        .listQueue(agent.id)
        .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status)),
    );
    return agent.id;
  };
  return {
    agents,
    store,
    claude,
    account,
    send,
    lastNotice,
    create,
    addPlanAccount: async () => {
      const added = await runCauseEffect(accounts.create("claude"));
      assert.ok(added, "No room for an added account.");
      writeSignIn("rt-added", accounts.home(added));
      return added.id;
    },
    keyRoute: (path: string, body: { provider: string; key?: string }) =>
      callKeyRoute(path, body, agents, {
        status: () => (key ? "saved" : "missing"),
        set: (_provider, value) =>
          Effect.sync(() => {
            key = value;
          }),
        clear: () =>
          Effect.sync(() => {
            key = null;
          }),
      }),
    startHeldTurn: async (agentId: string, text: string) => {
      await rm(heldTurnEnd, { force: true });
      const ended = agents.listQueue(agentId).deliveries.map((delivery) => delivery.id);
      const receipt = await runCauseEffect(agents.sendMessage({ agentId, text }));
      const deliveryId = receipt.deliveries.find((delivery) => !ended.includes(delivery.id))?.id;
      assert.ok(deliveryId, `No delivery for "${text}".`);
      await waitFor(`"${text}" to run`, () => turnsWith(text).length > 0);
      return async () => {
        writeFileSync(heldTurnEnd, "");
        const delivery = await waitFor(`"${text}" to end`, () => {
          const current = mailbox.getDelivery(deliveryId)?.delivery;
          return current && (current.status === "completed" || current.status === "failed") ? current : null;
        });
        return { status: delivery.status, turns: turnsWith(text) };
      };
    },
    saveKey: (value: string) =>
      runCauseEffect(
        agents.changeProviderCredential("claude", () =>
          Effect.sync(() => {
            key = value;
          }),
        ),
      ),
    starts: () => completeLines(readFileSync(sessionLog, "utf8")).filter(Boolean).length,
    saveVariables: (value: Record<string, string>) => {
      variables = value;
      return runCauseEffect(agents.providerSpawnSettingsChanged("claude"));
    },
    close: async () => {
      await runCauseEffect(agents.stop()).catch(() => {});
      database.close();
    },
  };
}

async function endedPlan() {
  writeSignIn("rt-plan");
  const service = await openService("ended-plan", KEY);
  try {
    await runCauseEffect(service.agents.initialize());
    const own = await service.create("Own", "OWN-FIRST");
    const onKey = await service.create("Keyed", "KEYED-FIRST");
    await waitFor(
      "the API key account to connect",
      () => service.account(CLAUDE_API_KEY_ACCOUNT_ID)?.state === "connected",
    );
    await runCauseEffect(
      service.agents.updateAgent({
        agentId: onKey,
        providerAccountId: CLAUDE_API_KEY_ACCOUNT_ID,
        provider: "claude",
        model: MODEL,
      }),
    );
    const planTurn = await service.send(own, "OWN-ON-PLAN");
    pass(
      "With a plan sign-in, the default account runs without the saved key",
      planTurn.status === "completed" &&
        planTurn.turns.length > 0 &&
        planTurn.turns.every((turn) => turn.key === "absent"),
      planTurn,
    );

    writeSignIn("");
    await runCauseEffect(service.agents.restartProvider("claude"));
    await waitFor(
      "the default account to be signed out and the API key account to stay connected",
      () =>
        service.claude()?.state === "available" &&
        service.account(DEFAULT_PROVIDER_ACCOUNT_ID)?.state === "signed-out" &&
        service.account(CLAUDE_API_KEY_ACCOUNT_ID)?.state === "connected",
    );
    pass(
      "After the plan sign-in ended, the default account is signed out and does not use the key",
      service.account(DEFAULT_PROVIDER_ACCOUNT_ID)?.usesApiKey === undefined,
      service.claude()?.accounts?.map(({ id, state, usesApiKey }) => ({ id, state, usesApiKey })),
    );
    const stopped = await service.send(own, "OWN-AFTER-END");
    pass(
      "The agent on the default account stops and names the expired sign-in",
      stopped.status === "failed" && stopped.turns.length === 0 && stopped.error === EXPIRED,
      stopped,
    );
    const keyed = await service.send(onKey, "KEYED-AFTER-END");
    pass(
      "The agent on the API key account keeps working on the key",
      keyed.status === "completed" && keyed.turns.length > 0 && keyed.turns.every((turn) => turn.key === "saved"),
      keyed,
    );

    await runCauseEffect(service.agents.signOutProvider("claude"));
    await waitFor(
      "the default account to use the key after Disconnect",
      () => service.account(DEFAULT_PROVIDER_ACCOUNT_ID)?.usesApiKey === true,
    );
    const back = await service.send(own, "OWN-AFTER-DISCONNECT");
    pass(
      "After Disconnect, the agent on the default account uses the key",
      back.status === "completed" && back.turns.length > 0 && back.turns.every((turn) => turn.key === "saved"),
      back,
    );
  } finally {
    await service.close();
  }
}

async function scriptMessagesWaitForSignIn() {
  writeSignIn("rt-script");
  let service = await openService("script-messages", null);
  try {
    await runCauseEffect(service.agents.initialize());
    const agentId = await service.create("Bridge", "BRIDGE-FIRST");
    const post = (text: string) =>
      runCauseEffect(service.agents.sendQueuedMessage({ agentId, text, clientMessageId: `automation:${text}` }));
    const statuses = (text: string) =>
      service.agents
        .listQueue(agentId)
        .deliveries.filter((delivery) => delivery.text === text)
        .map((delivery) => delivery.status);

    await service.close();
    writeSignIn("");
    service = await openService("script-messages", null);
    const notices: string[] = [];
    service.agents.signInWaits.on("signInWait", (wait) => notices.push(wait.provider));
    await runCauseEffect(service.agents.initialize());
    const first = await post("SCRIPT-ONE");
    const again = await post("SCRIPT-ONE");
    await post("SCRIPT-TWO");
    const chat = await runCauseEffect(service.agents.sendMessage({ agentId, text: "CHAT-SIGNED-OUT" })).then(
      () => "accepted",
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    const { hold } = service.agents.listQueue(agentId);
    pass(
      "Script messages wait for the only provider's sign-in with one notice, and a chat message gets the reason",
      first.messageId === again.messageId &&
        hold?.reason === "sign-in" &&
        notices.join() === "claude" &&
        chat === service.claude()?.message &&
        statuses("CHAT-SIGNED-OUT").length === 0,
      { hold, notices, chat },
    );

    await service.close();
    service = await openService("script-messages", null);
    await runCauseEffect(service.agents.initialize());
    const kept = [statuses("SCRIPT-ONE"), statuses("SCRIPT-TWO")];
    writeSignIn("rt-script-back");
    await runCauseEffect(service.agents.refreshProvider("claude"));
    await waitFor("the script messages to end", () =>
      ["SCRIPT-ONE", "SCRIPT-TWO"].every((text) => statuses(text).join() === "completed"),
    );
    const turns = [turnsWith("SCRIPT-ONE").length, turnsWith("SCRIPT-TWO").length];
    pass(
      "After a restart and a sign-in, each script message runs once",
      kept.flat().join() === "queued,queued" && turns.join() === "1,1",
      { kept, turns },
    );
  } finally {
    await service.close();
  }
}

async function firstKeyAfterEndedPlan() {
  writeSignIn("");
  const service = await openService("first-key", null);
  try {
    await runCauseEffect(service.agents.initialize());
    pass("With an ended plan and no key, Claude asks for a sign-in", service.claude()?.state === "sign-in-required", {
      state: service.claude()?.state,
    });
    await service.saveKey(KEY);
    await waitFor("Claude to be available on the first saved key", () => service.claude()?.state === "available");
    await service.create("Fresh", "FRESH-FIRST");
    const turns = turnsWith("FRESH-FIRST");
    pass(
      "The first key that a user saves after an ended plan works for a new agent",
      turns.length > 0 && turns.every((turn) => turn.key === "saved"),
      turns,
    );
  } finally {
    await service.close();
  }
}

async function firstKeyAfterTerminalSignIn() {
  writeSignIn("");
  const service = await openService("terminal-sign-in", null);
  try {
    await runCauseEffect(service.agents.initialize());
    writeSignIn("rt-terminal");
    pass(
      "OpenBot still shows the old signed-out state after a sign-in in a terminal",
      service.claude()?.state === "sign-in-required",
      { state: service.claude()?.state },
    );
    await service.saveKey(KEY);
    await waitFor("Claude to be available after the key save", () => service.claude()?.state === "available");
    pass(
      "A first key keeps a plan sign-in that was made in a terminal",
      readFileSync(join(claudeHome, ".credentials.json"), "utf8").includes("rt-terminal") &&
        service.account(DEFAULT_PROVIDER_ACCOUNT_ID)?.state === "connected" &&
        service.account(DEFAULT_PROVIDER_ACCOUNT_ID)?.usesApiKey === undefined,
      service.claude()?.accounts?.map(({ id, state, usesApiKey }) => ({ id, state, usesApiKey })),
    );
    await service.create("Terminal", "TERMINAL-FIRST");
    const turns = turnsWith("TERMINAL-FIRST");
    pass(
      "The default account then runs on the plan, not on the key",
      turns.length > 0 && turns.every((turn) => turn.key === "absent"),
      turns,
    );
  } finally {
    await service.close();
  }
}

const TOKEN_REFUSED = "Failed to authenticate. API Error: 401 OAuth access token is invalid.";
const KEY_REFUSED = "Invalid API key · Fix external API key";

type Service = Awaited<ReturnType<typeof openService>>;

const ownRow = (service: Service) => {
  const row = service.account(DEFAULT_PROVIDER_ACCOUNT_ID);
  return { state: row?.state, message: row?.message };
};

const showsRefusal = (service: Service, reason: string) => {
  const row = ownRow(service);
  return service.claude()?.state === "available" && row.state === "error" && row.message === reason;
};

async function restart(service: Service) {
  const starts = service.starts();
  await runCauseEffect(service.agents.restartProvider("claude"));
  await waitFor("Claude to start again", () => service.starts() > starts && service.claude()?.state === "available");
}

async function refusedPlan() {
  writeSignIn("rt-refused");
  const service = await openService("refused-plan", null);
  try {
    await runCauseEffect(service.agents.initialize());
    const agent = await service.create("Refused", "REFUSED-FIRST");
    pass("Before a refusal, the default account is connected", ownRow(service).state === "connected", ownRow(service));

    writeFileSync(refusalFile, TOKEN_REFUSED);
    const refused = await service.send(agent, "REFUSED-PLAN");
    pass(
      "A refused plan sign-in marks the default account and gives the reason",
      refused.status === "failed" && showsRefusal(service, EXPIRED),
      { refused, row: ownRow(service) },
    );
    await restart(service);
    pass(
      "A restart with the same sign-in keeps the mark, also when Claude Code says that it is signed in",
      showsRefusal(service, EXPIRED),
      ownRow(service),
    );
    const again = await service.send(agent, "REFUSED-AGAIN");
    pass("The agent still tries the next message", again.turns.length > 0 && again.error === EXPIRED, again);

    const local = await service.send(agent, "LOCAL-COMMAND");
    pass(
      "A command that Claude Code answers itself keeps the mark",
      local.status === "completed" && showsRefusal(service, EXPIRED),
      { local, row: ownRow(service) },
    );
    await rm(refusalFile);
    const works = await service.send(agent, "REFUSED-WORKS");
    pass(
      "A turn that works makes the default account connected again",
      works.status === "completed" && ownRow(service).state === "connected",
      { works, row: ownRow(service) },
    );

    writeFileSync(refusalFile, TOKEN_REFUSED);
    await service.send(agent, "REFUSED-LOGIN");
    assert.ok(showsRefusal(service, EXPIRED));
    await runCauseEffect(service.agents.connectProvider("claude", async () => {}));
    await waitFor("the new sign-in to end the mark", () => ownRow(service).state === "connected");
    pass(
      "Sign in again ends the mark, also for the same account",
      readFileSync(join(claudeHome, ".credentials.json"), "utf8").includes("rt-login"),
      ownRow(service),
    );

    await service.send(agent, "REFUSED-LOGOUT");
    assert.ok(showsRefusal(service, EXPIRED));
    writeSignIn("");
    await runCauseEffect(service.agents.restartProvider("claude"));
    await waitFor("Claude to ask for a sign-in", () => service.claude()?.state === "sign-in-required");
    const failedLogin = async (errors: string) => {
      writeFileSync(loginErrorsFile, errors);
      await runCauseEffect(service.agents.connectProvider("claude", async () => {}));
      await waitFor("the failed sign-in to end", () => service.claude()?.connectionState !== "connecting");
      return service.claude();
    };
    const refusedLogin = await failedLogin(
      "Couldn't log in: Request failed with status code 400, state=e2e-login-state" + "\n",
    );
    const silentLogin = await failedLogin("");
    await rm(loginErrorsFile);
    pass(
      "A failed sign-in shows the reason of Claude Code with no link or state",
      refusedLogin?.state === "sign-in-required" &&
        refusedLogin.message ===
          sourceText("error.provider.acpSignInFailedReason", {
            reason: "Request failed with status code 400, state=[redacted]",
          }) &&
        silentLogin?.message === "OpenBot could not connect Claude. Try again.",
      { refusedLogin, silentLogin },
    );
    writeSignIn("rt-new");
    await runCauseEffect(service.agents.restartProvider("claude")).catch(() => {});
    await waitFor("Claude to be available after a new sign-in", () => service.claude()?.state === "available");
    pass(
      "After a sign-out and a new sign-in, the default account has no old mark",
      ownRow(service).state === "connected",
      ownRow(service),
    );

    await service.send(agent, "REFUSED-KEY");
    assert.ok(showsRefusal(service, EXPIRED));
    const starts = service.starts();
    await service.saveKey(KEY);
    await waitFor(
      "Claude to start with the key",
      () => service.starts() > starts && service.claude()?.state === "available",
    );
    pass("A saved key for another account keeps the mark", showsRefusal(service, EXPIRED), ownRow(service));
  } finally {
    await rm(refusalFile, { force: true });
    await service.close();
  }
}

function claudeFolderPathsInTheChat() {
  for (const path of ["~/.claude", "/home/ana/claude", "/Volumes/Work/claude", "C:\\Users\\ana\\.claude"])
    for (const key of ["error.provider.claudeFolderUnavailable", "error.provider.claudeFolderReadOnly"] as const) {
      const shown = userErrorMessage(sourceText(key, { path }), "no reason");
      pass(`The chat shows the full text of ${key} for ${path}`, shown === sourceText(key, { path }), shown);
    }
  const raw = userErrorMessage("Claude failed at C:\\Users\\ana\\.claude", "no reason");
  pass("The chat still hides other text with a path", raw === "no reason", raw);
}

async function brokenClaudeFolder() {
  writeSignIn("rt-folder");
  const service = await openService("broken-folder", null);
  const away = `${claudeHome}-away`;
  const path = { path: claudeHome };
  try {
    await runCauseEffect(service.agents.initialize());
    const agent = await service.create("Folder", "FOLDER-FIRST");
    for (const [variant, refusal] of [
      ["TOKEN", TOKEN_REFUSED],
      ["NOT-LOGGED-IN", "Not logged in · Please run /login"],
    ] as const) {
      await rename(claudeHome, away);
      await symlink(join(root, "drive-not-connected"), claudeHome);
      writeFileSync(refusalFile, refusal);
      const unavailable = await service.send(agent, `FOLDER-UNAVAILABLE-${variant}`);
      const reason = sourceText("error.provider.claudeFolderUnavailable", path);
      pass(
        `A Claude folder on a drive that is not connected is named in the chat and in the account (${variant})`,
        unavailable.status === "failed" &&
          unavailable.error === reason &&
          (await service.lastNotice(agent)) === reason &&
          showsRefusal(service, reason),
        { unavailable, notice: await service.lastNotice(agent), row: ownRow(service) },
      );
      await rm(claudeHome);
      await rename(away, claudeHome);
    }

    writeFileSync(refusalFile, TOKEN_REFUSED);
    await chmod(claudeHome, 0o555);
    const readOnly = await service.send(agent, "FOLDER-READ-ONLY");
    await chmod(claudeHome, 0o755);
    const readOnlyReason = sourceText("error.provider.claudeFolderReadOnly", path);
    pass(
      "A read-only Claude folder is named in the chat and in the account",
      readOnly.error === readOnlyReason &&
        (await service.lastNotice(agent)) === readOnlyReason &&
        showsRefusal(service, readOnlyReason),
      { readOnly, notice: await service.lastNotice(agent), row: ownRow(service) },
    );

    const refused = await service.send(agent, "FOLDER-WORKS-REFUSED");
    pass(
      "With a folder that works, a refused sign-in gives the sign-in reason again",
      refused.error === EXPIRED && showsRefusal(service, EXPIRED),
      { refused, row: ownRow(service) },
    );
    await rm(refusalFile);
    const works = await service.send(agent, "FOLDER-WORKS");
    pass(
      "A turn that works ends the mark of the folder",
      works.status === "completed" && ownRow(service).state === "connected",
      { works, row: ownRow(service) },
    );
  } finally {
    await rm(refusalFile, { force: true });
    await service.close();
  }
}

async function refusedSavedKey() {
  await rm(claudeHome, { recursive: true, force: true });
  mkdirSync(claudeHome, { recursive: true });
  const service = await openService("refused-saved-key", KEY);
  try {
    await runCauseEffect(service.agents.initialize());
    const agent = await service.create("Saved", "SAVED-KEY-FIRST");
    writeFileSync(refusalFile, KEY_REFUSED);
    await service.send(agent, "SAVED-KEY-REFUSED");
    pass(
      "A refused saved key marks the default account that runs on it",
      showsRefusal(service, sourceText("error.provider.accountKeySignedOut", { provider: "Claude" })),
      ownRow(service),
    );
    await service.saveKey(`${KEY}-new`);
    await waitFor("Claude to be available on the new key", () => service.claude()?.state === "available");
    pass("A new key ends the mark", ownRow(service).state === "connected", ownRow(service));
  } finally {
    await rm(refusalFile, { force: true });
    await service.close();
  }
}

async function refusedCredential(
  name: string,
  variable: string,
  refusal: string,
  reason: "error.provider.claudeEnvTokenRefused" | "error.provider.claudeExternalApiKeyRefused",
) {
  process.env[variable] = "e2e-host-credential";
  const service = await openService(name, null);
  try {
    await runCauseEffect(service.agents.initialize());
    const agent = await service.create(name, `${name}-FIRST`);
    writeFileSync(refusalFile, refusal);
    await service.send(agent, `${name}-REFUSED`);
    pass(`A refused ${variable} of the host is named`, showsRefusal(service, sourceText(reason)), ownRow(service));
    await rm(refusalFile);
    await service.send(agent, `${name}-WORKS`);
    pass(`A turn that works ends the mark of ${variable}`, ownRow(service).state === "connected", ownRow(service));
  } finally {
    delete process.env[variable];
    await rm(refusalFile, { force: true });
    await service.close();
  }
}

async function refusedTokenSetting() {
  writeSignIn("rt-setting");
  const service = await openService("token-setting", null, { CLAUDE_CODE_OAUTH_TOKEN: "e2e-setting-token" });
  try {
    await runCauseEffect(service.agents.initialize());
    const agent = await service.create("Setting", "SETTING-FIRST");
    writeFileSync(refusalFile, TOKEN_REFUSED);
    await service.send(agent, "SETTING-REFUSED");
    const reason = sourceText("error.provider.claudeEnvTokenRefusedSetting");
    pass("A refused token of the Environment section is named", showsRefusal(service, reason), ownRow(service));
    const starts = service.starts();
    await runCauseEffect(service.agents.connectProvider("claude", async () => {}));
    await waitFor(
      "the sign-in to end",
      () => service.starts() > starts && service.claude()?.connectionState !== "connecting",
    );
    pass(
      "A new sign-in does not hide a refused token, because the token still runs",
      readFileSync(join(claudeHome, ".credentials.json"), "utf8").includes("rt-login") && showsRefusal(service, reason),
      ownRow(service),
    );
    await service.saveVariables({ CLAUDE_CODE_OAUTH_TOKEN: "e2e-setting-token", OTHER: "1" });
    pass("A change of another variable keeps the mark", showsRefusal(service, reason), ownRow(service));
    await service.saveVariables({});
    pass("Removal of the token ends the mark", ownRow(service).state === "connected", ownRow(service));
  } finally {
    await rm(refusalFile, { force: true });
    await service.close();
  }
}

async function refusedSettingsFile() {
  for (const [variable, named] of [
    ["CLAUDE_CODE_OAUTH_TOKEN", true],
    ["ANTHROPIC_AUTH_TOKEN", false],
  ] as const) {
    writeFileSync(join(claudeHome, "settings.json"), JSON.stringify({ env: { [variable]: "e2e-file-token" } }));
    const service = await openService(`settings-file-${variable}`, null);
    try {
      await runCauseEffect(service.agents.initialize());
      const agent = await service.create("File", `${variable}-FILE-FIRST`);
      writeFileSync(refusalFile, TOKEN_REFUSED);
      await service.send(agent, `${variable}-FILE-REFUSED`);
      pass(
        named
          ? "A refused token of the Claude Code settings is named"
          : "A refused ANTHROPIC_AUTH_TOKEN is not named as another token",
        named
          ? showsRefusal(service, sourceText("error.provider.claudeEnvTokenRefused"))
          : ownRow(service).state === "connected",
        ownRow(service),
      );
    } finally {
      await rm(join(claudeHome, "settings.json"), { force: true });
      await rm(refusalFile, { force: true });
      await service.close();
    }
  }
}

async function otherRefusals() {
  writeSignIn("rt-other");
  const service = await openService("other-refusals", null);
  try {
    await runCauseEffect(service.agents.initialize());
    const agent = await service.create("Other", "OTHER-FIRST");
    writeFileSync(refusalFile, "Failed to authenticate. API Error: 403 Request not allowed");
    const denied = await service.send(agent, "OTHER-DENIED");
    pass(
      "A 403 access refusal does not mark the default account",
      denied.status === "failed" && ownRow(service).state === "connected",
      { denied, row: ownRow(service) },
    );
  } finally {
    await rm(refusalFile, { force: true });
    await service.close();
  }
  process.env.ANTHROPIC_BASE_URL = "http://127.0.0.1:9";
  const custom = await openService("custom-address", null);
  try {
    await runCauseEffect(custom.agents.initialize());
    const agent = await custom.create("Custom", "CUSTOM-FIRST");
    writeFileSync(refusalFile, TOKEN_REFUSED);
    const refused = await custom.send(agent, "CUSTOM-REFUSED");
    pass(
      "A refusal of a custom API address does not mark the default account",
      refused.status === "failed" && ownRow(custom).state === "connected",
      { refused, row: ownRow(custom) },
    );
  } finally {
    delete process.env.ANTHROPIC_BASE_URL;
    await rm(refusalFile, { force: true });
    await custom.close();
  }
}

const SONNET = "claude-sonnet-5-6";
const OLDER_SONNET = "claude-sonnet-5-5";
const OPUS = "claude-opus-5-6";
const OLDER_OPUS = "claude-opus-5-5";
const HAIKU = "claude-haiku-5-5";

interface ServedAccount {
  readonly apiProvider: string;
  readonly subscriptionType?: string;
}

const FIRST_PARTY_ACCOUNT: ServedAccount = { apiProvider: "firstParty" };
const PRO_ACCOUNT: ServedAccount = { ...FIRST_PARTY_ACCOUNT, subscriptionType: "Claude Pro" };

function serve(account: ServedAccount, ids: readonly string[], refused?: string) {
  const models = ids.map((id) => ({
    value: id,
    resolvedModel: id,
    displayName: id,
    description: "",
    supportsEffort: true,
    supportedEffortLevels: ["low", "medium", "high"],
  }));
  writeFileSync(servedFile, JSON.stringify({ answer: { models, account }, refused }));
}

const claudeModels = (service: Service) =>
  service.agents
    .listModels()
    .filter((model) => model.provider === "claude")
    .map((model) => model.id)
    .sort();

async function listsModels(label: string, service: Service, expected: readonly string[]) {
  const wanted = expected.toSorted().join();
  await waitFor(label, () => claudeModels(service).join() === wanted).catch(() => {});
  pass(label, claudeModels(service).join() === wanted, claudeModels(service));
}

async function opusOnProPlan() {
  writeSignIn("rt-pro");
  serve(PRO_ACCOUNT, [SONNET, OLDER_SONNET, HAIKU]);
  let service = await openService("pro-plan", null);
  try {
    await runCauseEffect(service.agents.initialize());
    await listsModels("A Pro plan with no Opus in Claude's list still offers Opus", service, [
      SONNET,
      OLDER_SONNET,
      HAIKU,
      OPUS,
      OLDER_OPUS,
    ]);
    const agentId = await service.create("Opus", "PRO-OPUS-FIRST", OPUS);
    const other = await service.create("Older", "PRO-OLDER-FIRST", OLDER_OPUS);
    const turns = [turnsWith("PRO-OPUS-FIRST"), turnsWith("PRO-OLDER-FIRST")].map((own) =>
      own.map((turn) => turn.model),
    );
    pass("An agent on an offered Opus runs on it", turns.flat().join() === [OPUS, OLDER_OPUS].join(), turns);

    await service.close();
    service = await openService("pro-plan", null);
    await runCauseEffect(service.agents.initialize());
    await runCauseEffect(service.agents.restartProvider("claude"));
    const afterRestart = await service.send(agentId, "PRO-OPUS-RESTART");
    const saved = () => [agentId, other].map((id) => service.store.get(id)?.model);
    pass(
      "The agents stay on Opus after a restart",
      afterRestart.turns.map((turn) => turn.model).join() === OPUS && saved().join() === [OPUS, OLDER_OPUS].join(),
      { turns: afterRestart.turns, saved: saved() },
    );

    serve(PRO_ACCOUNT, [SONNET, OLDER_SONNET, HAIKU], OPUS);
    const refusals = [
      await service.send(agentId, "PRO-OPUS-REFUSED-ONE"),
      await service.send(agentId, "PRO-OPUS-REFUSED-TWO"),
      await service.send(agentId, "PRO-OPUS-REFUSED-THREE"),
    ];
    pass(
      "When Claude refuses Opus, the message shows the reason and the agent does not go to another model",
      refusals.every(({ status }) => status === "failed") &&
        refusals.some(({ error }) => error?.includes("may not have access")) &&
        saved().join() === [OPUS, OLDER_OPUS].join(),
      { refusals, saved: saved() },
    );
    serve(PRO_ACCOUNT, [SONNET, OLDER_SONNET, HAIKU]);
  } finally {
    await service.close();
    await rm(servedFile, { force: true });
  }
}

async function plansWithTheirOwnList() {
  writeSignIn("rt-own-list");
  const settingsFile = join(claudeHome, "settings.json");
  const cases: { name: string; account: ServedAccount; ids: string[]; settings?: object; address?: string }[] = [
    { name: "a Max plan", account: { ...FIRST_PARTY_ACCOUNT, subscriptionType: "Claude Max" }, ids: [SONNET, HAIKU] },
    { name: "an account with no plan", account: FIRST_PARTY_ACCOUNT, ids: [SONNET, HAIKU] },
    { name: "Bedrock", account: { ...PRO_ACCOUNT, apiProvider: "bedrock" }, ids: [SONNET, HAIKU] },
    { name: "a Pro plan whose list has an Opus model", account: PRO_ACCOUNT, ids: [SONNET, OLDER_OPUS] },
    { name: "a Pro plan with no known Sonnet model", account: PRO_ACCOUNT, ids: [HAIKU] },
    { name: "another API address", account: PRO_ACCOUNT, ids: [SONNET, HAIKU], address: "http://127.0.0.1:9" },
    {
      name: "another API address in the Claude settings",
      account: PRO_ACCOUNT,
      ids: [SONNET, HAIKU],
      settings: { env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:9" } },
    },
    {
      name: "a model limit in the Claude settings",
      account: PRO_ACCOUNT,
      ids: [SONNET, HAIKU],
      settings: { availableModels: ["sonnet", "haiku"] },
    },
  ];
  for (const [index, { name, account, ids, settings, address }] of cases.entries()) {
    serve(account, ids);
    if (settings) writeFileSync(settingsFile, JSON.stringify(settings));
    if (address) process.env.ANTHROPIC_BASE_URL = address;
    const service = await openService(`own-list-${index}`, null);
    try {
      await runCauseEffect(service.agents.initialize());
      await listsModels(`OpenBot adds no model for ${name}`, service, ids);
    } finally {
      delete process.env.ANTHROPIC_BASE_URL;
      await service.close();
      await rm(settingsFile, { force: true });
      await rm(servedFile, { force: true });
    }
  }
}

const { apiKeySet, apiKeyClear } = PROVIDERS_ADMIN_ROUTES;
const NEW_KEY = `${KEY}-new`;
const LOST_WORK_NOTE = "This background work stopped";
const keysOf = (turns: readonly TurnLog[]) => turns.map((turn) => turn.key).join();
const processOf = (text: string) => turnsWith(text).at(-1)?.process;

async function useApiKeyAccount(service: Service, agentId: string) {
  await waitFor(
    "the API key account to connect",
    () => service.account(CLAUDE_API_KEY_ACCOUNT_ID)?.state === "connected",
  );
  await runCauseEffect(
    service.agents.updateAgent({
      agentId,
      providerAccountId: CLAUDE_API_KEY_ACCOUNT_ID,
      provider: "claude",
      model: MODEL,
    }),
  );
}

async function keyInUseChangesDuringTurns() {
  await rm(claudeHome, { recursive: true, force: true });
  mkdirSync(claudeHome, { recursive: true });
  const service = await openService("key-during-turns", KEY);
  try {
    await runCauseEffect(service.agents.initialize());
    const busy = await service.create("Busy", "BUSY-FIRST");
    const idle = await service.create("Idle", "IDLE-FIRST");
    const watcher = await service.create("Watcher", "BACKGROUND-START");
    let endHeld = await service.startHeldTurn(busy, "HELD-REPLACE");
    const saved = await service.keyRoute(apiKeySet, { provider: "claude", key: NEW_KEY });
    pass("The host saves a new Claude key while a turn runs", saved.status === 200, saved);
    const next = await service.send(idle, "IDLE-NEXT");
    pass(
      "Another agent uses the new key at its next turn, while the first turn still runs",
      next.status === "completed" && keysOf(next.turns) === "other" && service.claude()?.restartPending !== true,
      next,
    );
    const background = await service.send(watcher, "BACKGROUND-END");
    pass(
      "A conversation with background work keeps its process until that work ends",
      keysOf(background.turns) === "saved" && processOf("BACKGROUND-END") === processOf("BACKGROUND-START"),
      background,
    );
    const afterBackground = await service.send(watcher, "WATCHER-NEXT");
    pass("The conversation then uses the new key", keysOf(afterBackground.turns) === "other", afterBackground);
    const held = await endHeld();
    pass(
      "The running turn finishes on the old key",
      held.status === "completed" && keysOf(held.turns) === "saved",
      held,
    );
    const busyNext = await service.send(busy, "BUSY-NEXT");
    pass(
      "The first agent uses the new key at its next turn",
      busyNext.status === "completed" && keysOf(busyNext.turns) === "other",
      busyNext,
    );
    const same = await service.send(busy, "BUSY-SAME");
    pass("A conversation on the new key keeps its process", processOf("BUSY-SAME") === processOf("BUSY-NEXT"), same);

    endHeld = await service.startHeldTurn(busy, "HELD-REFUSED");
    await service.keyRoute(apiKeySet, { provider: "claude", key: KEY });
    writeFileSync(refusalFile, KEY_REFUSED);
    const refused = await endHeld();
    await rm(refusalFile, { force: true });
    pass(
      "A refusal of the old key does not mark the new key",
      refused.status === "failed" && ownRow(service).state === "connected",
      { refused, row: ownRow(service) },
    );
    const afterRefusal = await service.send(busy, "BUSY-AFTER-REFUSAL");
    pass(
      "The next turn runs at once on the new key after the old key was refused",
      afterRefusal.status === "completed" && keysOf(afterRefusal.turns) === "saved",
      afterRefusal,
    );
    await runCauseEffect(
      service.agents.sendQueuedMessage({ agentId: idle, text: "IDLE-SCRIPT", clientMessageId: "automation:idle" }),
    );
    await waitFor("an automatic message to run on the new key", () => turnsWith("IDLE-SCRIPT").length > 0);
    pass(
      "An automatic message also runs at once",
      keysOf(turnsWith("IDLE-SCRIPT")) === "saved",
      turnsWith("IDLE-SCRIPT"),
    );
    await service.send(watcher, "BACKGROUND-START-ON-OLD-KEY");
    endHeld = await service.startHeldTurn(busy, "HELD-DEAD-KEY");
    await service.keyRoute(apiKeySet, { provider: "claude", key: NEW_KEY });
    writeFileSync(servedFile, JSON.stringify({ acceptedKey: NEW_KEY }));
    writeFileSync(refusalFile, KEY_REFUSED);
    const onDeadKey = await service.send(watcher, "WATCHER-ON-DEAD-KEY");
    await waitFor("the agent to hear about the work that stopped", () => turnsWith(LOST_WORK_NOTE).length > 0);
    const recovered = await service.send(watcher, "WATCHER-RECOVERED");
    pass(
      "A chat with background work leaves a refused old key after one failed turn, and the agent hears what stopped",
      onDeadKey.status === "failed" &&
        keysOf(onDeadKey.turns) === "saved" &&
        keysOf(turnsWith(LOST_WORK_NOTE)) === "other" &&
        recovered.status === "completed" &&
        keysOf(recovered.turns) === "other" &&
        ownRow(service).state === "connected",
      { onDeadKey, note: turnsWith(LOST_WORK_NOTE), recovered },
    );
    await rm(refusalFile, { force: true });
    await rm(servedFile, { force: true });
    await endHeld();
    await service.keyRoute(apiKeySet, { provider: "claude", key: KEY });
    await waitFor("Claude to be available on the first key", () => service.claude()?.state === "available");

    endHeld = await service.startHeldTurn(idle, "HELD-NEW-REFUSED");
    writeFileSync(refusalFile, KEY_REFUSED);
    await endHeld();
    pass(
      "A refusal of the new key marks the account",
      showsRefusal(service, sourceText("error.provider.accountKeySignedOut", { provider: "Claude" })),
      ownRow(service),
    );
    await rm(refusalFile, { force: true });
    await service.keyRoute(apiKeySet, { provider: "claude", key: NEW_KEY });
    await waitFor("Claude to be available again", () => service.claude()?.state === "available");

    endHeld = await service.startHeldTurn(busy, "HELD-REMOVE");
    const cleared = await service.keyRoute(apiKeyClear, { provider: "claude" });
    pass(
      "The host removes the Claude key while a turn runs, and shows the account as signed out",
      cleared.status === 200 && ownRow(service).state === "signed-out" && service.claude()?.restartPending === true,
      { cleared, row: ownRow(service) },
    );
    await runCauseEffect(service.agents.refreshProviders({ automatic: false }));
    const withoutKey = await runCauseEffect(service.agents.sendMessage({ agentId: idle, text: "IDLE-NO-KEY" })).then(
      () => "sent",
      () => "refused",
    );
    const removed = await endHeld();
    pass(
      "The running turn finishes after the key is removed",
      removed.status === "completed" && keysOf(removed.turns) === "other",
      removed,
    );
    await waitFor("Claude to ask for a sign-in", () => service.claude()?.state === "sign-in-required");
    pass("No turn starts without a key", turnsWith("IDLE-NO-KEY").length === 0, withoutKey);
  } finally {
    await rm(refusalFile, { force: true });
    writeFileSync(heldTurnEnd, "");
    await service.close();
  }
}

async function removedKeyComesBackDuringTurns() {
  const service = await openService("key-back-during-turns", KEY);
  try {
    await runCauseEffect(service.agents.initialize());
    const busy = await service.create("Busy", "BACK-FIRST");
    const endHeld = await service.startHeldTurn(busy, "HELD-BACK");
    const other = await service.create("Other", "BACK-OTHER-FIRST");
    await service.keyRoute(apiKeyClear, { provider: "claude" });
    service.agents.cancelProviderRestart("claude");
    await runCauseEffect(service.agents.refreshProviders({ automatic: false }));
    const saved = await service.keyRoute(apiKeySet, { provider: "claude", key: NEW_KEY });
    pass("A key can be saved again while the old turn runs", saved.status === 200, saved);
    const atOnce = await service.send(other, "BACK-OTHER-NEXT");
    pass(
      "Another agent uses the key that came back, while the old turn runs",
      atOnce.status === "completed" && keysOf(atOnce.turns) === "other",
      atOnce,
    );
    const held = await endHeld();
    pass("The old turn finishes after a remove, a cancelled restart and a save", held.status === "completed", held);
    await waitFor(
      "the default account to use the key again",
      () =>
        service.claude()?.state === "available" && service.account(DEFAULT_PROVIDER_ACCOUNT_ID)?.usesApiKey === true,
    );
    const next = await service.send(busy, "BACK-NEXT");
    pass("The agent then uses the new key", next.status === "completed" && keysOf(next.turns) === "other", next);
  } finally {
    writeFileSync(heldTurnEnd, "");
    await service.close();
  }
}

async function firstKeyDuringTurns() {
  writeSignIn("rt-first-key");
  const service = await openService("first-key-during-turns", null);
  try {
    const addedAccount = await service.addPlanAccount();
    await runCauseEffect(service.agents.initialize());
    const own = await service.create("Own", "FIRST-KEY-OWN");
    const added = await service.create("Added", "FIRST-KEY-ADDED");
    await waitFor("the added account to connect", () => service.account(addedAccount)?.state === "connected");
    await runCauseEffect(
      service.agents.updateAgent({ agentId: added, providerAccountId: addedAccount, provider: "claude", model: MODEL }),
    );
    const endHeld = await service.startHeldTurn(added, "HELD-FIRST-KEY");
    await service.send(own, "OWN-ON-PLAN-PROCESS");
    writeSignIn("");
    await runCauseEffect(service.agents.refreshProviders({ automatic: false }));
    pass("The own account is signed out after its plan ends", ownRow(service).state === "signed-out", ownRow(service));
    const saved = await service.keyRoute(apiKeySet, { provider: "claude", key: KEY });
    const next = await service.send(own, "OWN-ON-FIRST-KEY");
    pass(
      "A chat that ran on the ended plan uses the first saved key at its next turn, while another agent works",
      saved.status === 200 && next.status === "completed" && keysOf(next.turns) === "saved",
      { saved, next },
    );
    const held = await endHeld();
    pass("The agent on the added account finishes its turn", held.status === "completed", held);
  } finally {
    writeFileSync(heldTurnEnd, "");
    await service.close();
  }
}

async function keyAccountChangesDuringTurns() {
  writeSignIn("rt-plan-turns");
  const service = await openService("key-account-during-turns", KEY);
  try {
    await runCauseEffect(service.agents.initialize());
    const plan = await service.create("Plan", "PLAN-FIRST");
    const keyed = await service.create("KeyBusy", "KEY-BUSY-FIRST");
    const other = await service.create("KeyIdle", "KEY-IDLE-FIRST");
    await useApiKeyAccount(service, keyed);
    await useApiKeyAccount(service, other);
    await service.send(other, "KEY-IDLE-OLD");
    await service.send(plan, "PLAN-OLD");
    let endHeld = await service.startHeldTurn(keyed, "HELD-ACCOUNT");
    const saved = await service.keyRoute(apiKeySet, { provider: "claude", key: NEW_KEY });
    const next = await service.send(other, "KEY-IDLE-NEXT");
    const onPlan = await service.send(plan, "PLAN-NEXT");
    pass(
      "An agent on the API key account uses the new key at its next turn, while another one works",
      saved.status === 200 && next.status === "completed" && keysOf(next.turns) === "other",
      { saved, next },
    );
    pass(
      "An agent on the plan keeps its process and its sign-in",
      keysOf(onPlan.turns) === "absent" && processOf("PLAN-NEXT") === processOf("PLAN-OLD"),
      onPlan,
    );
    const held = await endHeld();
    const heldNext = await service.send(keyed, "KEY-BUSY-NEXT");
    pass(
      "The working agent finishes on the old key and then uses the new key",
      held.status === "completed" && keysOf(held.turns) === "saved" && keysOf(heldNext.turns) === "other",
      { held, heldNext },
    );

    await runCauseEffect(
      service.agents.updateAgent({
        agentId: keyed,
        backupModels: { automatic: true, order: [{ provider: "claude", model: MODEL }] },
      }),
    );
    await service.send(keyed, "BACKGROUND-START-WITH-BACKUP");
    const lostNotes = turnsWith(LOST_WORK_NOTE).length;
    await service.startHeldTurn(keyed, "HELD-BACKUP");
    await service.keyRoute(apiKeySet, { provider: "claude", key: KEY });
    writeFileSync(servedFile, JSON.stringify({ acceptedKey: KEY }));
    writeFileSync(refusalFile, KEY_REFUSED);
    writeFileSync(heldTurnEnd, "");
    await waitFor("the message to run again", () => turnsWith("HELD-BACKUP").length > 1);
    const stays = await service.send(other, "KEY-AFTER-BACKUP");
    await rm(refusalFile, { force: true });
    await rm(servedFile, { force: true });
    pass(
      "After a refusal of the old key, an agent with a backup model and background work stays on the API key account",
      keysOf(turnsWith("HELD-BACKUP")) === "other,saved" &&
        keysOf(stays.turns) === "saved" &&
        keysOf(turnsWith(LOST_WORK_NOTE).slice(lostNotes)) === "saved",
      { again: turnsWith("HELD-BACKUP"), notes: turnsWith(LOST_WORK_NOTE).slice(lostNotes), stays },
    );
    await runCauseEffect(service.agents.updateAgent({ agentId: keyed, backupModels: null }));

    const backupModels: AgentBackupModels = { automatic: true, order: [{ provider: "claude", model: MODEL }] };
    for (const agentId of [keyed, other]) await runCauseEffect(service.agents.updateAgent({ agentId, backupModels }));
    const cases = [
      ["PAYMENT", "unknown", "API Error: 402 This key cannot pay for the request."],
      [
        "SPEND-CAP",
        "rate_limit",
        "API Error: 429 You have reached your specified API usage limits. Contact your admin.",
      ],
      ["LOW-CREDIT", "billing_error", "Credit balance is too low"],
      ["TIMED-LIMIT", "rate_limit", "You've hit your session limit · resets 5pm (UTC)"],
      [
        "MODEL",
        "model_not_found",
        `There's an issue with the selected model (${MODEL}). It may not exist or you may not have access to it.`,
      ],
    ] as const;
    for (const [name, refusalError, text] of cases) {
      const oldKey = await service.keyRoute(apiKeySet, { provider: "claude", key: NEW_KEY });
      endHeld = await service.startHeldTurn(keyed, `HELD-${name}`);
      const newKey = await service.keyRoute(apiKeySet, { provider: "claude", key: KEY });
      writeFileSync(servedFile, JSON.stringify({ refusedKey: NEW_KEY, refusalError }));
      writeFileSync(refusalFile, text);
      const ended = await endHeld();
      const after = await service.send(other, `KEY-AFTER-${name}`);
      await rm(refusalFile, { force: true });
      await rm(servedFile, { force: true });
      pass(
        `An old key that fails with ${name} does not move another agent off the new key`,
        oldKey.status === 200 &&
          newKey.status === 200 &&
          turnsWith(`HELD-${name}`)[0]?.key === "other" &&
          after.status === "completed" &&
          keysOf(after.turns) === "saved",
        { ended, held: turnsWith(`HELD-${name}`), after },
      );
    }
    for (const agentId of [keyed, other])
      await runCauseEffect(service.agents.updateAgent({ agentId, backupModels: null }));

    endHeld = await service.startHeldTurn(keyed, "HELD-CANCELLED-REMOVAL");
    await service.keyRoute(apiKeyClear, { provider: "claude" });
    await service.keyRoute(apiKeySet, { provider: "claude", key: KEY });
    await endHeld();
    await waitFor(
      "the API key account to stay",
      () => service.account(CLAUDE_API_KEY_ACCOUNT_ID)?.state === "connected",
    );
    await useApiKeyAccount(service, keyed);
    const kept = await service.send(keyed, "KEY-KEPT");
    pass("A key saved during a removal keeps the API key account", keysOf(kept.turns) === "saved", kept);

    endHeld = await service.startHeldTurn(keyed, "HELD-ACCOUNT-REMOVE");
    const cleared = await service.keyRoute(apiKeyClear, { provider: "claude" });
    const removed = await endHeld();
    await waitFor("the API key account to go", () => service.account(CLAUDE_API_KEY_ACCOUNT_ID) === undefined);
    const moved = await service.send(keyed, "KEY-MOVED");
    pass(
      "After Remove key, the working agent finishes its turn and then uses the plan",
      cleared.status === 200 &&
        removed.status === "completed" &&
        keysOf(removed.turns) === "saved" &&
        keysOf(moved.turns) === "absent",
      { cleared, removed, moved },
    );
  } finally {
    writeFileSync(heldTurnEnd, "");
    await service.close();
  }
}

await writeFile(executable, FAKE_CLAUDE, { mode: 0o755 });
try {
  await endedPlan();
  await scriptMessagesWaitForSignIn();
  await firstKeyAfterEndedPlan();
  await firstKeyAfterTerminalSignIn();
  await refusedPlan();
  claudeFolderPathsInTheChat();
  await brokenClaudeFolder();
  await refusedSavedKey();
  await keyInUseChangesDuringTurns();
  await removedKeyComesBackDuringTurns();
  await firstKeyDuringTurns();
  await keyAccountChangesDuringTurns();
  await refusedCredential(
    "host-token",
    "CLAUDE_CODE_OAUTH_TOKEN",
    TOKEN_REFUSED,
    "error.provider.claudeEnvTokenRefused",
  );
  await refusedCredential("host-key", "ANTHROPIC_API_KEY", KEY_REFUSED, "error.provider.claudeExternalApiKeyRefused");
  await refusedTokenSetting();
  await refusedSettingsFile();
  await otherRefusals();
  await opusOnProPlan();
  await plansWithTheirOwnList();
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  for (const check of report.checks) process.stdout.write(`${check.passed ? "PASS" : "FAIL"} ${check.name}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
  process.stdout.write(`Report: ${join(OUT, "report.json")}\n`);
}
