import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  AGENT_PROVIDERS,
  type AgentSummary,
  DEFAULT_MCP_SERVER_ACCESS,
  defaultProviderModel,
  GITHUB_CONNECTOR_MCP_SERVER_ID,
  GITHUB_CONNECTOR_MCP_SERVER_NAME,
  type McpServerConfig,
} from "@openbot/contracts/ipc";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import { readJsonl, waitForProvider } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.openbot-build/github-agent-access-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-github-agent-access-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const logPath = join(root, "providers.jsonl");
const grantedPath = join(root, "granted");
const GH_CONFIG = join(root, "github", "gh");
const PROVIDERS = ["antigravity", "codex", "claude"] as const satisfies readonly (typeof AGENT_PROVIDERS)[number][];
type Tested = (typeof PROVIDERS)[number];
const MODELS: Record<Tested, string> = {
  antigravity: "gemini-flash",
  codex: "gpt-5.5",
  claude: defaultProviderModel("claude"),
};
const executables: Record<Tested, string> = {
  antigravity: join(root, "antigravity"),
  codex: join(root, "codex"),
  claude: join(root, "claude"),
};

mkdirSync(join(home, ".claude"), { recursive: true });
delete process.env.GH_CONFIG_DIR;
Object.assign(process.env, {
  HOME: home,
  GEMINI_HOME: join(home, ".gemini"),
  CODEX_HOME: join(home, ".codex"),
  CLAUDE_CONFIG_DIR: join(home, ".claude"),
  OPENBOT_ANTIGRAVITY_PATH: executables.antigravity,
  OPENBOT_CODEX_PATH: executables.codex,
  OPENBOT_CLAUDE_PATH: executables.claude,
});

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");
const { NO_PROVIDER_CREDENTIALS } = await import("../src/backend/provider-drivers");
const { MCP_ACCESS_FILE, McpAccessStore } = await import("../src/main/mcp-access-store");

const HEAD = `#!${process.execPath}
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const NL = String.fromCharCode(10);
const log = (entry) => fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ pid: process.pid, ghConfig: process.env.GH_CONFIG_DIR ?? null, ...entry }) + NL);
const lines = (handle) => {
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    for (let index = buffer.indexOf(NL); index >= 0; index = buffer.indexOf(NL)) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line) handle(JSON.parse(line));
    }
  });
  process.stdin.on("end", () => process.exit(0));
};
const write = (message) => fs.writeSync(1, JSON.stringify(message) + NL);
const marker = (text) => text.match(/MARK-[0-9]+-end/g)?.at(-1) ?? null;
`;

const FAKES: Record<Tested, string> = {
  antigravity: `${HEAD}
if (process.argv[2] === "--version") { process.stdout.write("1.5.15" + NL); process.exit(0); }
const send = (message) => write({ jsonrpc: "2.0", ...message });
const models = { availableModels: [{ modelId: "gemini-flash", name: "gemini-flash" }], currentModelId: "gemini-flash" };
const servers = new Map();
const held = new Map();
let sessions = 0;
lines((message) => {
  const params = message.params ?? {};
  if (message.method === "session/cancel") {
    const id = held.get(params.sessionId);
    if (id !== undefined) send({ id, result: { stopReason: "cancelled" } });
    return;
  }
  if (message.id === undefined || !message.method) return;
  if (message.method === "initialize")
    return send({ id: message.id, result: { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true, mcpCapabilities: { http: true, sse: true }, sessionCapabilities: { resume: {} } } } });
  if (["session/new", "session/resume", "session/load"].includes(message.method)) {
    const sessionId = params.sessionId ?? "agy-" + process.pid + "-" + ++sessions;
    servers.set(sessionId, (params.mcpServers ?? []).map((server) => server.name));
    return send({ id: message.id, result: { sessionId, models } });
  }
  if (message.method === "session/prompt") {
    const text = JSON.stringify(params.prompt);
    log({ provider: "antigravity", marker: marker(text), servers: servers.get(params.sessionId) ?? [] });
    if (text.includes("HOLD " + marker(text))) return void held.set(params.sessionId, message.id);
    send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } } } });
    return send({ id: message.id, result: { stopReason: "end_turn" } });
  }
  send({ id: message.id, result: {} });
});
`,
  codex: `${HEAD}
if (process.argv.includes("--version")) { process.stdout.write("codex-cli 0.167.2" + NL); process.exit(0); }
const configs = new Map();
const asked = new Map();
let threads = 0;
let turns = 0;
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
const results = {
  initialize: {},
  "account/read": { account: { type: "chatgpt", email: "codex@example.com" } },
  "account/rateLimits/read": { rateLimits: { limitId: "codex", primary: null, secondary: null }, rateLimitsByLimitId: null },
  "model/list": { data: [{ model: "gpt-5.5", displayName: "GPT-5.5" }] },
  "plugin/list": { marketplaces: [] },
  "config/read": config,
  "config/batchWrite": {},
  "thread/unsubscribe": { status: "Unsubscribed" },
  "thread/turns/list": { data: [], nextCursor: null },
  "thread/items/list": { data: [], nextCursor: null },
};
lines((message) => {
  const params = message.params ?? {};
  if (!message.method) return void asked.get(message.id)?.(message.result);
  if (message.id === undefined) return;
  if (message.method in results) return write({ id: message.id, result: results[message.method] });
  if (message.method === "thread/start" || message.method === "thread/resume") {
    const threadId = params.threadId ?? "thread-" + process.pid + "-" + ++threads;
    configs.set(threadId, params.config ?? {});
    return write({ id: message.id, result: { thread: { id: threadId, turns: [] } } });
  }
  if (message.method === "thread/read") return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
  if (message.method === "turn/start") {
    const { threadId } = params;
    const turnId = "turn-" + ++turns;
    const text = JSON.stringify(params.input);
    const given = configs.get(threadId) ?? {};
    write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
    write({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
    const finish = (suggested) => {
      log({ provider: "codex", marker: marker(text), servers: Object.keys(given.mcp_servers ?? {}), ghConfig: given["shell_environment_policy.set.GH_CONFIG_DIR"] ?? null, suggested });
      write({ method: "item/completed", params: { threadId, turnId, item: { type: "agentMessage", id: "message-" + turnId, text: "Done.", phase: "final_answer" } } });
      write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
    };
    if (!text.includes("SUGGEST")) return finish(null);
    const id = "ask-" + turnId;
    asked.set(id, (result) => finish(JSON.stringify(result)));
    const ask = () => write({ id, method: "item/tool/call", params: { threadId, turnId, callId: id, namespace: "openbot", tool: "suggest_marketplace_app", arguments: { app: "github" } } });
    if (!text.includes("LATE")) return ask();
    const wait = setInterval(() => {
      if (!fs.existsSync(${JSON.stringify(grantedPath)})) return;
      clearInterval(wait);
      ask();
    }, 20);
    return;
  }
  write({ id: message.id, error: { code: -32601, message: "Method not found: " + message.method } });
});
`,
  claude: `${HEAD}
const args = process.argv.slice(2);
if (args.includes("--version")) { process.stdout.write("2.1.329 (Claude Code)" + NL); process.exit(0); }
if (args[0] === "auth") { write({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", email: "claude@example.com", subscriptionType: "max" }); process.exit(0); }
const option = (name) => {
  const index = args.findIndex((arg) => arg === name || arg.startsWith(name + "="));
  if (index < 0) return null;
  return args[index] === name ? (args[index + 1] ?? null) : args[index].slice(name.length + 1);
};
const sessionId = option("--resume") ?? option("--session-id") ?? randomUUID();
const servers = args.flatMap((arg, index) => {
  if (args[index - 1] !== "--mcp-config") return [];
  const text = arg.trim().startsWith("{") ? arg : fs.readFileSync(arg, "utf8");
  return Object.keys(JSON.parse(text).mcpServers ?? {});
});
const frame = (message) => ({ ...message, parent_tool_use_id: null, session_id: sessionId, uuid: randomUUID() });
lines((message) => {
  if (message.type === "control_request")
    return write({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: { commands: [], agents: [], models: [{ value: ${JSON.stringify(MODELS.claude)}, displayName: "Claude", description: "Stand-in" }], account: {} } } });
  if (message.type !== "user") return;
  log({ provider: "claude", marker: marker(JSON.stringify(message.message)), servers });
  const usage = { input_tokens: 1, output_tokens: 1 };
  write(frame({ type: "assistant", user_message_uuid: message.uuid, message: { id: "msg_" + randomUUID(), type: "message", role: "assistant", model: ${JSON.stringify(MODELS.claude)}, content: [{ type: "text", text: "Done." }], stop_reason: "end_turn", usage } }));
  write(frame({ type: "result", subtype: "success", is_error: false, result: "Done.", user_message_uuid: message.uuid, user_message_uuids: [message.uuid], terminal_reason: "completed", duration_ms: 1, duration_api_ms: 1, num_turns: 1, total_cost_usd: 0, usage, permission_denials: [] }));
});
`,
};

interface Entry {
  pid: number;
  provider: Tested;
  marker: string | null;
  servers: string[];
  ghConfig: string | null;
  suggested?: string | null;
}

interface Seen {
  step: string;
  provider: Tested;
  process: number;
  githubTools: boolean;
  githubSignIn: boolean;
}

const report: { passed: boolean; turns: Seen[]; suggestion?: string; stopped?: string; error?: string } = {
  passed: false,
  turns: [],
};

const unused = () => Effect.die(new Error("Not used by this check."));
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

const github = createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    if (request.method !== "POST") return void response.writeHead(405).end();
    const { id, method, params } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (id === undefined) return void response.writeHead(202).end();
    const result =
      method === "initialize"
        ? {
            protocolVersion: params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "github", version: "1" },
          }
        : { tools: [{ name: "list_issues", description: "Issues.", inputSchema: { type: "object", properties: {} } }] };
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
});

for (const provider of PROVIDERS) await writeFile(executables[provider], FAKES[provider], { mode: 0o755 });
await new Promise<void>((listening) => github.listen(0, "127.0.0.1", listening));
const address = github.address();
assert.ok(address && typeof address === "object", "The stand-in GitHub server has no port.");
const githubServer: McpServerConfig = {
  id: GITHUB_CONNECTOR_MCP_SERVER_ID,
  name: GITHUB_CONNECTOR_MCP_SERVER_NAME,
  transport: "http",
  enabled: true,
  command: "",
  args: [],
  env: [],
  envPassthrough: [],
  workingDirectory: "",
  url: `http://127.0.0.1:${address.port}/mcp`,
  headers: [],
};

const database = new OpenBotDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const access = new McpAccessStore(join(userData, MCP_ACCESS_FILE));
assert.equal(await runCauseEffect(access.load()), true);
const agents = new AgentService({
  store,
  mailbox,
  browser,
  preferredProvider: "codex",
  offProviders: AGENT_PROVIDERS.filter((provider) => !PROVIDERS.some((tested) => tested === provider)),
  busyMessageMode: () => "queue",
  mcpAgentAccess: (mcpServerId, agentId) => access.allowsAgent(mcpServerId, agentId),
  githubConnector: { mcpServer: () => githubServer, mcpAuthorization: () => Effect.succeed("stand-in") },
  listedMarketplaceApps: () => ["github"],
  credentials: {
    ...NO_PROVIDER_CREDENTIALS,
    mcpServers: () => agents.enabledMcpServers(),
    providerStateDirectory: join(userData, "provider-state"),
    agentEnvironment: (_inherited, _gitConfig, agentId): Record<string, string> =>
      agentId === undefined || access.allowsAgent(GITHUB_CONNECTOR_MCP_SERVER_ID, agentId)
        ? { GH_CONFIG_DIR: GH_CONFIG }
        : {},
  },
});

let marks = 0;
const idle = (agentId: string) =>
  agents
    .listQueue(agentId)
    .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status));

async function turn(step: string, agent: AgentSummary, provider: Tested, text = "Hello."): Promise<Entry> {
  const mark = `MARK-${++marks}-end`;
  await runCauseEffect(agents.sendMessage({ agentId: agent.id, text: `${text} ${mark}` }));
  const entry = await waitForProvider(
    `${provider} to get "${step}"`,
    async () => (await readJsonl<Entry>(logPath)).find((candidate) => candidate.marker === mark),
    20_000,
  );
  report.turns.push({
    step,
    provider,
    process: entry.pid,
    githubTools: entry.servers.some((name) => name.includes("github")),
    githubSignIn: entry.ghConfig === GH_CONFIG,
  });
  if (!text.includes("HOLD")) await waitForProvider(`"${step}" to end`, () => idle(agent.id), 20_000);
  return entry;
}

function expectGitHub(on: boolean): void {
  const seen = report.turns.at(-1);
  assert.ok(seen);
  assert.equal(seen.githubTools, on, `${seen.provider}, ${seen.step}: GitHub tools`);
  assert.equal(seen.githubSignIn, on, `${seen.provider}, ${seen.step}: gh and git sign-in`);
}

async function allow(agentIds: readonly string[] | null): Promise<void> {
  const before = access.get(GITHUB_CONNECTOR_MCP_SERVER_ID).agents;
  await Effect.runPromise(
    access.set(
      {
        revision: access.revision(),
        mcpServerId: GITHUB_CONNECTOR_MCP_SERVER_ID,
        access: { ...DEFAULT_MCP_SERVER_ACCESS, agents: agentIds === null ? null : [...agentIds] },
      },
      new Set(),
    ),
  );
  await runCauseEffect(agents.refreshAfterGitHubAccessChange(before, "now"));
}

async function create(name: string, provider: Tested): Promise<AgentSummary> {
  const agent = await runCauseEffect(
    agents.createAgent({
      name,
      description: "Checks GitHub access.",
      avatarSeed: name.toLowerCase().replaceAll(" ", "-"),
      avatarHue: null,
      provider,
      model: MODELS[provider],
      initialMessage: "Start.",
    }),
  );
  await waitForProvider(`${name} to be idle`, () => idle(agent.id), 20_000);
  return agent;
}

try {
  await runCauseEffect(agents.initialize());
  const pairs = [];
  for (const provider of PROVIDERS)
    pairs.push({
      provider,
      coder: await create(`Coder ${provider}`, provider),
      reader: await create(`Reader ${provider}`, provider),
    });

  for (const { provider, reader } of pairs) {
    await turn("open to all agents", reader, provider);
    expectGitHub(true);
  }

  await allow(pairs.map(({ coder }) => coder.id));
  for (const { provider, coder, reader } of pairs) {
    await turn("the agent is not on the list", reader, provider);
    expectGitHub(false);
    await turn("the agent is on the list", coder, provider);
    expectGitHub(true);
  }
  const added = await create("Added later", "codex");
  await turn("an agent added after the list", added, "codex");
  expectGitHub(false);

  const codex = pairs.find(({ provider }) => provider === "codex");
  const gemini = pairs.find(({ provider }) => provider === "antigravity");
  assert.ok(codex && gemini);
  const { suggested } = await turn("the agent asks for a GitHub card", codex.reader, "codex", "SUGGEST");
  assert.ok(suggested?.includes("not_for_you"), `The agent must hear that GitHub is not for it: ${suggested}`);

  const asking = turn("GitHub is given during the turn", codex.reader, "codex", "LATE SUGGEST");
  await waitForProvider(
    "the turn to run",
    async () => (await runCauseEffect(agents.readConversation(codex.reader.id))).activeTurnId,
    10_000,
  );
  await allow([...pairs.map(({ coder }) => coder.id), codex.reader.id]);
  await writeFile(grantedPath, "");
  const late = (await asking).suggested;
  assert.ok(late?.includes("connected_next_turn"), `The running turn must hear to wait for the next one: ${late}`);
  await turn("the turn after GitHub is given", codex.reader, "codex");
  expectGitHub(true);
  report.suggestion = "not_for_you, then connected_next_turn";

  await allow(null);
  await turn("open again", gemini.reader, "antigravity");
  expectGitHub(true);
  const running = await turn("access ends during a turn", gemini.reader, "antigravity", "HOLD");
  expectGitHub(true);
  await allow([gemini.coder.id]);
  const { activeTurnId } = await runCauseEffect(agents.readConversation(gemini.reader.id));
  assert.ok(activeTurnId, "The turn must still run after the change.");
  await runCauseEffect(agents.interrupt(gemini.reader.id, activeTurnId));
  await waitForProvider("Stop to end the turn", () => idle(gemini.reader.id), 10_000);
  report.stopped = "The turn that ran during the change stopped.";
  const next = await turn("the turn after the change", gemini.reader, "antigravity");
  expectGitHub(false);
  assert.notEqual(next.pid, running.pid, "An agent without GitHub must not share the process of the others.");

  await Effect.runPromise(
    access.set(
      { revision: access.revision(), mcpServerId: "other-app", access: { ...DEFAULT_MCP_SERVER_ACCESS, agents: [] } },
      new Set(["other-app"]),
    ),
  );
  assert.equal(
    access.allowsAgent(GITHUB_CONNECTOR_MCP_SERVER_ID, gemini.reader.id),
    false,
    "A change of another app must keep the GitHub list.",
  );
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await runCauseEffect(agents.stop()).catch(() => {});
  database.close();
  github.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
process.exit();
