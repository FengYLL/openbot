import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CUSTOM_AGENT_DEFAULT_MODEL, isAgentModel } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { checkAcpAgent } from "../src/backend/acp-agent-check";
import { mcpToolCallFallback } from "../src/backend/agent/mcp-tools";
import { isMissingProviderSessionError } from "../src/backend/agent/thread-items";
import type { AgentClient } from "../src/backend/agent-client";
import { CUSTOM_AGENT_MODELS_LISTED } from "../src/backend/custom-acp-agents-client";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { decodeModelListResponse } from "../src/backend/protocol";
import { requireProviderDriver } from "../src/backend/provider-drivers";
import { CustomAgentStore } from "../src/main/custom-agent-store";
import { installFakeAgent, readJsonl, runTurn, startThread, stopClients, xorCipher } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.openbot-build/custom-acp-agent-e2e");
const SECRET = "sk-e2e-agent-secret";
const SLOW_START_MS = 30_000;
const STOP_LIMIT_MS = 10_000;
const MODELS_BACK_LIMIT_MS = 45_000;
const SIGN_IN_CHECK_LIMIT_MS = 60_000;
const ROUTED_THREAD = (agent: string) => new RegExp(`^${agent}:[0-9a-f]{12}:s-\\d+$`);

interface LogEntry {
  pid: number;
  token: string | null;
  event: "start" | "request";
  method?: string;
  sessionId?: string | null;
  modelId?: string | null;
}

interface Report {
  passed: boolean;
  save?: { agents: string[]; secretOnDisk: boolean; secretInSummary: boolean };
  check?: { agentName: string | null; version: string | null; requests: string[]; stopped: boolean };
  checkModels?: { models: string[]; requests: string[]; stopped: boolean; signInModels: string[] };
  crashMasked?: { message: string };
  modelsNotListed?: { message: string };
  turns?: { models: string[]; alphaThread: string; betaThread: string; alphaReply: string; betaReply: string };
  quotedModel?: { id: string; agentModel: string | null | undefined; reply: string };
  usage?: { answer: string | null; threadProcesses: number; usageProcess: number };
  restart?: { processesStopped: number; loadedSession: string | null | undefined; resumedReply: string };
  switch?: { missingSession: boolean };
  delete?: { refused: string };
  hiddenMcpTools?: { agy: boolean; other: boolean };
  slowAgyWithoutModels?: { beforeStart: string[]; afterStart: string[] };
  agyWithoutModels?: {
    coldModels: string[];
    message: string;
    sessionOpens: number;
    modelSets: number;
    defaultThread: string;
    modelsBackMs: number;
    keptModels: string[];
    refused: string;
  };
  signInAfterStart?: {
    beforeSignIn: string[];
    afterSignIn: string[];
    bareUsage: string | null;
    signedOutProbes: number;
  };
  stopWhileStarting?: { stopMs: number; starts: number; stopped: boolean };
}

const root = await mkdtemp(join(tmpdir(), "openbot-custom-agent-e2e-"));
const report: Report = { passed: false };
const clients: AgentClient[] = [];

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function sessionOf(thread: string): string | undefined {
  return thread.split(":").at(-1);
}

async function reply(client: AgentClient, thread: string, model: string, text: string): Promise<string> {
  const turn = await runTurn(client, thread, { model, text });
  assert.equal(turn.error, null, `The turn on ${model} succeeds.`);
  return turn.reply;
}

try {
  const executable = join(root, "bin", "fake-acp-agent");
  const workspace = join(root, "workspace");
  const alphaLog = join(root, "alpha.jsonl");
  const betaLog = join(root, "beta.jsonl");
  await mkdir(workspace);
  await installFakeAgent(executable, "custom-acp");

  const store = new CustomAgentStore({ path: join(root, "custom-agents.json"), cipher: xorCipher });
  await runCauseEffect(store.load());
  await runCauseEffect(
    store.save({
      id: "alpha",
      name: "Alpha",
      command: executable,
      args: ["--acp"],
      env: [
        { name: "FAKE_LOG", value: alphaLog },
        { name: "FAKE_TITLE", value: "Alpha" },
        { name: "FAKE_MODELS", value: "1" },
        { name: "FAKE_TOKEN", value: SECRET },
      ],
      usagePrompt: "/usage",
    }),
  );
  await runCauseEffect(
    store.save({
      id: "beta",
      name: "Beta",
      command: executable,
      args: [],
      env: [
        { name: "FAKE_LOG", value: betaLog },
        { name: "FAKE_TITLE", value: "Beta" },
      ],
      usagePrompt: null,
    }),
  );
  const file = await readFile(join(root, "custom-agents.json"), "utf8");
  assert.ok(!file.includes(SECRET), "The agent file holds no plain env value.");
  const summaries = await Effect.runPromise(store.list());
  assert.ok(!JSON.stringify(summaries).includes(SECRET), "A summary holds no env value.");
  assert.deepEqual(summaries.find((agent) => agent.id === "alpha")?.envNames, [
    "FAKE_LOG",
    "FAKE_TITLE",
    "FAKE_MODELS",
    "FAKE_TOKEN",
  ]);
  assert.equal(summaries.find((agent) => agent.id === "alpha")?.usagePrompt, "/usage", "The usage prompt is saved.");
  assert.equal(
    store.configs().find((agent) => agent.id === "beta")?.usagePrompt,
    null,
    "An agent with no usage prompt has none.",
  );
  report.save = { agents: summaries.map((agent) => agent.id), secretOnDisk: false, secretInSummary: false };

  const checkLog = join(root, "check.jsonl");
  const check = await runCauseEffect(
    checkAcpAgent({
      executable,
      args: ["--acp"],
      env: { FAKE_LOG: checkLog, FAKE_TITLE: "Alpha", FAKE_TOKEN: SECRET },
    }),
  );
  assert.equal(check.agentName, "Alpha");
  assert.equal(check.version, "1.2.3");
  const checkEntries = await readJsonl<LogEntry>(checkLog);
  assert.deepEqual(
    checkEntries.filter((entry) => entry.event === "request").map((entry) => entry.method),
    ["initialize"],
  );
  const checkPid = checkEntries[0]?.pid ?? 0;
  assert.equal(isRunning(checkPid), false, "Check agent stops the process.");
  const crash = await runCauseEffect(
    checkAcpAgent({
      executable,
      args: [],
      env: { FAKE_LOG: checkLog, FAKE_CRASH: "1", FAKE_TOKEN: SECRET },
      timeoutMs: 5_000,
    }),
  ).catch((error: unknown) => error);
  assert.ok(crash instanceof Error, "A crashing agent fails the check.");
  assert.ok(!crash.message.includes(SECRET), "The check error masks the agent's env value.");
  assert.deepEqual(check.models, [], "An install check opens no session, so it lists no models.");
  report.check = { agentName: check.agentName, version: check.version, requests: ["initialize"], stopped: true };
  report.crashMasked = { message: crash.message };

  const modelsLog = join(root, "check-models.jsonl");
  const listed = await runCauseEffect(
    checkAcpAgent({
      executable,
      args: ["--acp"],
      env: { FAKE_LOG: modelsLog, FAKE_TITLE: "Alpha", FAKE_MODELS: "1", FAKE_TOKEN: SECRET },
      listModels: true,
    }),
  );
  assert.deepEqual(listed.models, ["Fast", "Deep", "Deep v2"]);
  const modelsEntries = await readJsonl<LogEntry>(modelsLog);
  const modelsRequests = modelsEntries.filter((entry) => entry.event === "request").map((entry) => entry.method ?? "");
  assert.deepEqual(modelsRequests, ["initialize", "session/new"]);
  assert.equal(isRunning(modelsEntries[0]?.pid ?? 0), false, "Check agent stops the process after the models.");
  const signIn = await runCauseEffect(
    checkAcpAgent({
      executable,
      args: ["--acp"],
      env: { FAKE_LOG: modelsLog, FAKE_TITLE: "Alpha", FAKE_SIGN_IN: "1", FAKE_TOKEN: SECRET },
      listModels: true,
    }),
  );
  assert.equal(signIn.agentName, "Alpha", "An agent that needs sign-in still passes the check.");
  assert.deepEqual(signIn.models, []);
  report.checkModels = { models: listed.models, requests: modelsRequests, stopped: true, signInModels: signIn.models };

  const driver = requireProviderDriver("acp");
  const context = {
    apiKey: () => null,
    customProviders: () => [],
    mcpServers: () => [],
    customAgents: () => store.configs(),
  };
  const cli = await runCauseEffect(driver.resolveCli());
  const crashingAgent = {
    id: "gamma",
    name: "Gamma",
    command: executable,
    args: [],
    env: [
      { name: "FAKE_LOG", value: join(root, "gamma.jsonl") },
      { name: "FAKE_CRASH", value: "1" },
      { name: "FAKE_TOKEN", value: SECRET },
    ],
    usagePrompt: null,
  };
  const crashingClient = driver.createClient(cli, 20_000, { ...context, customAgents: () => [crashingAgent] });
  clients.push(crashingClient);
  const listFailure = new Promise<{ message: string; shown: boolean }>((resolveFailure) => {
    crashingClient.on("diagnostic", (message, origin) => {
      if (!origin?.stderr) resolveFailure({ message, shown: origin?.shown === true });
    });
  });
  crashingClient.start();
  const crashedModels = await runCauseEffect(crashingClient.request("model/list", {}, decodeModelListResponse));
  const { message: notListed, shown } = await Promise.race([
    listFailure,
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error("The model list failure was not reported in 20 s.")), 20_000).unref();
    }),
  ]);
  assert.deepEqual(crashedModels.data, [], "An agent that stops lists no models.");
  assert.ok(shown, "The text goes to the provider status, not only to the log.");
  assert.ok(notListed.startsWith("Gamma did not list its models. "), notListed);
  assert.ok(notListed.includes("(exit code 3)"), notListed);
  assert.ok(notListed.includes("fatal: token [redacted] refused"), "The text shows the agent's own error line.");
  assert.ok(!notListed.includes(SECRET), "The text masks the agent's env value.");
  assert.ok(!notListed.includes("AgentProcessExitError"), "The text has no class name.");
  report.modelsNotListed = { message: notListed };

  const open = () => {
    const client = driver.createClient(cli, 20_000, context, undefined);
    clients.push(client);
    client.start();
    return client;
  };
  let client = open();
  const models = await runCauseEffect(client.request("model/list", {}, decodeModelListResponse));
  const modelIds = JSON.stringify(models);
  for (const id of ["alpha/fast", "alpha/deep", "beta/default"]) assert.ok(modelIds.includes(`"${id}"`), id);

  const alphaThread = await startThread(client, { model: "alpha/deep", cwd: workspace });
  const betaThread = await startThread(client, { model: "beta/default", cwd: workspace });
  assert.match(alphaThread, ROUTED_THREAD("alpha"));
  assert.match(betaThread, ROUTED_THREAD("beta"));
  assert.equal(sessionOf(alphaThread), sessionOf(betaThread), "Both agents give the same session id.");

  const alphaReply = await reply(client, alphaThread, "alpha/deep", "hello alpha");
  const betaReply = await reply(client, betaThread, "beta/default", "hello beta");
  assert.match(alphaReply, /^Alpha heard: .*hello alpha$/);
  assert.match(betaReply, /^Beta heard: .*hello beta$/);
  const alphaEntries = await readJsonl<LogEntry>(alphaLog);
  assert.ok(
    alphaEntries.every((entry) => entry.token === SECRET),
    "The agent process gets its env value.",
  );
  assert.equal((await readJsonl<LogEntry>(betaLog)).find((entry) => entry.event === "start")?.token, null);

  const quotedId = models.data.find((entry) => entry.displayName === "Alpha/Deep v2")?.model;
  assert.ok(quotedId && isAgentModel(quotedId), `The quoted model is listed: ${quotedId}`);
  const quotedReply = await reply(client, alphaThread, quotedId, "hello quoted");
  const quotedModel = (await readJsonl<LogEntry>(alphaLog)).findLast(
    (entry) => entry.method === "session/set_model",
  )?.modelId;
  assert.equal(quotedModel, '["deep","v2"]', "The agent gets its own model value.");
  report.quotedModel = { id: quotedId, agentModel: quotedModel, reply: quotedReply };
  report.turns = {
    models: ["alpha/fast", "alpha/deep", "beta/default"],
    alphaThread,
    betaThread,
    alphaReply,
    betaReply,
  };

  assert.ok(client.readUsageText, "The router reads usage text.");
  const promptPids = (entries: LogEntry[]) =>
    new Set(entries.filter((entry) => entry.method === "session/prompt").map((entry) => entry.pid));
  const threadPids = promptPids(await readJsonl<LogEntry>(alphaLog));
  const usageAnswer = await runCauseEffect(
    client.readUsageText(`alpha/${CUSTOM_AGENT_DEFAULT_MODEL}`, `/usage ${SECRET}`),
  );
  assert.equal(usageAnswer, "[redacted] heard: /usage [redacted]", "The answer is the agent's, redacted.");
  const usagePids = [...promptPids(await readJsonl<LogEntry>(alphaLog))].filter((pid) => !threadPids.has(pid));
  assert.equal(usagePids.length, 1, "The usage prompt runs on a process that serves no thread.");
  report.usage = { answer: usageAnswer, threadProcesses: threadPids.size, usageProcess: usagePids.length };

  const pidsBefore = [...new Set([...alphaEntries, ...(await readJsonl<LogEntry>(betaLog))].map((entry) => entry.pid))];
  await runCauseEffect(client.stop());
  assert.ok(
    pidsBefore.every((pid) => !isRunning(pid)),
    "Stopping the router stops every agent process.",
  );
  client = open();
  await runCauseEffect(
    client.request("thread/resume", { threadId: alphaThread, model: "alpha/deep", cwd: workspace }, (v) => v),
  );
  const loaded = (await readJsonl<LogEntry>(alphaLog)).filter((entry) => entry.method === "session/load");
  assert.equal(loaded.at(-1)?.sessionId, sessionOf(alphaThread), "The agent loads its own session id.");
  const resumedReply = await reply(client, alphaThread, "alpha/deep", "after restart");
  assert.match(resumedReply, /after restart$/);
  report.restart = { processesStopped: pidsBefore.length, loadedSession: loaded.at(-1)?.sessionId, resumedReply };

  const switched = await runCauseEffect(
    client.request("turn/start", { threadId: alphaThread, model: "beta/default", input: [] }, (v) => v),
  ).catch((error: unknown) => error);
  assert.equal(isMissingProviderSessionError(switched, "acp"), true);
  report.switch = { missingSession: true };

  await runCauseEffect(store.remove("beta"));
  const deleted = await startThread(client, { model: "beta/default", cwd: workspace }).catch((error: unknown) => error);
  assert.ok(deleted instanceof Error && /not saved now/.test(deleted.message), String(deleted));
  assert.match(await reply(client, alphaThread, "alpha/deep", "still here"), /still here$/);
  report.delete = { refused: deleted.message };

  const agyExecutable = join(root, "bin", "agy");
  await installFakeAgent(agyExecutable, "custom-acp");
  await runCauseEffect(
    store.save({ id: "gamma", name: "Gamma", command: agyExecutable, args: ["acp"], env: [], usagePrompt: null }),
  );
  const agy = mcpToolCallFallback(client, "gamma/default");
  const other = mcpToolCallFallback(client, "alpha/deep");
  assert.equal(agy, true, "A custom agent that runs agy runs hidden MCP tools through openbot.tool_call.");
  assert.equal(other, false, "Another custom agent keeps its MCP tool guidance.");
  report.hiddenMcpTools = { agy, other };

  const signedInFile = join(root, "signed-in");
  const signInAgent = (id: string, file: string, listsModels: string) => ({
    id,
    name: id,
    command: executable,
    args: ["--acp"],
    env: [
      { name: "FAKE_LOG", value: join(root, `${id}.jsonl`) },
      { name: "FAKE_MODELS", value: listsModels },
      { name: "FAKE_SIGNED_IN_FILE", value: file },
    ],
    usagePrompt: null,
  });
  const signInAgents = [
    signInAgent("late", signedInFile, "1"),
    signInAgent("bare", signedInFile, ""),
    signInAgent("out", join(root, "never-signed-in"), "1"),
  ];
  const signInClient = driver.createClient(cli, 20_000, { ...context, customAgents: () => signInAgents });
  clients.push(signInClient);
  const signInDiagnostics: string[] = [];
  signInClient.on("diagnostic", (message) => signInDiagnostics.push(message));
  const signInListed = new Promise<void>((resolveListed, reject) => {
    setTimeout(() => reject(new Error("The models did not come after the sign-in.")), SIGN_IN_CHECK_LIMIT_MS).unref();
    let signedIn = 0;
    signInClient.on("notification", ({ method }) => {
      if (method === CUSTOM_AGENT_MODELS_LISTED) signedIn += 1;
      if (signedIn === 2) resolveListed();
    });
  });
  signInListed.catch(() => undefined);
  signInClient.start();
  const signInModels = async () =>
    (await runCauseEffect(signInClient.request("model/list", {}, decodeModelListResponse))).data.map((entry) =>
      String(entry.model),
    );
  const signedOutProbes = async () =>
    (await readJsonl<LogEntry>(join(root, "out.jsonl"))).filter((entry) => entry.method === "session/new").length;
  const beforeSignIn = await signInModels();
  assert.deepEqual(
    beforeSignIn,
    ["late/default", "bare/default", "out/default"],
    "A signed-out agent offers only its default.",
  );
  const signInUsage = (id: string) =>
    runCauseEffect(
      signInClient.readUsageText?.(`${id}/${CUSTOM_AGENT_DEFAULT_MODEL}`, "/usage") ?? Effect.succeed(null),
    );
  assert.equal(await signInUsage("bare"), null, "A signed-out agent gives no usage.");
  await writeFile(signedInFile, "");

  const noModelsFile = join(root, "agy-no-models");
  const agyLog = join(root, "agy.jsonl");
  await writeFile(noModelsFile, "");
  const agyAgent = {
    id: "agy",
    name: "My agy",
    command: agyExecutable,
    args: ["acp"],
    env: [
      { name: "FAKE_LOG", value: agyLog },
      { name: "FAKE_MODELS", value: "1" },
      { name: "FAKE_NO_MODELS_FILE", value: noModelsFile },
      { name: "FAKE_REFUSES_DEEP", value: "1" },
    ],
    usagePrompt: null,
  };
  const agyClient = driver.createClient(cli, 20_000, { ...context, customAgents: () => [agyAgent] });
  clients.push(agyClient);
  agyClient.start();
  const agyModels = async () =>
    (await runCauseEffect(agyClient.request("model/list", {}, decodeModelListResponse))).data.map(
      (entry) => entry.model,
    );
  const agyRequests = async (method: string) =>
    (await readJsonl<LogEntry>(agyLog)).filter((entry) => entry.method === method).length;
  const startFailure = async (model: string) => {
    const failure = await startThread(agyClient, { model, cwd: workspace }).catch((error: unknown) => error);
    assert.ok(failure instanceof Error, `A chat on ${model} does not start.`);
    return failure.message;
  };
  const modelsBack = new Promise<void>((resolveBack, reject) => {
    setTimeout(() => reject(new Error("The model list did not come back.")), MODELS_BACK_LIMIT_MS).unref();
    agyClient.on("notification", ({ method }) => {
      if (method === CUSTOM_AGENT_MODELS_LISTED) resolveBack();
    });
  });
  modelsBack.catch(() => undefined);
  const coldModels = await agyModels();
  assert.deepEqual(coldModels, ["agy/default"], "An agy that lists no models yet offers only its default.");
  const opensBefore = await agyRequests("session/new");
  const notLoaded = await startFailure("agy/fast");
  assert.equal(notLoaded, sourceText("error.provider.acpModelsNotLoaded", { provider: "My agy" }));
  const sessionOpens = (await agyRequests("session/new")) - opensBefore;
  const modelSets = await agyRequests("session/set_model");
  assert.ok(sessionOpens >= 2, "OpenBot opens a session with no models one more time.");
  assert.equal(modelSets, 0, "OpenBot sends no model to a session with no models.");
  const defaultThread = await startThread(agyClient, { model: "agy/default", cwd: workspace });
  const flagRemovedAt = performance.now();
  await rm(noModelsFile);
  await modelsBack;
  const modelsBackMs = Math.round(performance.now() - flagRemovedAt);
  const listedAgain = await agyModels();
  assert.deepEqual(listedAgain.slice(0, 2), ["agy/fast", "agy/deep"], "The models come back with no restart.");
  await startThread(agyClient, { model: "agy/fast", cwd: workspace });
  const refusedModel = await startFailure("agy/deep");
  assert.equal(
    refusedModel,
    sourceText("error.provider.acpModelNotOffered", { provider: "My agy", model: "deep" }),
    "A refused model gives the text that starts the backup model.",
  );
  await writeFile(noModelsFile, "");
  const keptModels = await agyModels();
  assert.deepEqual(keptModels, listedAgain, "A short gap does not remove the listed models.");
  report.agyWithoutModels = {
    coldModels: coldModels.map(String),
    message: notLoaded,
    sessionOpens,
    modelSets,
    defaultThread,
    modelsBackMs,
    keptModels: keptModels.map(String),
    refused: refusedModel,
  };

  const slowAgyAgent = {
    ...agyAgent,
    env: [
      { name: "FAKE_LOG", value: join(root, "slow-agy.jsonl") },
      { name: "FAKE_SESSION_DELAY_MS", value: "2500" },
    ],
  };
  const slowAgyClient = driver.createClient(cli, 20_000, { ...context, customAgents: () => [slowAgyAgent] });
  clients.push(slowAgyClient);
  const slowAgyListed = new Promise<void>((resolveListed, reject) => {
    setTimeout(() => reject(new Error("The slow agy did not announce its models.")), STOP_LIMIT_MS).unref();
    slowAgyClient.on("notification", ({ method }) => {
      if (method === CUSTOM_AGENT_MODELS_LISTED) resolveListed();
    });
  });
  slowAgyListed.catch(() => undefined);
  slowAgyClient.start();
  const slowAgyModels = async () =>
    (await runCauseEffect(slowAgyClient.request("model/list", {}, decodeModelListResponse, 500))).data.map((entry) =>
      String(entry.model),
    );
  const beforeStart = await slowAgyModels();
  assert.deepEqual(beforeStart, [], "An agy that still starts has no models yet.");
  await slowAgyListed;
  const afterStart = await slowAgyModels();
  assert.deepEqual(afterStart, ["agy/default"], "A slow agy that lists no models stays in the list with its default.");
  report.slowAgyWithoutModels = { beforeStart, afterStart };

  const slowLog = join(root, "slow.jsonl");
  const slowAgent = {
    id: "slow",
    name: "Slow",
    command: executable,
    args: ["--acp"],
    env: [
      { name: "FAKE_LOG", value: slowLog },
      { name: "FAKE_TITLE", value: "Slow" },
      { name: "FAKE_MODELS", value: "1" },
      { name: "FAKE_SESSION_DELAY_MS", value: String(SLOW_START_MS) },
    ],
    usagePrompt: null,
  };
  const slowClient = driver.createClient(cli, 20_000, { ...context, customAgents: () => [slowAgent] });
  clients.push(slowClient);
  slowClient.start();
  await runCauseEffect(slowClient.request("model/list", {}, decodeModelListResponse, 3_000));
  const opening = (await readJsonl<LogEntry>(slowLog)).find((entry) => entry.method === "session/new");
  assert.ok(opening && isRunning(opening.pid), "The slow agent still starts when the model read ends.");
  const stopStartedAt = performance.now();
  await runCauseEffect(slowClient.stop());
  const stopMs = Math.round(performance.now() - stopStartedAt);
  assert.ok(stopMs < STOP_LIMIT_MS, `Stop does not wait for an agent that still starts (${stopMs} ms).`);
  assert.equal(isRunning(opening.pid), false, "Stop ends the process of an agent that still starts.");
  const starts = (await readJsonl<LogEntry>(slowLog)).filter((entry) => entry.event === "start").length;
  assert.equal(starts, 1, "Stop starts no new agent process.");
  report.stopWhileStarting = { stopMs, starts, stopped: true };

  await signInListed;
  const probesUntil = performance.now() + STOP_LIMIT_MS;
  while ((await signedOutProbes()) < 2) {
    assert.ok(performance.now() < probesUntil, "OpenBot checks an agent that stays signed out again.");
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  const afterSignIn = await signInModels();
  assert.deepEqual(afterSignIn.slice(0, 2), ["late/fast", "late/deep"], "The models come after the sign-in.");
  assert.deepEqual(afterSignIn.slice(-2), ["bare/default", "out/default"], "The other agents keep their default.");
  const bareUsage = await signInUsage("bare");
  assert.match(String(bareUsage), /heard: \/usage$/, "An agent that lists no models also counts as signed in.");
  assert.deepEqual(signInDiagnostics, [], "A refused sign-in check shows no error.");
  report.signInAfterStart = { beforeSignIn, afterSignIn, bareUsage, signedOutProbes: await signedOutProbes() };

  report.passed = true;
} finally {
  await stopClients(clients);
  await rm(root, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
