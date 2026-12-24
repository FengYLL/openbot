import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Effect } from "effect";
import type { AgentClient } from "../src/backend/agent-client";

const OUT = resolve(import.meta.dirname, "../.openbot-build/codex-api-key-models-e2e");
const API_KEY = "sk-openbot-e2e-models-key-0123456789";
const API_MODELS = [
  "gpt-5.5",
  "gpt-6.2-mini",
  "o4-mini",
  "gpt-4.1",
  "gpt-4.1-2025-04-14",
  "gpt-3.5-turbo",
  "text-embedding-3-large",
  "gpt-4o-realtime-preview",
  "tts-1",
  "dall-e-3",
  "chatgpt-4o-latest",
  "gpt-5-chat-latest",
];
const WRONG_KEY = "sk-openbot-e2e-wrong-key-9876543210";
const root = await mkdtemp(join(tmpdir(), "openbot-codex-api-key-models-"));
const home = join(root, "home");
const codexHome = join(home, ".codex");
const authPath = join(codexHome, "auth.json");

const requests: { path: string; keyMatches: boolean }[] = [];
const server = createServer((request, response) => {
  requests.push({ path: request.url ?? "", keyMatches: request.headers.authorization === `Bearer ${API_KEY}` });
  if (request.url !== "/v1/models" || request.headers.authorization !== `Bearer ${API_KEY}`) {
    response.writeHead(401, { "content-type": "application/json" }).end("{}");
    return;
  }
  response
    .writeHead(200, { "content-type": "application/json" })
    .end(JSON.stringify({ object: "list", data: API_MODELS.map((id) => ({ id, object: "model" })) }));
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const address = server.address();
if (!address || typeof address === "string") throw new Error("The models server has no port.");
const baseUrl = `http://127.0.0.1:${address.port}/v1`;

process.env.HOME = home;
process.env.CODEX_HOME = codexHome;
process.env.OPENBOT_FAKE_OPENAI_BASE = baseUrl;
const executable = join(root, "codex", "bin", "codex.cjs");
process.env.OPENBOT_CODEX_PATH = executable;
mkdirSync(codexHome, { recursive: true });

const { ConversationRuntime } = await import("../src/backend/agent/conversation-runtime");
const { creationModel } = await import("../src/backend/agent/model-choice");
const { listModelsPayload } = await import("../src/backend/agent/model-tools");
const { decodeRecordResponse } = await import("../src/backend/protocol");
const { ProviderRuntime } = await import("../src/backend/agent/provider-runtime");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");
const { BUILT_IN_PROVIDER_DRIVERS, NO_PROVIDER_CREDENTIALS } = await import("../src/backend/provider-drivers");
const { checkCodexApiKey, codexHomeUsesApiKey } = await import("../src/backend/agent/codex-api-models");

const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 99.0.0\\n");
  process.exit(0);
}
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const saved = () => {
  try {
    return JSON.parse(fs.readFileSync(path.join(process.env.CODEX_HOME, "auth.json"), "utf8"));
  } catch {
    return null;
  }
};
const account = () => {
  const auth = saved();
  if (!auth) return null;
  return auth.OPENAI_API_KEY ? { type: "apiKey" } : { type: "chatgpt", email: "codex@example.com" };
};
const activeSettings = () => {
  try {
    return JSON.parse(fs.readFileSync(path.join(process.env.CODEX_HOME, "active-settings.json"), "utf8"));
  } catch {
    return {};
  }
};
const listedModels = () => {
  try {
    return JSON.parse(fs.readFileSync(path.join(process.env.CODEX_HOME, "listed-models.json"), "utf8"));
  } catch {
    return [{ model: "gpt-5.5", displayName: "GPT-5.5" }];
  }
};
const answer = (message) => {
  if (["thread/start", "thread/resume", "turn/start"].includes(message.method)) {
    fs.appendFileSync(path.join(process.env.CODEX_HOME, "sent.jsonl"), JSON.stringify(message) + "\\n");
    return write({ id: message.id, result: { ...activeSettings(), thread: { id: "thread-1", turns: [] }, turn: { id: "turn-1" } } });
  }
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: account(), requiresOpenaiAuth: true } });
    case "account/rateLimits/read": return write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: null, secondary: null }, rateLimitsByLimitId: null } });
    case "model/list": return write({ id: message.id, result: { data: listedModels() } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: { config: { mcp_servers: {}, openai_base_url: process.env.OPENBOT_FAKE_OPENAI_BASE }, layers: [] } });
    case "config/batchWrite": return write({ id: message.id, result: {} });
    default: return write({ id: message.id, error: { code: -32601, message: "Method not found: " + message.method } });
  }
};
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line) {
      const message = JSON.parse(line);
      if (message.method && message.id !== undefined) answer(message);
    }
    newline = buffer.indexOf("\\n");
  }
});
setInterval(() => {}, 1000);
`;

interface ListedModel {
  id: string;
  efforts: string[];
  effortConfigurable: boolean;
}

interface SentEffort {
  method: string;
  model: string;
  effort: string | null;
  configEffort: string | null;
}

interface Report {
  passed: boolean;
  apiKey?: {
    models: ListedModel[];
    requests: number;
    keySent: boolean;
    selectable: Record<string, boolean>;
    filteredOut: string[];
  };
  keyCheck?: { rightKey: boolean; wrongKey: boolean; homeUsesKey: boolean };
  noEffort?: {
    models: ListedModel[];
    toolModel: unknown;
    sent: SentEffort[];
    afterCatalogChange: { model: ListedModel | undefined; sent: SentEffort | undefined };
    afterLevelsLeave: Record<"rejoined" | "reloaded" | "ownCodexSetting", string | null | undefined>;
  };
  chatgpt?: { models: string[]; requests: number; homeUsesKey: boolean };
  error?: string;
}

const report: Report = { passed: false };

await mkdir(join(root, "codex", "bin"), { recursive: true });
await writeFile(executable, FAKE_CODEX);
await chmod(executable, 0o755);

const store = new AgentStore(join(root, "profile"), home, new OpenBotDatabase(join(root, "profile")));
const providers = new ProviderRuntime({
  offProviders: BUILT_IN_PROVIDER_DRIVERS.map((driver) => driver.id).filter((id) => id !== "codex"),
  conversation: new ConversationRuntime(
    store,
    () => undefined,
    () => store.list(),
  ),
  hooks: {
    bindClient: () => undefined,
    onProvidersReady: () => Effect.void,
    onProviderLost: () => undefined,
    onClientStopped: () => Effect.void,
    isStopping: () => false,
    isProviderBusy: () => false,
    isAgentBusy: () => false,
    isProviderAssigned: () => true,
    onAgentClientLost: () => Effect.void,
    sharedRoot: () => join(root, "shared"),
    onProviderResumed: () => undefined,
    onProviderActivated: () => Effect.void,
    captureConfigRevision: () => 0,
  },
  emit: () => undefined,
  emitError: () => undefined,
  requestTimeoutMs: 5_000,
  preferredProvider: "codex",
  clientFactory: null,
  bundledExecutables: { codex: executable },
  credentials: NO_PROVIDER_CREDENTIALS,
  redactMcp: (text) => text,
});

const codexModels = () => providers.listModels().filter((model) => model.provider === "codex");
const selectable = (id: string) => {
  try {
    return creationModel({ provider: "codex", model: id }, providers.listModels())?.model.id === id;
  } catch {
    return false;
  }
};

const LEVELS = [{ reasoningEffort: "low" }, { reasoningEffort: "high" }];
const NO_LEVELS = { model: "local-plain", defaultReasoningEffort: "none", supportedReasoningEfforts: [] };
const WITH_LEVELS = { model: "local-levels", defaultReasoningEffort: "high", supportedReasoningEfforts: LEVELS };

const EXPECTED_NO_EFFORT: Report["noEffort"] = {
  models: [
    { id: "local-plain", efforts: ["medium"], effortConfigurable: false },
    { id: "local-levels", efforts: ["low", "high"], effortConfigurable: true },
    { id: "local-omitted", efforts: ["medium"], effortConfigurable: true },
    { id: "local-malformed", efforts: ["medium"], effortConfigurable: true },
  ],
  toolModel: { id: "local-plain", name: "local-plain" },
  sent: [
    { method: "thread/start", model: "local-plain", effort: null, configEffort: null },
    { method: "thread/resume", model: "local-plain", effort: null, configEffort: null },
    { method: "turn/start", model: "local-plain", effort: null, configEffort: null },
    { method: "turn/start", model: "local-plain", effort: null, configEffort: null },
    { method: "turn/start", model: "local-levels", effort: "high", configEffort: null },
    { method: "turn/start", model: "local-plain", effort: "none", configEffort: null },
    { method: "thread/resume", model: "local-plain", effort: null, configEffort: null },
    { method: "turn/start", model: "local-plain", effort: "none", configEffort: null },
    { method: "thread/resume", model: "local-plain", effort: null, configEffort: null },
    { method: "turn/start", model: "local-plain", effort: null, configEffort: null },
    { method: "turn/start", model: "local-omitted", effort: "high", configEffort: null },
  ],
  afterCatalogChange: {
    model: { id: "local-plain", efforts: ["low", "high"], effortConfigurable: true },
    sent: { method: "turn/start", model: "local-plain", effort: "high", configEffort: null },
  },
  afterLevelsLeave: { rejoined: "none", reloaded: null, ownCodexSetting: null },
};

function sentEfforts(): SentEffort[] {
  return readFileSync(join(codexHome, "sent.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .map(({ method, params }) => ({
      method,
      model: params.model,
      effort: params.effort ?? null,
      configEffort: params.config?.model_reasoning_effort ?? null,
    }));
}

async function noEffortReport(): Promise<NonNullable<Report["noEffort"]>> {
  const listModels = async (data: object[]) => {
    writeFileSync(join(codexHome, "listed-models.json"), JSON.stringify(data));
    await runCauseEffect(providers.refreshModels());
    return codexModels()
      .filter((model) => model.id.startsWith("local-"))
      .map((model) => ({
        id: model.id,
        efforts: model.supportedReasoningEfforts,
        effortConfigurable: model.reasoningEffortConfigurable !== false,
      }));
  };
  const models = await listModels([
    NO_LEVELS,
    WITH_LEVELS,
    { model: "local-omitted" },
    { model: "local-malformed", supportedReasoningEfforts: [{ level: "low" }] },
  ]);
  const toolModel = listModelsPayload(providers.listModels(), "codex", () => undefined, [], { query: "local-plain" })
    .providers.flatMap((provider) => provider.models)
    .find((model) => model.id === "local-plain");
  const main = providers.clientFor("codex");
  if (!main) throw new Error("Codex has no client.");
  const send = (client: AgentClient, method: string, model: string, extra = {}) =>
    runCauseEffect(
      client.request(method, { threadId: "thread-1", model, effort: "high", ...extra }, decodeRecordResponse),
    );
  await send(main, "thread/start", "local-plain", { config: { model_reasoning_effort: "high" } });
  await send(main, "thread/resume", "local-plain");
  await send(main, "turn/start", "local-plain");
  const side = providers.createProfileClient("codex");
  side.start();
  await runCauseEffect(side.request("initialize", {}, decodeRecordResponse));
  await send(side, "turn/start", "local-plain");
  await runCauseEffect(side.stop());
  await send(main, "turn/start", "local-levels");
  await send(main, "turn/start", "local-plain");
  for (const settings of [
    { model: "local-levels", reasoningEffort: "high" },
    { model: "local-plain", reasoningEffort: null },
  ]) {
    writeFileSync(join(codexHome, "active-settings.json"), JSON.stringify(settings));
    await send(main, "thread/resume", "local-plain");
    await send(main, "turn/start", "local-plain");
  }
  await send(main, "turn/start", "local-omitted");
  const sent = sentEfforts();
  const changed = await listModels([
    { ...NO_LEVELS, defaultReasoningEffort: "high", supportedReasoningEfforts: LEVELS },
  ]);
  await send(main, "turn/start", "local-plain");
  const afterCatalogChange = { model: changed[0], sent: sentEfforts().at(-1) };
  await listModels([NO_LEVELS, WITH_LEVELS]);
  const resumedAs = async (reasoningEffort: string | null) => {
    writeFileSync(join(codexHome, "active-settings.json"), JSON.stringify({ model: "local-plain", reasoningEffort }));
    await send(main, "thread/resume", "local-plain");
    await send(main, "turn/start", "local-plain");
    return sentEfforts().at(-1)?.effort;
  };
  const rejoined = await resumedAs("high");
  const reloaded = await resumedAs(null);
  await send(main, "turn/start", "local-levels");
  const ownCodexSetting = await resumedAs("high");
  return { models, toolModel, sent, afterCatalogChange, afterLevelsLeave: { rejoined, reloaded, ownCodexSetting } };
}

try {
  writeFileSync(authPath, JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: API_KEY }));
  await runCauseEffect(providers.start());
  const listed = codexModels();
  report.apiKey = {
    models: listed.map((model) => ({
      id: model.id,
      efforts: model.supportedReasoningEfforts,
      effortConfigurable: model.reasoningEffortConfigurable !== false,
    })),
    requests: requests.length,
    keySent: requests.length > 0 && requests.every((entry) => entry.keyMatches && entry.path === "/v1/models"),
    selectable: Object.fromEntries(["gpt-6.2-mini", "o4-mini", "gpt-4.1"].map((id) => [id, selectable(id)])),
    filteredOut: API_MODELS.filter((id) => !listed.some((model) => model.id === id)),
  };

  const client = providers.clientFor("codex");
  if (!client) throw new Error("Codex has no client.");
  const rightKey = await runCauseEffect(checkCodexApiKey(client, 5_000));
  const homeUsesKey = codexHomeUsesApiKey(codexHome);
  writeFileSync(authPath, JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: WRONG_KEY }));
  const wrongKey = await runCauseEffect(checkCodexApiKey(client, 5_000));
  report.keyCheck = { rightKey, wrongKey, homeUsesKey };

  writeFileSync(authPath, JSON.stringify({ auth_mode: "chatgpt", tokens: { refresh_token: "rt-1" } }));
  const before = requests.length;
  await runCauseEffect(providers.refreshModels());
  report.chatgpt = {
    models: codexModels().map((model) => model.id),
    requests: requests.length - before,
    homeUsesKey: codexHomeUsesApiKey(codexHome),
  };

  report.noEffort = await noEffortReport();

  const ids = report.apiKey.models.map((model) => model.id);
  const gpt41 = report.apiKey.models.find((model) => model.id === "gpt-4.1");
  const o4 = report.apiKey.models.find((model) => model.id === "o4-mini");
  report.passed =
    report.apiKey.keySent &&
    ids.filter((id) => id === "gpt-5.5").length === 1 &&
    ["gpt-6.2-mini", "o4-mini", "gpt-4.1"].every((id) => ids.includes(id)) &&
    Object.values(report.apiKey.selectable).every(Boolean) &&
    gpt41?.effortConfigurable === false &&
    o4?.effortConfigurable === true &&
    (o4?.efforts.length ?? 0) > 1 &&
    [
      "gpt-4.1-2025-04-14",
      "gpt-3.5-turbo",
      "text-embedding-3-large",
      "gpt-4o-realtime-preview",
      "tts-1",
      "dall-e-3",
      "chatgpt-4o-latest",
      "gpt-5-chat-latest",
    ].every((id) => report.apiKey?.filteredOut.includes(id)) &&
    report.keyCheck.rightKey &&
    !report.keyCheck.wrongKey &&
    report.keyCheck.homeUsesKey &&
    !report.chatgpt.homeUsesKey &&
    report.chatgpt.requests === 0 &&
    report.chatgpt.models.length === 1 &&
    report.chatgpt.models[0] === "gpt-5.5" &&
    isDeepStrictEqual(report.noEffort, EXPECTED_NO_EFFORT);
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
} finally {
  for (const client of await runCauseEffect(providers.dispose())) await runCauseEffect(client.stop());
  store.database.close();
  server.close();
  mkdirSync(OUT, { recursive: true });
  const text = `${JSON.stringify(report, null, 2)}\n`;
  const masked = text.replaceAll(API_KEY, "[key]").replaceAll(WRONG_KEY, "[key]");
  writeFileSync(join(OUT, "report.json"), masked);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(masked);
  if (!report.passed) process.exitCode = 1;
}
