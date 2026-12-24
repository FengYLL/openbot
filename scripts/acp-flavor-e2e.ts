import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  AGENT_PROVIDERS,
  type AgentModelOption,
  type ConversationMessage,
  PLAN_CONTINUATION_ITEM_TYPE,
  TURN_FAILURE_NOTICE_ITEM_TYPE,
} from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { projectChatMessages } from "../apps/mobile/src/features/chat/model/chat-messages";
import { AcpAgentClient } from "../src/backend/acp-client";
import { type AcpFlavor, CURSOR_ACP_FLAVOR, customAgentFlavor, HERMES_ACP_FLAVOR } from "../src/backend/acp-flavor";
import { turnAnswerOrAnnouncement } from "../src/backend/agent/next-step-note";
import { generateTextWithoutTools } from "../src/backend/agent/profile-generation";
import { isMissingProviderSessionError } from "../src/backend/agent/thread-items";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import type { AgentClient } from "../src/backend/agent-client";
import { AgentService } from "../src/backend/agent-service";
import { AgentStore } from "../src/backend/agent-store";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { MailboxStore } from "../src/backend/mailbox-store";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import { type AppServerNotification, getRecord, getString, isRecord } from "../src/backend/protocol";
import { requireProviderDriver } from "../src/backend/provider-drivers";
import { CustomAgentStore } from "../src/main/custom-agent-store";
import {
  installFakeAgent,
  readJsonl,
  runTurn,
  startThread,
  stopClients,
  waitForProvider,
  xorCipher,
} from "./provider-fakes/host";

const DESKTOP_PROJECTION_MODULE = "../src/renderer/src/app-message-projection";
const {
  toAgentMessages,
}: { toAgentMessages(messages: readonly ConversationMessage[]): { kind: string; body: string }[] } = await import(
  DESKTOP_PROJECTION_MODULE
);

const OUT = resolve(import.meta.dirname, "../.openbot-build/acp-flavor-e2e");

const COMMANDS = ["omp", "other-agent"] as const;
type Command = (typeof COMMANDS)[number];
const LOAD_COMMANDS = [...COMMANDS, "droid"] as const;
type LoadCommand = (typeof LOAD_COMMANDS)[number];
type Outcome = "replaced" | "kept" | "restored";
type Expected = readonly [Outcome, number];
const BOTH_REPLACED: Readonly<Record<Command, Expected>> = { omp: ["replaced", 1], "other-agent": ["replaced", 1] };
const BOTH_KEPT: Readonly<Record<Command, Expected>> = { omp: ["kept", 1], "other-agent": ["kept", 1] };
const CUSTOM_AGENT_ONLY: Readonly<Record<Command, Expected>> = { omp: ["kept", 1], "other-agent": ["replaced", 1] };
const REFUSED_TWICE: Readonly<Record<Command, Expected>> = { omp: ["kept", 1], "other-agent": ["replaced", 2] };
const LOAD_ERRORS = [
  ["unsupported", BOTH_REPLACED],
  ["unsupported-other", BOTH_KEPT],
  ["not-found", BOTH_REPLACED],
  ["session-not-found", BOTH_REPLACED],
  ["session-not-found-other", BOTH_KEPT],
  ["internal", BOTH_KEPT],
  ["model-refused", REFUSED_TWICE],
  ["model-refused-once", { omp: ["kept", 1], "other-agent": ["restored", 2] }],
  ["model-refused-then-not-found", { omp: ["kept", 1], "other-agent": ["replaced", 2] }],
  ["model-refused-sign-in", BOTH_KEPT],
  ["model-refused-unavailable", BOTH_KEPT],
  ["model-refused-usage-limit", BOTH_KEPT],
  ["model-refused-locked", BOTH_KEPT],
  ["model-refused-disk", BOTH_KEPT],
  ["model-refused-mcp", BOTH_KEPT],
  ["session-refused-locked", BOTH_KEPT],
  ["model-refused-disk-full", BOTH_KEPT],
  ["model-refused-mcp-connect", BOTH_KEPT],
  ["model-refused-tagged", REFUSED_TWICE],
  ["model-refused-because", BOTH_KEPT],
  ["model-refused-parenthesis", BOTH_KEPT],
  ["model-refused-in-message", REFUSED_TWICE],
  ["model-refused-alias", REFUSED_TWICE],
  ["model-list-failed", BOTH_KEPT],
  ["damaged-store", BOTH_REPLACED],
  ["damaged-store-bare", CUSTOM_AGENT_ONLY],
  ["internal-classified", BOTH_KEPT],
  ["unreadable-store", BOTH_REPLACED],
  ["other-31002", BOTH_KEPT],
  ["invalid-id", CUSTOM_AGENT_ONLY],
  ["invalid-id-other", BOTH_KEPT],
  ["unknown-id", CUSTOM_AGENT_ONLY],
  ["unknown-id-other", BOTH_KEPT],
  ["droid-unknown", BOTH_KEPT],
  ["droid-unknown-internal", BOTH_KEPT],
  ["droid-other-params", BOTH_KEPT],
] as const satisfies readonly (readonly [string, Readonly<Record<Command, Expected>>])[];
type LoadError = (typeof LOAD_ERRORS)[number][0];

function expectedFor(
  command: LoadCommand,
  loadError: LoadError,
  expected: Readonly<Record<Command, Expected>>,
): Expected {
  if (command !== "droid") return expected[command];
  return loadError === "droid-unknown" ? ["replaced", 1] : expected["other-agent"];
}

const BUDGET_NOTICE =
  "No response was returned because static system messages and tool definitions exceed this model's context budget.";
const CHECK_NOTICE =
  "That content did not pass our automated check. Try asking again - a small rephrase usually helps.";
const NO_WORK_FLAVORS = ["hermes", "copilot", "other-agent"] as const;
const RESENT_NOTICE = "BUDGET_RESENT";
const NO_WORK_CASES = [
  ["BUDGET", "context_too_long", BUDGET_NOTICE],
  ["CHECK", "content_blocked", CHECK_NOTICE],
  ["CHECK_USAGE", "content_blocked", CHECK_NOTICE],
  ["BUDGET_QUOTED", null, null],
  ["TEXT_ONLY", null, null],
] as const;

const CURSOR_SSL_ERROR =
  "RetriableError: [internal] 00D311FC01000000:error:0A000119:SSL routines:tls_get_more_records:decryption failed or bad record mac:../deps/openssl/openssl/ssl/record/methods/tls_common.c:874:";
const CURSOR_LOST = sourceText("error.provider.acpServerLost", { provider: "Cursor" });
const CURSOR_CONNECTION_CASES = [
  ["SSL reply", `SAY:Error: ${CURSOR_SSL_ERROR}`, true],
  ["SSL refusal", `REFUSE:${CURSOR_SSL_ERROR}`, true],
  ["reset reply", "SAY:Error: RetriableError: [aborted] read ECONNRESET", true],
  ["agent loop reply", "SAY:Error: RetriableError: [internal] Failed to run step, exceeded max retries", false],
  ["quoted SSL error", `SAY:The last run stopped with Error: ${CURSOR_SSL_ERROR}`, false],
  ["explained SSL error", `SAY:Error: ${CURSOR_SSL_ERROR}\nThis means that the connection broke.`, false],
] as const;
const {
  mcpServersLoadWithSession: _waitsForMcpServers,
  enableMcpServers: _changesCursorSettings,
  trustFolder: _writesCursorTrust,
  ...CURSOR_FAKE_FLAVOR
} = CURSOR_ACP_FLAVOR;

interface CaseResult {
  command: LoadCommand;
  loadError: LoadError;
  loads: number;
  outcome: Outcome;
  diagnostics: string[];
}

const HERMES_FLAVORS: readonly { name: string; provider: "hermes" | "acp"; flavor: AcpFlavor }[] = [
  { name: "built-in", provider: "hermes", flavor: HERMES_ACP_FLAVOR },
  { name: "custom", provider: "acp", flavor: customAgentFlavor("hermes") },
];
const HERMES_LABEL = "Hermes";
const NO_ANSWER = sourceText("error.provider.acpNoAnswer", { provider: HERMES_LABEL });
const PARTIAL_WITH_NOTICE =
  "The release notes\n\n⚠️ No reply: scripted didn't produce a reply this time, even after retries. Send `continue` to try again, or switch models with /model.";
const HERMES_TURNS = [
  { prompt: "NOTICE", answerOptional: false, status: "failed", reply: "", error: NO_ANSWER },
  { prompt: "GERMAN", answerOptional: false, status: "failed", reply: "", error: NO_ANSWER },
  { prompt: "PREFIXLESS", answerOptional: false, status: "failed", reply: "", error: NO_ANSWER },
  { prompt: "TOOL NOTICE", answerOptional: false, status: "failed", reply: "", error: NO_ANSWER },
  { prompt: "TOOL NOTICE", answerOptional: true, status: "completed", reply: "", error: null },
  { prompt: "TOOL ANSWER", answerOptional: false, status: "completed", reply: "Done.", error: null },
  { prompt: "PARTIAL", answerOptional: false, status: "completed", reply: PARTIAL_WITH_NOTICE, error: null },
] as const;

const HERMES_ACCEPTED_MODEL = "openai-codex:gpt-6.2-astra";
const HERMES_REFUSED_MODELS = {
  "openai-codex:gpt-6.2-luna": "a model that Hermes does not know",
  "openai-codex:gpt-6.2-sol": "a provider whose sign-in expired",
  "openai-codex:gpt-6.2-terra": "a model change that was not confirmed",
  "custom:removed:qwen": "a model of an endpoint that Hermes no longer has",
};
const HERMES_NEVER_ASKED_MODEL = "custom:removed:qwen";

const HERMES_FAILURES = [
  ["context_overflow", "context_too_long"],
  ["model_not_found", "model_not_found"],
  ["model_entitlement", "permission"],
  ["content_policy_blocked", "content_blocked"],
  ["guardrail_blocked", "content_blocked"],
  ["data_policy_denied", "permission"],
  ["ssl_cert_verification", "network"],
  ["image_too_large", "attachment_too_large"],
  ["image_corrupt", "attachment_type_unsupported"],
  ["format_error", "invalid_request"],
  ["rate_limit", "rate_limit"],
  ["upstream_rate_limit", "rate_limit"],
  ["billing", "billing"],
  ["auth", "authentication"],
  ["server_error", "provider_unavailable"],
  ["timeout", "timeout"],
  ["incomplete_response", "empty_answer"],
  ["truncated", "turn_limit"],
  ["THROTTLED", "rate_limit"],
  ["TIMED", "timeout"],
  ["FILTERED", "content_blocked"],
  ["LARGE", "context_too_long"],
  ["PARTIAL_FAILURE", "provider_unavailable"],
  ["PLAN", "usage_limit"],
  ["CREDITS", "billing"],
  ["CREDITS_GUIDE", "billing"],
  ["CREDITS_402", "billing"],
  ["CREDITS_UNVERIFIED", "billing"],
  ["CREDITS_AFTER_TEXT", "billing"],
  ["CREDITS_LIMIT", "usage_limit"],
  ["CREDITS_THEN_LIMIT", "usage_limit"],
  ["CREDITS_THEN_LARGE", "context_too_long"],
  ["CREDITS_MENTIONED", "provider_internal_error"],
  ["SECRET", "permission"],
  ["PRIOR", "provider_internal_error"],
  ["__proto__", "provider_internal_error"],
  ["unknown", "provider_internal_error"],
] as const;

const HERMES_NOT_READY = sourceText("error.provider.acpNotReadyBeforeStart", { provider: HERMES_LABEL });
const HERMES_LOST = sourceText("error.provider.hermesConnectionLost");
const HERMES_REFUSALS = [
  { name: "STARTING", start: HERMES_NOT_READY, turn: HERMES_NOT_READY },
  { name: "DRAINING", start: HERMES_NOT_READY, turn: HERMES_NOT_READY },
  { name: "TIMED_OUT", start: HERMES_NOT_READY, turn: HERMES_LOST },
  { name: "NO_DATA", start: HERMES_NOT_READY, turn: HERMES_LOST },
  { name: "INACCESSIBLE", start: "Gateway inaccessible: authorization", turn: "Gateway inaccessible: authorization" },
  { name: "LOST_TURN", start: "Send `/discard lost-1` here", turn: "Send `/discard lost-1` here" },
] as const;

const HERMES_REPORTS_ONLY: ReadonlySet<string> = new Set([
  "THROTTLED",
  "TIMED",
  "FILTERED",
  "CREDITS",
  "CREDITS_GUIDE",
  "CREDITS_402",
  "CREDITS_UNVERIFIED",
  "CREDITS_LIMIT",
  "CREDITS_THEN_LIMIT",
]);

const HERMES_REPLY_CASES = [
  ["DENIED", "permission"],
  ["LIMIT", "rate_limit"],
  ["BILLING", "billing"],
  ["BILLING_404", "billing"],
  ["BILLING_LIMIT", "usage_limit"],
  ["BUSY", "provider_unavailable"],
  ["MODEL", "model_not_found"],
  ["QUOTED", null],
  ["FOLLOWUP", null],
  ["WITH_USAGE", null],
  ["OTHER", null],
] as const;

const BLOCK_ANSWER = "The answer is 42.";
const HERMES_REASONING_BLOCK_CASES = [
  ["STREAMED", BLOCK_ANSWER, []],
  ["SINGLE", BLOCK_ANSWER, []],
  ["UNSTREAMED", BLOCK_ANSWER, []],
  ["QUOTE", BLOCK_ANSWER, []],
  ["SUBTEXT", BLOCK_ANSWER, []],
  ["THOUGHT", BLOCK_ANSWER, ["weigh it"]],
  ["NEW_TEXT", "Checked.\n\nSomething else.", []],
  ["NOT_BLOCK", "💭 **Idea:** cache the result.\n\nThen reuse it.", []],
  ["INDENTED", "    bun install", []],
  ["BLOCK_INDENTED", "    bun install", []],
] as const;

interface HermesBlockCase {
  flavor: string;
  prompt: string;
  status: string | null;
  error: string | null;
  answers: string[];
  thoughts: string[];
}

const HERMES_LATE_REPLY = "The subagent finished. The project has 42 files.";
const HERMES_LATE_AGENTS = [
  { name: "built-in", provider: "hermes", flavor: HERMES_ACP_FLAVOR, agentName: "hermes-agent", shown: true },
  { name: "custom", provider: "acp", flavor: customAgentFlavor("hermes"), agentName: "hermes-agent", shown: true },
  { name: "wrapper", provider: "acp", flavor: customAgentFlavor("my-agent"), agentName: "hermes-agent", shown: true },
  { name: "other", provider: "acp", flavor: customAgentFlavor("my-agent"), agentName: "my-agent", shown: false },
] as const;

interface HermesLateReply {
  agent: string;
  heldAfter: Record<string, boolean>;
  lateTurns: { status: string | null; text: string }[];
  afterStop: { lateTurns: number; permission: string | null; nextReply: string; laterTurns: number } | null;
}

function watchLateTurns(client: AgentClient, threadId: string) {
  const turns: { id: string; status: string | null; text: string }[] = [];
  client.on("notification", (notification: AppServerNotification) => {
    if (getString(notification.params, "threadId") !== threadId) return;
    const turn = getRecord(notification.params, "turn");
    const id = getString(turn, "id") ?? getString(notification.params, "turnId");
    if (notification.method === "turn/started" && isRecord(notification.params) && notification.params.unprompted)
      turns.push({ id: id ?? "", status: null, text: "" });
    const late = turns.find((candidate) => candidate.id === id);
    if (!late) return;
    if (notification.method === "item/completed")
      late.text += getString(getRecord(notification.params, "item"), "text") ?? "";
    if (notification.method === "turn/completed") late.status = getString(turn, "status");
  });
  return turns;
}

async function runHermesLateReply(
  directory: string,
  workspace: string,
  agent: (typeof HERMES_LATE_AGENTS)[number],
): Promise<HermesLateReply> {
  const executable = join(directory, "bin", "hermes");
  const log = join(directory, "log.jsonl");
  await installFakeAgent(executable, "hermes-late-reply", { FAKE_LOG: log, FAKE_AGENT_NAME: agent.agentName });
  const client = new AcpAgentClient({ executable, version: "1.0.3", source: "managed" }, 20_000, {
    provider: agent.provider,
    flavor: agent.flavor,
    argv: ["acp"],
    env: {},
    label: HERMES_LABEL,
    signInMessage: "Sign in to the fake Hermes.",
  });
  try {
    client.start();
    const heldAfter: Record<string, boolean> = {};
    for (const work of ["INLINE", "COMMAND", "DELEGATE"]) {
      const thread = await startThread(client, { cwd: workspace });
      await runTurn(client, thread, { text: work, timeoutMs: 10_000 });
      heldAfter[work] = client.backgroundWorkThreads().includes(thread);
    }
    const thread = await startThread(client, { cwd: workspace });
    const lateTurns = watchLateTurns(client, thread);
    await runTurn(client, thread, { text: "LATE", timeoutMs: 10_000 });
    const result = { agent: agent.name, heldAfter, lateTurns, afterStop: null };
    if (!agent.shown) {
      await new Promise((next) => setTimeout(next, 3_000));
      return result;
    }
    const stopThread = await startThread(client, { cwd: workspace });
    const stopped = watchLateTurns(client, stopThread);
    await runTurn(client, stopThread, { text: "STOP", timeoutMs: 10_000 });
    await waitForProvider("the late turn to start", () => stopped.length === 1);
    await runCauseEffect(
      client.request("turn/interrupt", { threadId: stopThread, turnId: stopped[0]?.id }, (value) => value),
    );
    const permission = async () =>
      (await readJsonl<{ event: string; answer?: string }>(log)).find((entry) => entry.event === "permission");
    await waitForProvider("the answer of the late approval", async () => (await permission()) !== undefined);
    const turnsAfterStop = stopped.length;
    const next = await runTurn(client, stopThread, { text: "PING LATE", timeoutMs: 10_000 });
    await waitForProvider("the late turn after the next message", () => stopped.length > turnsAfterStop);
    await waitForProvider("the late turn to end", () => lateTurns[0]?.status === "completed");
    return {
      ...result,
      afterStop: {
        lateTurns: turnsAfterStop,
        permission: (await permission())?.answer ?? null,
        nextReply: next.reply,
        laterTurns: stopped.length - turnsAfterStop,
      },
    };
  } finally {
    await stopClients([client]);
  }
}

const HERMES_DELETE_PREFIXES: Readonly<Record<string, string>> = {
  "built-in": "sessions delete local-",
  custom: "--profile acp sessions delete local-",
  "custom-profile-last": "--profile work sessions delete local-",
};

const HERMES_SESSION_AGENTS: readonly {
  name: string;
  provider: "hermes" | "acp";
  flavor: AcpFlavor;
  argv: readonly string[];
  env: Readonly<Record<string, string>>;
}[] = [
  { name: "built-in", provider: "hermes", flavor: HERMES_ACP_FLAVOR, argv: ["acp"], env: {} },
  {
    name: "custom",
    provider: "acp",
    flavor: customAgentFlavor("hermes"),
    argv: ["--profile", "acp", "acp", "--yolo"],
    env: {},
  },
  {
    name: "custom-profile-last",
    provider: "acp",
    flavor: customAgentFlavor("hermes"),
    argv: ["acp", "--yolo", "--profile", "work"],
    env: {},
  },
  { name: "hermes-acp", provider: "acp", flavor: customAgentFlavor("hermes-acp"), argv: [], env: {} },
  {
    name: "deletes over ACP",
    provider: "hermes",
    flavor: HERMES_ACP_FLAVOR,
    argv: ["acp"],
    env: { FAKE_DELETES: "1" },
  },
];

interface HermesHelperSessions {
  agent: string;
  created: number;
  kept: number;
  chatKept: boolean;
  chatReply: string;
  helperReply: string;
  failedHelper: boolean;
  commands: string[];
}

async function runHermesHelperSessions(
  directory: string,
  workspace: string,
  agent: (typeof HERMES_SESSION_AGENTS)[number],
): Promise<HermesHelperSessions> {
  const executable = join(directory, "bin", "hermes");
  const log = join(directory, "log.jsonl");
  const store = join(directory, "sessions");
  await installFakeAgent(executable, "hermes-saved-sessions", { FAKE_LOG: log, FAKE_STORE: store, ...agent.env });
  const createClient = (profileGeneration: boolean) =>
    new AcpAgentClient({ executable, version: "1.0.3", source: "managed" }, 20_000, {
      provider: agent.provider,
      flavor: agent.flavor,
      argv: agent.argv,
      env: {},
      label: HERMES_LABEL,
      signInMessage: "Sign in to the fake Hermes.",
      profileGeneration,
    });
  const model: AgentModelOption = {
    provider: agent.provider,
    id: "scripted",
    name: "Scripted",
    description: "",
    supportedReasoningEfforts: [],
    defaultReasoningEffort: "medium",
    reasoningEffortConfigurable: false,
  };
  const helper = (prompt: string) => runCauseEffect(generateTextWithoutTools(createClient(true), model, prompt));
  const client = createClient(false);
  try {
    client.start();
    const chat = await startThread(client, { cwd: workspace });
    await runTurn(client, chat, { text: "hello", timeoutMs: 10_000 });
    const helperReply = await helper("OpenBot finish check.");
    await helper("OpenBot finish check. BUSY");
    const failedHelper = await helper("OpenBot finish check. FAIL").then(
      () => false,
      () => true,
    );
    const cleans = agent.name !== "hermes-acp";
    if (cleans)
      await waitForProvider(
        `the ${agent.name} agent to keep only the chat session`,
        async () => (await readdir(store)).length === 1,
        30_000,
      );
    const chatReply = (await runTurn(client, chat, { text: "again", timeoutMs: 10_000 })).reply;
    const entries = await readJsonl<{ event: string; args?: string[]; sessionId?: string }>(log);
    const kept = await readdir(store);
    return {
      agent: agent.name,
      created: entries.filter((entry) => entry.event === "created").length,
      kept: kept.length,
      chatKept: kept.includes(chat),
      chatReply,
      helperReply,
      failedHelper,
      commands: entries.flatMap((entry) => (entry.event === "command" ? [(entry.args ?? []).join(" ")] : [])),
    };
  } finally {
    await stopClients([client]);
  }
}

async function runItemsTurn(client: AgentClient, threadId: string, text: string): Promise<HermesBlockCase> {
  const items: { phase: string | null; text: string }[] = [];
  const listener = (notification: AppServerNotification) => {
    if (notification.method !== "item/completed" || getString(notification.params, "threadId") !== threadId) return;
    const item = getRecord(notification.params, "item");
    items.push({ phase: getString(item, "phase"), text: getString(item, "text") ?? "" });
  };
  client.on("notification", listener);
  try {
    const result = await runTurn(client, threadId, { text, timeoutMs: 10_000 });
    return {
      flavor: "",
      prompt: text,
      status: result.status,
      error: result.error,
      answers: items.filter((item) => item.phase === "final_answer").map((item) => item.text),
      thoughts: items.filter((item) => item.phase === "commentary").map((item) => item.text),
    };
  } finally {
    client.off("notification", listener);
  }
}

interface HermesCase {
  flavor: string;
  prompt: string;
  answerOptional: boolean;
  status: string | null;
  reply: string;
  error: string | null;
}

interface HermesUnlistedModel {
  flavor: string;
  ranOn: string[];
  sets: number;
  refusals: Record<string, string | null>;
}

interface NextStepNotes {
  kind: string;
  desktop: string[];
  phone: string[];
  notes: string[];
  checked: string[];
  history: string[];
  preview: string;
  hiddenNotes: number;
}

interface RelayPlanContinuation {
  status: string | null;
  prompts: number;
  errors: string[];
  notes: string[];
  unansweredErrors: string[];
  teammateResult: { status: string; teammateWorks: boolean; errors: string[] } | null;
  nextSteps: NextStepNotes[];
  chatAppAnswers: (string | null)[];
}

const NOTHING_CONTINUED: RelayPlanContinuation = {
  status: null,
  prompts: 0,
  errors: [],
  notes: [],
  unansweredErrors: [],
  teammateResult: null,
  nextSteps: [],
  chatAppAnswers: [],
};

interface Report {
  passed: boolean;
  cases: CaseResult[];
  hermesEmptyReply: HermesCase[];
  hermesFailures: { flavor: string; reason: string; cause: string | null }[];
  hermesRefusals: { flavor: string; name: string; start: string; turn: string | null }[];
  noWorkNotices: { flavor: string; reply: string; status: string | null; cause: string | null; error: string | null }[];
  cursorConnection: {
    name: string;
    status: string | null;
    cause: string | null;
    reply: string;
    error: string | null;
  }[];
  hermesReasoningBlocks: HermesBlockCase[];
  hermesUnlistedModels: HermesUnlistedModel[];
  hermesLateReplies: HermesLateReply[];
  hermesHelperSessions: HermesHelperSessions[];
  relayPlanContinuation: RelayPlanContinuation | null;
  cursorPlanContinuation: RelayPlanContinuation | null;
  checkedRelay: RelayPlanContinuation | null;
  antigravityStepList: RelayPlanContinuation | null;
}

const RELAY_AGENT_ID = "relay-agent";
const RELAY_MODEL = `${RELAY_AGENT_ID}/relay`;
const RELAY_REQUEST = "DISPATCH the report job";
const UNANSWERED_REQUEST = "Stay silent";
const CURSOR_VERSION = "2026.12.02-5c6ebdc";
const ANTIGRAVITY_VERSION = "1.6.1";
const SETTLED = ["completed", "failed", "interrupted", "cancelled"];

const unusedBrowserCall = () => Effect.die(new Error("Not used by this check."));
const noBrowser: AgentBrowserHost = {
  listTabs: () => [],
  toolCanUseTab: () => false,
  beginTakeover: unusedBrowserCall,
  endTakeover: () => {},
  userControlTabFor: () => null,
  awaitUserControlRelease: unusedBrowserCall,
  resolveUploadTarget: unusedBrowserCall,
  handleDynamicTool: unusedBrowserCall,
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

async function runRelayPlanContinuation(
  parent: string,
  provider: "acp" | "cursor" | "antigravity",
  model: string,
  finishCheck = false,
): Promise<RelayPlanContinuation> {
  const root = join(parent, `${provider}-relay${finishCheck ? "-check" : ""}`);
  const executable = join(root, "bin", "relay");
  const log = join(root, "relay.jsonl");
  const release = join(root, "release");
  const userData = join(root, "user-data");
  await installFakeAgent(executable, "acp-plan-relay", {
    FAKE_LOG: log,
    FAKE_RELEASE: release,
    FAKE_VERSION: provider === "antigravity" ? ANTIGRAVITY_VERSION : CURSOR_VERSION,
  });
  process.env.OPENBOT_CURSOR_PATH = executable;
  process.env.OPENBOT_ANTIGRAVITY_PATH = executable;
  process.env.GEMINI_HOME = join(root, "gemini");
  process.env.CURSOR_DATA_DIR = join(root, "cursor-data");
  const customAgents = new CustomAgentStore({ path: join(root, "agents.json"), cipher: xorCipher });
  await runCauseEffect(customAgents.load());
  await runCauseEffect(
    customAgents.save({ id: RELAY_AGENT_ID, name: "Relay", command: executable, args: [], env: [], usagePrompt: null }),
  );
  const database = new OpenBotDatabase(userData);
  const store = new AgentStore(userData, join(root, "home"), database);
  const agents = new AgentService({
    store,
    mailbox: new MailboxStore(userData, store.sharedRoot, store.database),
    browser: noBrowser,
    preferredProvider: provider,
    offProviders: AGENT_PROVIDERS.filter((other) => other !== provider),
    credentials: {
      apiKey: () => null,
      customProviders: () => [],
      mcpServers: () => [],
      customAgents: () => customAgents.configs(),
    },
    cacheExpiryCompaction: () => false,
    finishCheck,
  });
  const errors: string[] = [];
  agents.on("event", (event) => {
    if (event.type === "error") errors.push(event.message);
  });
  const idle = (agentId: string) =>
    !agents
      .listQueue(agentId)
      .deliveries.some((delivery) => ["queued", "starting", "running"].includes(delivery.status));
  const prompts = async () =>
    (await readJsonl<{ method: string; text?: string }>(log)).filter((entry) => entry.method === "session/prompt");
  try {
    await runCauseEffect(agents.initialize());
    const createAgent = async (name: string) => {
      const created = await runCauseEffect(
        agents.createAgent({
          name,
          description: "Sends work to a webhook.",
          avatarSeed: "relay",
          avatarHue: null,
          initialMessage: "ANSWER the first message",
          provider,
          model,
        }),
      );
      await waitForProvider(
        `the first turn of ${name} to end`,
        () => idle(created.id) && agents.listQueue(created.id).deliveries.length,
      );
      return created;
    };
    const readNotesTurns = async (kind: string): Promise<NextStepNotes> => {
      const reader = await createAgent(`Reader ${kind}`);
      const readerThread = store.list().find((item) => item.id === reader.id)?.threadId ?? "";
      const readerPrompts = (await prompts()).length;
      const text = `READ ${kind}`;
      await runCauseEffect(agents.sendMessage({ agentId: reader.id, text }));
      if (kind === "LATER" || kind === "STOP") {
        const turnId = await waitForProvider(
          "the reader to continue",
          async () =>
            (await prompts()).at(-1)?.text?.includes("Automatic continuation 1 of 30") &&
            database.readActiveTurnId(reader.id, readerThread),
        );
        if (kind === "STOP") await runCauseEffect(agents.interrupt(reader.id, turnId));
        else {
          await runCauseEffect(agents.sendMessage({ agentId: reader.id, text: "ANSWER this first" }));
          await writeFile(release, "");
        }
      }
      const messages = () => {
        const page = database.readConversationPage(reader.id, readerThread, { type: "latest" }, 200).messages;
        return page.slice(page.findLastIndex((message) => message.author === "user" && message.text === text) + 1);
      };
      if (finishCheck)
        await waitForProvider("the final answer", () => messages().some(({ text }) => text === "The notes say hello."));
      await waitForProvider(`the request "${text}" to settle`, () => {
        const found = agents.listQueue(reader.id).deliveries.find((item) => item.text === text);
        return found && SETTLED.includes(found.status) && idle(reader.id);
      });
      const saved = messages();
      return {
        kind,
        desktop: toAgentMessages(saved).flatMap((row) => (row.kind === "text" ? [row.body] : [])),
        phone: projectChatMessages(saved).flatMap((row) => (row.kind === "message" ? [row.body] : [])),
        notes: saved.flatMap((message) => (message.itemType === "commentary" ? [message.text] : [])),
        checked: [...new Set(saved.flatMap((message) => message.turnId ?? []))].flatMap(
          (turnId) => turnAnswerOrAnnouncement(saved, turnId, provider)?.text ?? [],
        ),
        history: database
          .readAgentHistory(reader.id, readerThread, { limit: 50, progressNotes: true })
          .messages.map((row) => row.message.text),
        preview: store.list().find((item) => item.id === reader.id)?.preview ?? "",
        hiddenNotes: (await prompts())
          .slice(readerPrompts)
          .filter((prompt) => prompt.text?.includes("Your last message does not stay in the chat")).length,
      };
    };
    const nextSteps: NextStepNotes[] = [];
    if (finishCheck) {
      for (const kind of ["NOTES", "QUOTE", "PLAN", "PRICE"]) nextSteps.push(await readNotesTurns(kind));
      return { ...NOTHING_CONTINUED, nextSteps };
    }
    if (provider === "antigravity") {
      for (const kind of ["STEPS", "OPENSTEPS", "CLOSEDSTEPS", "CLOSEDWORKEDSTEPS", "WORKEDSTEPS", "RESULTSTEPS"])
        nextSteps.push(await readNotesTurns(kind));
      return { ...NOTHING_CONTINUED, nextSteps };
    }
    const agent = await createAgent("Relay");
    const threadId = store.list().find((item) => item.id === agent.id)?.threadId;
    if (!threadId) throw new Error("The relay agent has no chat thread.");
    const promptsBefore = (await prompts()).length;
    const errorsBefore = errors.length;
    await runCauseEffect(agents.sendMessage({ agentId: agent.id, text: RELAY_REQUEST }));
    const settle = (text: string) =>
      waitForProvider(`the request "${text}" to settle`, () => {
        const found = agents.listQueue(agent.id).deliveries.find((item) => item.text === text);
        return found && SETTLED.includes(found.status) && idle(agent.id) ? found : null;
      });
    const delivery = await settle(RELAY_REQUEST);
    const shown = database.readConversationPage(agent.id, threadId, { type: "latest" }, 200).messages;
    const turnStart = shown.findLastIndex((message) => message.author === "user" && message.text === RELAY_REQUEST);
    const promptCount = (await prompts()).length - promptsBefore;
    const errorsAfterPlan = errors.length;
    await runCauseEffect(agents.sendMessage({ agentId: agent.id, text: UNANSWERED_REQUEST }));
    await settle(UNANSWERED_REQUEST);
    const unansweredErrors = errors.slice(errorsAfterPlan);
    const readTeammateResult = async () => {
      const [quick, slow] = [await createAgent("Quick"), await createAgent("Slow")];
      const errorsBeforeTeam = errors.length;
      await runCauseEffect(agents.sendMessage({ agentId: agent.id, text: `TEAM ${quick.id} ${slow.id}` }));
      const result = await waitForProvider("the turn for the first teammate result to settle", () => {
        const found = agents.listQueue(agent.id).deliveries.find((item) => item.sender.kind === "agent");
        return found && SETTLED.includes(found.status) && idle(agent.id) ? found : null;
      });
      const teammate = {
        status: result.status,
        teammateWorks: !idle(slow.id),
        errors: errors.slice(errorsBeforeTeam),
      };
      await writeFile(release, "");
      await waitForProvider("the slow teammate to end", () => idle(slow.id) && idle(agent.id));
      return teammate;
    };
    const teammateResult = provider === "cursor" ? await readTeammateResult() : null;
    if (provider === "acp")
      for (const kind of ["NOTES", "RESULT", "EMPTY", "FAIL", "STOP", "LATER"])
        nextSteps.push(await readNotesTurns(kind));
    const readMainChatLinkAnswers = async () => {
      const reader = await createAgent("Reader CHAT");
      const answers: (string | null)[] = [];
      agents.messaging.onActivity((activity) => {
        if (activity.type === "finished") answers.push(activity.answer);
      });
      const { connectionId } = agents.messaging.store.ensureConnection("telegram", "bot-e2e", "OpenBot e2e");
      const place = {
        connectionId,
        agentId: reader.id,
        platformChannelId: "chat-e2e",
        threadKey: "chat-e2e",
        isDirect: true,
        title: "Relay chat",
      };
      const { linkId } = agents.messaging.store.ensureLink(place);
      database.connection
        .prepare("UPDATE projection_messaging_threads SET thread_id = ? WHERE link_id = ?")
        .run(store.list().find((item) => item.id === reader.id)?.threadId ?? "", linkId);
      await runCauseEffect(
        agents.messaging.receive({
          ...place,
          text: "READ NOTES",
          sourcePaths: [],
          origin: { authorId: "author-e2e", authorName: "Author", platformMessageId: "message-1" },
          idempotencyKey: "messaging:chat-e2e:message-1",
        }),
      );
      await waitForProvider("the chat app to get the result", () => answers.includes("The notes say hello."));
      return answers;
    };
    const chatAppAnswers = provider === "acp" ? await readMainChatLinkAnswers() : [];
    return {
      status: delivery.status,
      prompts: promptCount,
      errors: errors.slice(errorsBefore, errorsAfterPlan),
      unansweredErrors,
      teammateResult,
      nextSteps,
      chatAppAnswers,
      notes: shown
        .slice(turnStart + 1)
        .filter(
          (message) =>
            message.itemType === PLAN_CONTINUATION_ITEM_TYPE || message.itemType === TURN_FAILURE_NOTICE_ITEM_TYPE,
        )
        .map((message) => message.text),
    };
  } finally {
    await runCauseEffect(agents.stop()).catch(() => {});
    database.close();
  }
}

const root = await mkdtemp(join(tmpdir(), "openbot-acp-flavor-e2e-"));
const report: Report = {
  passed: false,
  cases: [],
  hermesEmptyReply: [],
  hermesFailures: [],
  hermesRefusals: [],
  cursorConnection: [],
  hermesReasoningBlocks: [],
  hermesUnlistedModels: [],
  hermesLateReplies: [],
  hermesHelperSessions: [],
  noWorkNotices: [],
  relayPlanContinuation: null,
  cursorPlanContinuation: null,
  checkedRelay: null,
  antigravityStepList: null,
};
const clients: AgentClient[] = [];

try {
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  const stores: CustomAgentStore[] = [];
  const agents: {
    id: string;
    command: LoadCommand;
    loadError: LoadError;
    outcome: Outcome;
    loads: number;
    log: string;
  }[] = [];
  for (const command of LOAD_COMMANDS) {
    const executable = join(root, "bin", command);
    await installFakeAgent(executable, "session-errors");
    for (const [loadError, expected] of LOAD_ERRORS) {
      const [outcome, loads] = expectedFor(command, loadError, expected);
      const store = new CustomAgentStore({
        path: join(root, `${command}-${loadError}-agents.json`),
        cipher: xorCipher,
      });
      await runCauseEffect(store.load());
      stores.push(store);
      const agent = {
        id: `${command}-${loadError}`,
        command,
        loadError,
        outcome,
        loads,
        log: join(root, `${command}-${loadError}.jsonl`),
      };
      agents.push(agent);
      await runCauseEffect(
        store.save({
          id: agent.id,
          name: agent.id,
          command: executable,
          args: ["acp"],
          env: [
            { name: "FAKE_LOAD_ERROR", value: loadError },
            { name: "FAKE_LOG", value: agent.log },
          ],
          usagePrompt: null,
        }),
      );
    }
  }

  const driver = requireProviderDriver("acp");
  const context = {
    apiKey: () => null,
    customProviders: () => [],
    mcpServers: () => [],
    customAgents: () => stores.flatMap((store) => store.configs()),
  };
  const cli = await runCauseEffect(driver.resolveCli());
  const open = () => {
    const client = driver.createClient(cli, 20_000, context, undefined);
    clients.push(client);
    client.start();
    return client;
  };

  let client = open();
  const threads = new Map<string, string>();
  for (const agent of agents) {
    threads.set(agent.id, await startThread(client, { model: `${agent.id}/default`, cwd: workspace }));
  }
  await runCauseEffect(client.stop());
  client = open();
  const diagnostics: string[] = [];
  client.on("diagnostic", (message) => diagnostics.push(message));
  for (const agent of agents) {
    const threadId = threads.get(agent.id);
    const before = diagnostics.length;
    const resumed = await runCauseEffect(
      client.request("thread/resume", { threadId, model: `${agent.id}/default`, cwd: workspace }, (v) => v),
    ).then(
      () => null,
      (error: unknown) => error,
    );
    const requests = await readJsonl<{ method: string }>(agent.log);
    const result: CaseResult = {
      command: agent.command,
      loadError: agent.loadError,
      loads: requests.filter((request) => request.method === "session/load").length,
      outcome: resumed === null ? "restored" : isMissingProviderSessionError(resumed, "acp") ? "replaced" : "kept",
      diagnostics: diagnostics.slice(before),
    };
    report.cases.push(result);
    assert.ok(resumed === null || resumed instanceof Error, `${agent.id}: thread/resume works or fails with an error.`);
    assert.equal(result.loads, agent.loads, `${agent.id}: the new process loads the saved session ${agent.loads}x.`);
    assert.equal(result.outcome, agent.outcome, `${agent.id}: the ${agent.loadError} error.`);
    if (agent.outcome !== "kept") {
      assert.deepEqual(result.diagnostics, [], `${agent.id}: a recovered load reports no diagnostic.`);
    }
  }

  const hermes = join(root, "hermes", "bin", "hermes");
  await installFakeAgent(hermes, "hermes-empty-reply", { FAKE_LOG: join(root, "hermes.jsonl") });
  for (const command of ["/opt/hermes/bin/hermes-acp", "C:\\hermes\\bin\\hermes-acp.cmd"])
    assert.equal(customAgentFlavor(command), customAgentFlavor("hermes"), `${command} gets the custom Hermes rules.`);
  for (const entry of HERMES_FLAVORS) {
    const hermesClient = new AcpAgentClient({ executable: hermes, version: "0.23.3", source: "managed" }, 20_000, {
      provider: entry.provider,
      flavor: entry.flavor,
      argv: ["acp"],
      env: {},
      label: HERMES_LABEL,
      signInMessage: "Sign in to the fake Hermes.",
      redactValues: () => ["test-secret-value"],
    });
    clients.push(hermesClient);
    hermesClient.start();
    const threadId = await startThread(hermesClient, { cwd: workspace });
    for (const turn of HERMES_TURNS) {
      const result = await runTurn(hermesClient, threadId, {
        text: turn.prompt,
        answerOptional: turn.answerOptional,
        timeoutMs: 30_000,
      });
      report.hermesEmptyReply.push({
        flavor: entry.name,
        prompt: turn.prompt,
        answerOptional: turn.answerOptional,
        ...result,
      });
      const name = `${entry.name} Hermes, ${turn.prompt}${turn.answerOptional ? ", answer optional" : ""}`;
      assert.equal(result.status, turn.status, `${name}: the turn status.`);
      assert.equal(result.reply, turn.reply, `${name}: the Hermes empty-reply notice is not the agent's reply.`);
      assert.equal(result.error, turn.error, `${name}: the turn error.`);
    }
    let cause: string | null = null;
    let reportOnly = false;
    hermesClient.on("notification", (n) => {
      if (n.method === "item/completed" && getRecord(n.params, "item")?.failureReport === true) reportOnly = true;
      if (n.method === "error") cause = getString(n.params, "causeCode");
    });
    for (const [reason, expected] of HERMES_FAILURES) {
      cause = null;
      reportOnly = false;
      const result = await runTurn(hermesClient, threadId, { text: `FAIL:${reason}`, timeoutMs: 10_000 });
      report.hermesFailures.push({ flavor: entry.name, reason, cause });
      assert.equal(result.status, "failed", reason);
      assert.equal(cause, expected, `${entry.name} ${reason}: ${result.error}`);
      assert.equal(reportOnly, HERMES_REPORTS_ONLY.has(reason), `${entry.name} ${reason}: the reply is only a report.`);
      assert.ok(result.error);
      if (reason.startsWith("CREDITS") && expected === "billing") assert.match(result.error, /HTTP 4\d\d: /u);
      assert.doesNotMatch(result.error, /test-secret-value|admitted_turn_failed|__proto__/u);
      if (expected === "provider_internal_error")
        assert.equal(result.error, sourceText("error.provider.hermesTurnFailed"));
      else assert.notEqual(result.error, sourceText("error.provider.hermesTurnFailed"));
      if (reason === "SECRET") assert.match(result.error, /HTTP 403 \[redacted\]/u);
      if (reason === "PARTIAL_FAILURE") assert.match(result.reply, /^I checked one service\./u);
    }
    for (const [reason, expected] of HERMES_REPLY_CASES) {
      cause = null;
      const result = await runTurn(hermesClient, threadId, {
        text: `LEGACY:${reason}`,
        answerOptional: reason === "LIMIT",
        timeoutMs: 10_000,
      });
      report.hermesFailures.push({ flavor: entry.name, reason: `LEGACY:${reason}`, cause });
      assert.equal(result.status, expected ? "failed" : "completed", reason);
      assert.equal(cause, expected, reason);
      if (!expected) {
        assert.match(result.reply, /Provider said: HTTP 403/u);
        assert.equal(result.error, null);
      } else {
        assert.equal(result.reply, "", reason);
        assert.match(result.error ?? "", /HTTP [45]\d\d/u);
        assert.doesNotMatch(result.error ?? "", /test-secret-value/u);
        if (reason === "BUSY") assert.match(result.error ?? "", /\[redacted\]/u);
        if (reason === "MODEL")
          assert.equal(
            result.error,
            sourceText("error.provider.hermesProviderFailed", { detail: "HTTP 404: model 'scripted' not found" }),
          );
      }
    }
    for (const [prompt, answer, thoughts] of HERMES_REASONING_BLOCK_CASES) {
      const result = { ...(await runItemsTurn(hermesClient, threadId, `BLOCK:${prompt}`)), flavor: entry.name };
      report.hermesReasoningBlocks.push(result);
      const name = `${entry.name} Hermes, reasoning block ${prompt}`;
      assert.equal(result.status, "completed", `${name}: the turn status.`);
      assert.deepEqual(result.answers, [answer], `${name}: the reply holds only the answer.`);
      assert.deepEqual(result.thoughts, thoughts, `${name}: the thinking stays a separate step.`);
    }
    const notice = { ...(await runItemsTurn(hermesClient, threadId, "BLOCK:NOTICE")), flavor: entry.name };
    report.hermesReasoningBlocks.push(notice);
    assert.equal(notice.status, "failed", `${entry.name} Hermes, empty-reply notice after a reasoning block.`);
    assert.equal(notice.error, NO_ANSWER, `${entry.name} Hermes, empty-reply notice after a reasoning block.`);
    assert.deepEqual(notice.answers, [], `${entry.name} Hermes, the notice is not the agent's reply.`);
    const recovery = await runTurn(hermesClient, threadId, { text: "ANSWER", timeoutMs: 10_000 });
    assert.deepEqual(recovery, { status: "completed", reply: "Done.", error: null });
    for (const refusal of HERMES_REFUSALS) {
      const start = await startThread(hermesClient, { cwd: join(workspace, `REFUSE-${refusal.name}`) }).then(
        () => "started",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
      const turn = await runTurn(hermesClient, threadId, { text: `REFUSE-${refusal.name}`, timeoutMs: 10_000 });
      report.hermesRefusals.push({ flavor: entry.name, name: refusal.name, start, turn: turn.error });
      const name = `${entry.name} Hermes, ${refusal.name}`;
      assert.ok(start.includes(refusal.start), `${name} before the message: ${start}`);
      assert.ok(turn.error?.includes(refusal.turn), `${name} during the message: ${turn.error}`);
    }
    cause = null;
    const lost = await runTurn(hermesClient, threadId, { text: "FAIL:GATEWAY", timeoutMs: 10_000 });
    assert.equal(lost.error, HERMES_LOST);
    assert.equal(cause, "network");
  }

  report.hermesHelperSessions = await Promise.all(
    HERMES_SESSION_AGENTS.map((agent) =>
      runHermesHelperSessions(join(root, `hermes-sessions-${agent.name.replaceAll(" ", "-")}`), workspace, agent),
    ),
  );
  for (const [index, agent] of HERMES_SESSION_AGENTS.entries()) {
    const found = report.hermesHelperSessions[index];
    const prefix = HERMES_DELETE_PREFIXES[agent.name];
    assert.equal(found?.created, 8, `${agent.name}: one chat, three helpers and four model lists open a session.`);
    assert.ok(found.chatKept, `${agent.name}: the chat session stays.`);
    assert.equal(found.chatReply, "Done.", `${agent.name}: the chat goes on.`);
    assert.equal(found.helperReply, "Done.", `${agent.name}: the helper answers.`);
    assert.ok(found.failedHelper, `${agent.name}: the failed helper reports its failure.`);
    assert.equal(found.kept, agent.name === "hermes-acp" ? 8 : 1, `${agent.name}: the sessions that stay.`);
    assert.equal(found.commands.length, prefix ? 8 : 0, `${agent.name}: seven deletes and one repeat.`);
    assert.ok(
      found.commands.every((command) => command.startsWith(prefix ?? "none")),
      `${agent.name}: the delete uses the profile of the agent.`,
    );
  }

  for (const [argv, profile] of [
    [
      ["acp", "-p", "work"],
      ["-p", "work"],
    ],
    [["acp", "--profile=work"], ["--profile=work"]],
    [
      ["-p", "work", "-m", "scripted", "acp"],
      ["-p", "work"],
    ],
  ] as const)
    assert.deepEqual(
      customAgentFlavor("hermes").sessionDeleteCommand?.argv(argv, "local-1"),
      [...profile, "sessions", "delete", "local-1", "--yes"],
      `hermes ${argv.join(" ")}: the delete uses the profile of the agent.`,
    );

  report.hermesLateReplies = await Promise.all(
    HERMES_LATE_AGENTS.map((agent) => runHermesLateReply(join(root, `hermes-late-${agent.name}`), workspace, agent)),
  );
  for (const [index, agent] of HERMES_LATE_AGENTS.entries()) {
    const late = report.hermesLateReplies[index];
    const name = `${agent.name} agent, a reply after the turn ended`;
    assert.deepEqual(
      late?.lateTurns.map(({ status, text }) => ({ status, text })),
      agent.shown ? [{ status: "completed", text: HERMES_LATE_REPLY }] : [],
      `${name}: only the new message opens a turn.`,
    );
    assert.deepEqual(
      late?.heldAfter,
      { INLINE: false, COMMAND: agent.shown, DELEGATE: agent.shown },
      `${name}: only background work of Hermes holds the session.`,
    );
    if (!agent.shown) continue;
    assert.equal(late?.afterStop?.lateTurns, 1, `${name}: a stopped late turn does not come back.`);
    assert.match(late?.afterStop?.permission ?? "", /cancelled/u, `${name}: a stopped late turn gets no approval.`);
    assert.equal(late?.afterStop?.nextReply, "PONG", `${name}: the next reply has no text of the stopped turn.`);
    assert.equal(late?.afterStop?.laterTurns, 1, `${name}: a reply after the next message shows again.`);
  }

  for (const entry of HERMES_FLAVORS) {
    const executable = join(root, `hermes-unlisted-${entry.name}`, "bin", "hermes");
    const log = join(root, `hermes-unlisted-${entry.name}.jsonl`);
    await installFakeAgent(executable, "hermes-unlisted-model", { FAKE_LOG: log });
    const client = new AcpAgentClient({ executable, version: "0.23.5", source: "managed" }, 20_000, {
      provider: entry.provider,
      flavor: entry.flavor,
      argv: ["acp"],
      env: {},
      label: HERMES_LABEL,
      signInMessage: "Sign in to the fake Hermes.",
    });
    clients.push(client);
    client.start();
    const accepted = await startThread(client, { cwd: workspace, model: HERMES_ACCEPTED_MODEL });
    const turns = [
      await runTurn(client, accepted, { model: HERMES_ACCEPTED_MODEL, timeoutMs: 10_000 }),
      await runTurn(client, accepted, { model: HERMES_ACCEPTED_MODEL, timeoutMs: 10_000 }),
    ];
    const refusals: HermesUnlistedModel["refusals"] = {};
    for (const model of Object.keys(HERMES_REFUSED_MODELS)) {
      const refused = await startThread(client, { cwd: workspace, model });
      refusals[model] = await runTurn(client, refused, { model, timeoutMs: 10_000 }).then(
        () => null,
        (error: unknown) => String(error),
      );
    }
    const allSets = await readJsonl<{ sessionId: string; value: string }>(log);
    const sets = allSets.filter(({ sessionId }) => sessionId === accepted);
    const probeSession = allSets.find(({ sessionId }) => sessionId.endsWith("-1"))?.sessionId;
    report.hermesUnlistedModels.push({
      flavor: entry.name,
      ranOn: turns.map(({ reply }) => reply),
      sets: sets.length,
      refusals,
    });
    assert.deepEqual(
      turns.map(({ status, reply }) => ({ status, reply })),
      Array(2).fill({ status: "completed", reply: HERMES_ACCEPTED_MODEL }),
      `${entry.name} Hermes: a model that the session leaves out runs when Hermes accepts it.`,
    );
    assert.equal(sets.length, 1, `${entry.name} Hermes: the next turn does not set the same model again.`);
    assert.ok(
      !allSets.some(({ sessionId, value }) => sessionId !== probeSession && value === HERMES_NEVER_ASKED_MODEL),
      `${entry.name} Hermes: OpenBot does not ask for a model that Hermes would send to its default endpoint.`,
    );
    for (const [model, reason] of Object.entries(HERMES_REFUSED_MODELS))
      assert.equal(
        refusals[model],
        `ProviderModelNotOfferedError: ${sourceText("error.provider.acpModelNotOffered", { provider: HERMES_LABEL, model })}`,
        `${entry.name} Hermes: ${reason} keeps the clear message and can move to the backup.`,
      );
  }

  for (const flavor of NO_WORK_FLAVORS) {
    const client = new AcpAgentClient({ executable: hermes, version: "0.23.3", source: "managed" }, 20_000, {
      provider: "acp",
      flavor: customAgentFlavor(flavor),
      argv: ["acp"],
      env: {},
      label: "Custom agent",
      signInMessage: "Sign in to the fake agent.",
      redactValues: () => ["test-secret-value"],
    });
    clients.push(client);
    client.start();
    const threadId = await startThread(client, { cwd: workspace });
    let cause: string | null = null;
    client.on("notification", (n) => {
      if (n.method === "error") cause = getString(n.params, "causeCode");
    });
    if (flavor === "hermes") {
      cause = null;
      const resent = await runTurn(client, threadId, { text: `NOWORK:${RESENT_NOTICE}`, timeoutMs: 10_000 });
      report.noWorkNotices.push({ flavor, reply: RESENT_NOTICE, status: resent.status, cause, error: resent.error });
      assert.equal(resent.status, "failed", "custom hermes: a notice that is streamed and then sent again fails.");
      assert.equal(cause, "context_too_long", "custom hermes: the cause of the resent notice.");
      assert.equal(resent.error, BUDGET_NOTICE, "custom hermes: the resent notice is the turn error once.");
    }
    for (const [reply, expectedCause, expectedError] of NO_WORK_CASES) {
      cause = null;
      const result = await runTurn(client, threadId, { text: `NOWORK:${reply}`, timeoutMs: 10_000 });
      report.noWorkNotices.push({ flavor, reply, status: result.status, cause, error: result.error });
      const name = `custom ${flavor}, ${reply}`;
      assert.equal(result.status, expectedCause ? "failed" : "completed", `${name}: the turn status.`);
      assert.equal(cause, expectedCause, `${name}: the failure cause.`);
      assert.equal(result.error, expectedError, `${name}: the turn error is the provider notice.`);
      if (expectedCause) assert.equal(result.reply, "", `${name}: the notice is not the agent's reply.`);
      else assert.ok(result.reply.length > 0, `${name}: the answer stays the agent's reply.`);
    }
  }

  const cursor = join(root, "cursor", "cursor-agent");
  await installFakeAgent(cursor, "acp-plan-relay", { FAKE_LOG: join(root, "cursor.jsonl") });
  const cursorClient = new AcpAgentClient({ executable: cursor, version: CURSOR_VERSION, source: "managed" }, 20_000, {
    provider: "cursor",
    flavor: CURSOR_FAKE_FLAVOR,
    argv: ["acp"],
    env: {},
    label: "Cursor",
    signInMessage: "Sign in to the fake Cursor.",
  });
  clients.push(cursorClient);
  cursorClient.start();
  const cursorThread = await startThread(cursorClient, { cwd: workspace });
  let cursorCause: string | null = null;
  cursorClient.on("notification", (n) => {
    if (n.method === "error") cursorCause = getString(n.params, "causeCode");
  });
  for (const [name, text, lost] of CURSOR_CONNECTION_CASES) {
    cursorCause = null;
    const result = await runTurn(cursorClient, cursorThread, { text, timeoutMs: 10_000 });
    report.cursorConnection.push({ name, cause: cursorCause, ...result });
    assert.equal(result.status, lost ? "failed" : "completed", `Cursor ${name}: the turn status.`);
    assert.equal(cursorCause, lost ? "network" : null, `Cursor ${name}: the failure cause.`);
    assert.equal(result.error, lost ? CURSOR_LOST : null, `Cursor ${name}: the turn error.`);
    assert.equal(result.reply.trim(), lost ? "" : text.slice("SAY:".length), `Cursor ${name}: the agent's reply.`);
  }

  report.relayPlanContinuation = await runRelayPlanContinuation(root, "acp", RELAY_MODEL);
  report.checkedRelay = await runRelayPlanContinuation(root, "acp", RELAY_MODEL, true);
  report.cursorPlanContinuation = await runRelayPlanContinuation(root, "cursor", "relay");
  report.antigravityStepList = await runRelayPlanContinuation(root, "antigravity", "relay");
  for (const { kind, desktop, phone, preview } of report.antigravityStepList.nextSteps) {
    const laterResult = new Map([
      ["WORKEDSTEPS", "I marked OPS-12 as done."],
      ["RESULTSTEPS", "The plan was updated on 3 May."],
    ]).get(kind);
    const shown = laterResult ? ["Part 1 is ready.", laterResult] : ["The notes say hello."];
    assert.deepEqual(desktop, shown, `${kind}: the desktop chat shows the reply before the last step list.`);
    assert.deepEqual(phone, shown, `${kind}: the phone chat shows the reply before the last step list.`);
    assert.equal(preview, shown.at(-1), `${kind}: the preview shows the reply.`);
  }
  for (const [provider, plan] of [
    ["Relay", report.relayPlanContinuation],
    ["Cursor", report.cursorPlanContinuation],
  ] as const) {
    const name = `${provider} plan`;
    assert.equal(plan.status, "completed", `${name}: the request ends as completed.`);
    assert.equal(plan.prompts, 2, `${name}: the agent gets the request and one automatic continuation.`);
    assert.deepEqual(plan.errors, [], `${name}: the empty automatic continuation shows no error.`);
    assert.deepEqual(
      plan.notes,
      [sourceText("status.agent.planContinues", { current: 1, limit: 30 }), sourceText("status.agent.planStopped")],
      `${name}: the chat shows the continuation and the plan stop, with no retry warning.`,
    );
    assert.deepEqual(
      plan.unansweredErrors,
      [sourceText("error.provider.acpNoAnswer", { provider })],
      `${provider}: a user message with no answer shows the no-answer error.`,
    );
  }
  assert.deepEqual(
    report.cursorPlanContinuation.teammateResult,
    { status: "completed", teammateWorks: true, errors: [] },
    "Cursor: an empty turn for a teammate result ends quietly while another teammate still works.",
  );

  const announced = (part: number) => `The user wants the notes. Now I will check part ${part} of the file.`;
  const results = [1, 2, 3, 4].map((part) => `Part ${part} costs 42 EUR. Now I will check the next part.`);
  const checkedSteps = new Map(report.checkedRelay.nextSteps.map((found) => [found.kind, found]));
  const nextSteps = new Map(report.relayPlanContinuation.nextSteps.map((found) => [found.kind, found]));
  for (const [kind, shown, hiddenNotes] of [
    ["NOTES", ["The notes say hello."], 4],
    ["RESULT", [...results, "The notes say hello."], 0],
    ["EMPTY", [announced(5)], 4],
    ["FAIL", [announced(3)], 2],
    ["STOP", [announced(2)], 1],
    ["LATER", [announced(3), "ANSWER this first", "Done."], 1],
  ] as const) {
    const found = nextSteps.get(kind);
    assert.ok(found, `${kind}: the case ran.`);
    const rows = (texts: readonly string[]) => (kind === "LATER" ? texts.toSorted() : texts);
    assert.deepEqual(rows(found.desktop), rows(shown), `${kind}: the messages of the desktop chat.`);
    assert.deepEqual(rows(found.phone), rows(shown), `${kind}: the messages of the phone chat.`);
    assert.equal(found.hiddenNotes, hiddenNotes, `${kind}: the agent knows which messages do not stay in the chat.`);
    assert.ok(found.preview === shown.at(-1), `${kind}: the preview shows the answer.`);
  }
  const prices = [1, 2, 3, 4].map(
    (part) => `The user asked for the price of part ${part} and it is 42 EUR. Now I will check the next part.`,
  );
  for (const [kind, shown] of [
    ["NOTES", ["The notes say hello."]],
    ["QUOTE", ["The notes say hello."]],
    ["PLAN", ["The notes say hello."]],
    ["PRICE", [...prices, "The notes say hello."]],
  ] as const) {
    const found = checkedSteps.get(kind);
    assert.deepEqual(found?.desktop, shown, `${kind} with a finish check: the messages of the desktop chat.`);
    assert.deepEqual(found?.phone, shown, `${kind} with a finish check: the messages of the phone chat.`);
  }
  const announcements = [2, 3, 4, 5].map(announced);
  const kept = nextSteps.get("NOTES");
  assert.deepEqual(
    kept?.notes.filter((note) => note.startsWith("The user")),
    announcements,
    "The announcements are step notes.",
  );
  assert.deepEqual(
    kept?.checked,
    [...announcements, "The notes say hello."],
    "The finish check gets the announcements.",
  );
  assert.deepEqual(
    report.relayPlanContinuation.chatAppAnswers,
    [...announcements, "The notes say hello."],
    "A chat app linked to the main chat gets the text of each turn, and no missing answer.",
  );
  for (const note of announcements) assert.ok(kept?.history.includes(note), "The agent can read its announcements.");

  report.passed = true;
} finally {
  await stopClients(clients);
  await rm(root, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
