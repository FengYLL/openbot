import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { SessionUpdate } from "@agentclientprotocol/sdk";
import { AGENT_PROVIDERS } from "@openbot/contracts/agent-providers";
import type { AgentProviderId } from "@openbot/contracts/ipc";
import { isMissingProviderSessionError } from "../src/backend/agent/thread-items";
import type { AgentClient } from "../src/backend/agent-client";
import type { AgentCliInfo } from "../src/backend/cli";
import { runCauseEffect } from "../src/backend/effect-boundary";
import {
  type AppServerNotification,
  decodeAccountReadResult,
  decodeModelListResponse,
  getRecord,
  getString,
} from "../src/backend/protocol";
import {
  NO_PROVIDER_CREDENTIALS,
  type ProviderClientContext,
  requireProviderDriver,
} from "../src/backend/provider-drivers";
import { CustomAgentStore } from "../src/main/custom-agent-store";
import { referenceRequest } from "./provider-fakes/api-reference";
import { installFakeAgent, readJsonl, runTurn, startThread, stopClients, xorCipher } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.openbot-build/provider-conformance-e2e");
const NOT_COVERED = ["codex", "claude", "pi", "inception", "deepseek", "openrouter", "muse"] as const;

interface DriverCase {
  provider: AgentProviderId;
  missing: "protocol" | "opencode" | "antigravity" | "cursor" | "cline" | "kimi" | "devin" | "hermes" | "mistral";
  modelSet?: "kimi" | "mistral";
  noSignIn?: string;
}

const DRIVERS: readonly DriverCase[] = [
  { provider: "opencode", missing: "opencode" },
  { provider: "antigravity", missing: "antigravity" },
  { provider: "cursor", missing: "cursor" },
  { provider: "cline", missing: "cline" },
  { provider: "kimi", missing: "kimi", modelSet: "kimi" },
  { provider: "devin", missing: "devin" },
  { provider: "copilot", missing: "protocol" },
  { provider: "mistral", missing: "mistral", modelSet: "mistral" },
  { provider: "grok", missing: "protocol" },
  { provider: "hermes", missing: "hermes" },
  {
    provider: "acp",
    missing: "protocol",
    noSignIn: "Each custom agent signs in its own CLI. The provider is signed in while an agent is saved.",
  },
];

const GOAL_COMPLETE = "<!-- GOAL_COMPLETE -->";
const MODEL_NOT_FOUND =
  "\n\u26A0 agent executor error: Error 404, Message: models/fake is not found for this account, Status: NOT_FOUND";
const TEXT_TOOL_CALL = 'call:default_api:list_files{"path": "."}';
const RESPONSE_END: SessionUpdate = { sessionUpdate: "usage_update", used: 20, size: 1_000 };
const FINISHED_COMMAND: readonly SessionUpdate[] = [
  { sessionUpdate: "tool_call", toolCallId: "check", title: "ls", kind: "execute", status: "in_progress" },
  { sessionUpdate: "tool_call_update", toolCallId: "check", status: "completed" },
];

function response(messageId: string, text: string): SessionUpdate[] {
  return [{ sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text } }, RESPONSE_END];
}

const GOAL_MARKER_TURNS: readonly {
  steps: readonly (string | SessionUpdate)[];
  streamed: string;
  shown: string[];
  status?: "failed";
}[] = [
  {
    steps: ["Hello! How can I", " help you today?\n\n<!-", "- GOAL_COMPL", "ETE -->\n"],
    streamed: "Hello! How can I help you today?",
    shown: ["final_answer: Hello! How can I help you today?"],
  },
  {
    steps: ["A goal ends with <!-- GOAL", "_COMPLETE --> and then", " stops."],
    streamed: `A goal ends with ${GOAL_COMPLETE} and then stops.`,
    shown: [`final_answer: A goal ends with ${GOAL_COMPLETE} and then stops.`],
  },
  { steps: ["Compare a <"], streamed: "Compare a <", shown: ["final_answer: Compare a <"] },
  { steps: ["<!-- GOAL_CANCELLED -->"], streamed: "", shown: [] },
  { steps: ["Done.\n\n<!-- GOAL_COMP"], streamed: "Done.", shown: ["final_answer: Done."] },
  {
    steps: [
      ...response("step-3", "The answer is 42."),
      ...FINISHED_COMMAND,
      ...response("step-7", `\n\n${GOAL_COMPLETE}`),
    ],
    streamed: "The answer is 42.",
    shown: ["commentary: The answer is 42."],
  },
  {
    steps: [
      ...response("step-5", `The report is ready.\n\n${GOAL_COMPLETE}`),
      ...response("step-7", `\n\nThe command also ended.\n\n${GOAL_COMPLETE}`),
    ],
    streamed: "The report is ready.\n\nThe command also ended.",
    shown: ["final_answer: The report is ready.\n\nThe command also ended."],
  },
  {
    steps: [...response("step-5", `Part one.\n\n${GOAL_COMPLETE}`), ...response("step-7", "# Part two")],
    streamed: "Part one.\n\n# Part two",
    shown: ["final_answer: Part one.\n\n# Part two"],
  },
  {
    steps: ["Part one.", ` ${GOAL_COMPLETE}`, RESPONSE_END, "Part two", GOAL_COMPLETE],
    streamed: "Part one.\n\nPart two",
    shown: ["final_answer: Part one.\n\nPart two"],
  },
  {
    steps: ["Done.\n", GOAL_COMPLETE, TEXT_TOOL_CALL],
    streamed: "Done.\n",
    shown: ["final_answer: Done.\n"],
    status: "failed",
  },
  {
    steps: ["Done.\n", GOAL_COMPLETE, MODEL_NOT_FOUND],
    streamed: "Done.\n",
    shown: ["final_answer: Done.\n"],
    status: "failed",
  },
  { steps: ["\n", TEXT_TOOL_CALL], streamed: "", shown: [], status: "failed" },
  { steps: ["\n", RESPONSE_END, TEXT_TOOL_CALL], streamed: "", shown: [], status: "failed" },
  { steps: ["\n\n", GOAL_COMPLETE, RESPONSE_END, "Hi."], streamed: "Hi.", shown: ["final_answer: Hi."] },
];

interface LogEntry {
  event: string;
  sessionId?: string;
  model?: string | null;
  text?: string;
  configId?: string;
  value?: string;
}

interface DriverResult {
  provider: AgentProviderId;
  models: string[];
  turn: { reply: string; status: string | null };
  switched: { model: string; agentModel: string | null; status: string | null };
  cancel: { status: string | null; cancelSent: boolean; next: string | null };
  resume: { restored: boolean; status: string | null };
  missingSession: boolean;
  signInRequired: boolean | string;
  goalMarkers?: GoalMarkerTurn[];
}

interface GoalMarkerTurn {
  streamed: string;
  shown: string[];
}

interface Report {
  passed: boolean;
  drivers: DriverResult[];
  notCovered: readonly string[];
  failure?: string;
}

const root = await mkdtemp(join(tmpdir(), "openbot-provider-conformance-e2e-"));
const report: Report = { passed: false, drivers: [], notCovered: NOT_COVERED };
const clients: AgentClient[] = [];

async function waitForEntry(log: string, match: (entry: LogEntry) => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await readJsonl<LogEntry>(log)).some(match)) {
    if (Date.now() > deadline) throw new Error("The fake agent did not log the expected request.");
    await new Promise((settle) => setTimeout(settle, 25));
  }
}

async function driverSetup(
  driver: DriverCase,
  name: string,
  env: Readonly<Record<string, string>>,
): Promise<{ open: () => AgentClient; agentModel: (raw: string) => string }> {
  const executable = join(root, name, "bin", driver.provider);
  await installFakeAgent(executable, "conformance", env);
  const provider = requireProviderDriver(driver.provider);
  let context: ProviderClientContext = NO_PROVIDER_CREDENTIALS;
  let cli: AgentCliInfo = { executable, version: "99.0.0", source: "managed" };
  let agentModel = (raw: string) => raw;
  if (driver.provider === "acp") {
    const store = new CustomAgentStore({ path: join(root, name, "custom-agents.json"), cipher: xorCipher });
    await runCauseEffect(store.load());
    await runCauseEffect(
      store.save({ id: name, name, command: executable, args: ["acp"], env: [], usagePrompt: null }),
    );
    context = { ...NO_PROVIDER_CREDENTIALS, customAgents: () => store.configs() };
    cli = await runCauseEffect(provider.resolveCli());
    agentModel = (raw) => `${name}/${raw}`;
  }
  return {
    open: () => {
      const client = provider.createClient(cli, 20_000, context);
      clients.push(client);
      client.start();
      return client;
    },
    agentModel,
  };
}

async function goalMarkerTurns(client: AgentClient, thread: string, model: string): Promise<GoalMarkerTurn[]> {
  const turns: GoalMarkerTurn[] = [];
  for (const { steps, status = "completed", ...expected } of GOAL_MARKER_TURNS) {
    const seen: GoalMarkerTurn = { streamed: "", shown: [] };
    const unfinished = new Set<string | null>();
    const onNotification = ({ method, params }: AppServerNotification) => {
      if (method === "item/agentMessage/delta") seen.streamed += getString(params, "delta") ?? "";
      const item = getRecord(params, "item");
      if (getString(item, "type") !== "agentMessage") return;
      if (method === "item/started") unfinished.add(getString(item, "id"));
      if (method !== "item/completed") return;
      unfinished.delete(getString(item, "id"));
      seen.shown.push(`${getString(item, "phase")}: ${getString(item, "text")}`);
    };
    client.on("notification", onNotification);
    const turn = await runTurn(client, thread, { model, text: `send steps: ${JSON.stringify(steps)}` });
    client.off("notification", onNotification);
    assert.equal(turn.status, status, "antigravity: a goal marker does not change how the turn ends.");
    assert.deepEqual(seen, expected);
    assert.equal(unfinished.size, 0, "antigravity: each reply that starts also completes.");
    turns.push(seen);
  }
  return turns;
}

async function conform(driver: DriverCase): Promise<DriverResult> {
  const name = `${driver.provider}-agent`;
  const log = join(root, `${driver.provider}.jsonl`);
  const workspace = join(root, "workspace");
  const setup = await driverSetup(driver, name, {
    FAKE_LOG: log,
    FAKE_MISSING: driver.missing,
    ...(driver.modelSet ? { FAKE_MODEL_SET: driver.modelSet } : {}),
  });
  const label = driver.provider;

  let client = setup.open();
  const listed = await runCauseEffect(client.request("model/list", {}, decodeModelListResponse));
  const models = listed.data.flatMap((model) => model.model ?? []);
  const alpha = setup.agentModel("fake-alpha");
  const beta = setup.agentModel("fake-beta");
  assert.ok(models.includes(alpha) && models.includes(beta), `${label}: model/list gives the agent's models.`);

  const thread = await startThread(client, { cwd: workspace, model: alpha });
  const request = await referenceRequest(client);
  const turn = await runTurn(client, thread, { model: alpha, ...request });
  assert.equal(turn.error, null, `${label}: the turn succeeds.`);
  assert.equal(turn.status, "completed", `${label}: the turn completes.`);
  assert.match(turn.reply, /ok fake-alpha/, `${label}: the reply reaches the client.`);

  const switchedTurn = await runTurn(client, thread, { model: beta });
  const prompts = (await readJsonl<LogEntry>(log)).filter((entry) => entry.event === "prompt");
  const received = prompts.at(-2)?.text;
  assert.ok(received?.includes(request.openBotApiReference) && received.includes(request.text), label);
  assert.equal(prompts.at(-1)?.text?.includes("<openbot_api_reference>"), false, label);
  const switched = { model: beta, agentModel: prompts.at(-1)?.model ?? null, status: switchedTurn.status };
  assert.equal(switchedTurn.error, null, `${label}: the turn on the other model succeeds.`);
  assert.equal(switched.status, "completed", `${label}: the turn on the other model completes.`);
  assert.equal(switched.agentModel, "fake-beta", `${label}: the agent runs the selected model.`);

  const goalMarkers = driver.provider === "antigravity" ? await goalMarkerTurns(client, thread, beta) : undefined;

  const waiting = runTurn(client, thread, { model: beta, text: "wait" });
  await waitForEntry(log, (entry) => entry.event === "prompt" && entry.text?.trim() === "wait");
  await runCauseEffect(client.request("turn/interrupt", { threadId: thread }, (value) => value));
  const cancelled = await waiting;
  const cancelSent = await waitForEntry(log, (entry) => entry.event === "cancel").then(
    () => true,
    () => false,
  );
  const next = await runTurn(client, thread, { model: beta });
  const cancel = { status: cancelled.status, cancelSent, next: next.status };
  assert.equal(cancel.status, "interrupted", `${label}: a cancelled turn ends as interrupted.`);
  assert.equal(cancel.cancelSent, true, `${label}: the agent gets session/cancel.`);
  assert.equal(cancel.next, "completed", `${label}: a turn after the cancel completes.`);

  await runCauseEffect(client.stop());
  client = setup.open();
  await runCauseEffect(client.request("thread/resume", { threadId: thread, cwd: workspace, model: beta }, (v) => v));
  const restoredTurn = await runTurn(client, thread, { model: beta });
  const sessionId = thread.split(":").at(-1);
  const resume = {
    restored: (await readJsonl<LogEntry>(log)).some(
      (entry) => (entry.event === "session/load" || entry.event === "session/resume") && entry.sessionId === sessionId,
    ),
    status: restoredTurn.status,
  };
  assert.equal(resume.restored, true, `${label}: the new process restores the session.`);
  assert.equal(resume.status, "completed", `${label}: a turn on the restored session completes.`);

  const gone = thread.replace(/[^:]+$/u, "gone-1");
  const missingSession = await runCauseEffect(
    client.request("thread/resume", { threadId: gone, cwd: workspace, model: beta }, (v) => v),
  ).then(
    () => false,
    (error: unknown) => isMissingProviderSessionError(error, driver.provider),
  );
  assert.equal(missingSession, true, `${label}: the agent's missing-session error is a missing session.`);

  let signInRequired: boolean | string = driver.noSignIn ?? false;
  if (!driver.noSignIn) {
    const signedIn = await runCauseEffect(client.request("account/read", {}, decodeAccountReadResult));
    assert.notEqual(signedIn.account, null, `${label}: a signed-in agent has an account.`);
    const signedOut = (
      await driverSetup(driver, `${name}-signed-out`, { FAKE_SIGNED_OUT: "1", FAKE_MISSING: driver.missing })
    ).open();
    await runCauseEffect(signedOut.request("initialize", {}, (value) => value));
    const account = await runCauseEffect(signedOut.request("account/read", {}, decodeAccountReadResult));
    signInRequired = account.account === null;
    assert.equal(signInRequired, true, `${label}: a signed-out agent has no account.`);
  }

  return {
    provider: driver.provider,
    models,
    turn: { reply: turn.reply, status: turn.status },
    switched,
    cancel,
    resume,
    missingSession,
    signInRequired,
    ...(goalMarkers ? { goalMarkers } : {}),
  };
}

try {
  const listed: readonly string[] = [...DRIVERS.map((driver) => driver.provider), ...NOT_COVERED];
  assert.deepEqual(
    [...listed].sort(),
    [...AGENT_PROVIDERS].sort(),
    "Each provider is a conformance case or is in NOT_COVERED, once.",
  );
  await mkdir(join(root, "workspace"));
  for (const driver of DRIVERS) {
    report.drivers.push(await conform(driver));
    await stopClients(clients.splice(0));
  }
  report.passed = true;
} catch (error) {
  report.failure = error instanceof Error ? error.message : String(error);
  throw error;
} finally {
  await stopClients(clients);
  await rm(root, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
