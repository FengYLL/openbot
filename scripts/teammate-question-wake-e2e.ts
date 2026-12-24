import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS, type AgentEvent } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { z } from "zod";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import { completeLines } from "./complete-lines";

const label = process.argv.find((argument) => argument.startsWith("--label="))?.slice("--label=".length) ?? "report";
const OUT = resolve(import.meta.dirname, "../.openbot-build/teammate-question-wake-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-question-wake-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const fakeCodex = join(root, "codex");
const fakeLog = join(root, "codex.jsonl");
const planFile = join(root, "plan.json");
const releaseFile = join(root, "released.json");

process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.OPENBOT_CODEX_PATH = fakeCodex;
mkdirSync(home, { recursive: true });

const { DashboardPagesStore } = await import("../src/backend/dashboard-pages-store");
const { DashboardPagesService } = await import("../src/main/dashboard-pages-service");
const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");
const { mcpTables } = await import("./openbot-mcp-actions-e2e");

const PERSON = { id: "local", name: "Alex" };
const MEMBER = { id: "member-remote", name: "Sam" };
const WAIT_MS = 6_000;
const listedAgents = z.object({
  agents: z.array(
    z.looseObject({ id: z.string(), status: z.string(), waitingForAgents: z.array(z.string()).optional() }),
  ),
});

const FAKE_CODEX = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.160.1\\n");
  process.exit(0);
}
const LOG = ${JSON.stringify(fakeLog)};
const PLAN = ${JSON.stringify(planFile)};
const RELEASED = ${JSON.stringify(releaseFile)};
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
const DIRECT = new Set(["ask_user", "ask_ui"]);
let buffer = "";
let threads = 0;
let turns = 0;
let calls = 0;
const waiting = new Map();
const refused = new Set();
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const log = (entry) => appendFileSync(LOG, JSON.stringify(entry) + "\\n");
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const finish = (threadId, turnId, text = "Done.") => {
  const item = { type: "agentMessage", id: "message-" + turnId, text, phase: "final_answer" };
  write({ method: "item/completed", params: { threadId, turnId, item } });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
};
const reachLimit = (threadId, turnId) => {
  const item = { type: "commandExecution", id: "command-" + turnId, command: "ls", cwd: "/", status: "completed", aggregatedOutput: "", exitCode: 0 };
  const error = { message: "You've hit your usage limit. Try again later.", codexErrorInfo: "usageLimitExceeded" };
  write({ method: "item/started", params: { threadId, turnId, item: { ...item, status: "inProgress" } } });
  write({ method: "item/completed", params: { threadId, turnId, item } });
  write({ method: "error", params: { threadId, turnId, willRetry: false, error } });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "failed", error } } });
};
const runStep = (threadId, turnId, input) => {
  const text = (input || []).map((item) => item.text || "").join("\\n");
  const step = [...text.matchAll(/STEP:([a-z0-9-]+)/g)].at(-1)?.[1];
  log({ kind: "input", threadId, turnId, step: step ?? null, text });
  const call = step ? read(PLAN)[step] : undefined;
  if (!call) return setTimeout(() => finish(threadId, turnId), 20);
  const run = () =>
    call.usageLimit ? reachLimit(threadId, turnId) : call.tool
      ? runTool(threadId, turnId, step, call, [...text.matchAll(/Message ID: (\\S+)/g)].at(-1)?.[1] ?? "none")
      : finish(threadId, turnId, call.text);
  if (!call.hold) return run();
  const poll = setInterval(() => {
    if (!read(RELEASED).includes(step)) return;
    clearInterval(poll);
    run();
  }, 20);
};
const runTool = (threadId, turnId, step, call, messageId) => {
  const args = JSON.parse(JSON.stringify(call.args).replaceAll("$MESSAGE_ID", messageId));
  const id = "tool-" + turnId + "-" + (++calls);
  waiting.set(id, { threadId, turnId, step });
  const direct = DIRECT.has(call.tool);
  write({
    id,
    method: "item/tool/call",
    params: {
      threadId,
      turnId,
      callId: "call-" + id,
      namespace: "openbot",
      tool: direct ? call.tool : "tool_call",
      arguments: direct ? args : { name: "openbot." + call.tool, arguments: args },
    },
  });
};
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read": return write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: null, secondary: null }, rateLimitsByLimitId: null } });
    case "model/list": return write({ id: message.id, result: { data: [{ model: "gpt-6-luna", displayName: "GPT-6 Luna" }] } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: config });
    case "config/batchWrite": return write({ id: message.id, result: {} });
    case "thread/start": return write({ id: message.id, result: { thread: { id: "thread-" + process.pid + "-" + (++threads), turns: [] } } });
    case "thread/resume": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "thread/unsubscribe": return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/turns/list":
    case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      const text = (params.input || []).map((item) => item.text || "").join("\\n");
      const step = [...text.matchAll(/STEP:([a-z0-9-]+)/g)].at(-1)?.[1];
      if (step && read(PLAN)[step]?.refuseStart && !refused.has(step)) {
        refused.add(step);
        log({ kind: "start", step });
        const poll = setInterval(() => {
          if (!read(RELEASED).includes(step)) return;
          clearInterval(poll);
          write({ id: message.id, error: { code: -32603, message: "failed to submit turn input: ActiveTurnNotSteerable { turn_kind: Compact }" } });
          setTimeout(() => {
            write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: "compact-" + step } } });
            write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: "compact-" + step, status: "completed" } } });
          }, 200);
        }, 20);
        return;
      }
      const turnId = "turn-" + process.pid + "-" + (++turns);
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      return runStep(params.threadId, turnId, params.input);
    }
    case "turn/steer": {
      const text = (params.input || []).map((item) => item.text || "").join("\\n");
      const step = [...text.matchAll(/STEP:([a-z0-9-]+)/g)].at(-1)?.[1];
      const refuse = () => write({ id: message.id, error: { code: -32601, message: "Method not found: turn/steer" } });
      if (!step || !read(PLAN)[step]?.holdSteer) return refuse();
      log({ kind: "steer", step });
      const poll = setInterval(() => {
        if (!read(RELEASED).includes(step)) return;
        clearInterval(poll);
        refuse();
      }, 20);
      return;
    }
    case "turn/interrupt": {
      write({ id: message.id, result: {} });
      return write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: params.turnId, status: "interrupted" } } });
    }
    default:
      return write({ id: message.id, error: { code: -32601, message: "Method not found: " + message.method } });
  }
};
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
      else if (!message.method && waiting.has(message.id)) {
        const turn = waiting.get(message.id);
        waiting.delete(message.id);
        log({ kind: "tool", step: turn.step, result: message.result ?? null, error: message.error ?? null });
        finish(turn.threadId, turn.turnId);
      }
    }
    newline = buffer.indexOf("\\n");
  }
});
`;

interface InputLog {
  kind: "input";
  step: string | null;
  text: string;
}
interface ToolLog {
  kind: "tool";
  step: string;
  result: { success: boolean; contentItems: { type: string; text: string }[] } | null;
  error: unknown;
}

interface HeldLog {
  kind: "steer" | "start";
  step: string;
}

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

async function waitFor<T>(subject: string, read: () => T | null | undefined | false, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${subject}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

function logs(): (InputLog | ToolLog | HeldLog)[] {
  try {
    return completeLines(readFileSync(fakeLog, "utf8"))
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

const toolResult = (step: string) => {
  const entry = logs().find((item): item is ToolLog => item.kind === "tool" && item.step === step);
  if (!entry) return null;
  const text = entry.result?.contentItems.map((item) => item.text).join("\n") ?? JSON.stringify(entry.error);
  return { success: entry.result?.success === true, text };
};
const stepResult = (step: string, timeoutMs?: number) =>
  waitFor(`the ${step} tool result`, () => toolResult(step), timeoutMs);
const inputsWith = (text: string) =>
  logs().filter((item): item is InputLog => item.kind === "input" && item.text.includes(text));
const stepInput = (step: string) =>
  logs().find((item): item is InputLog => item.kind === "input" && item.step === step)?.text ?? null;

interface ToolStep {
  tool: string;
  args: unknown;
  hold?: true;
  holdSteer?: true;
  refuseStart?: true;
}
const plan: Record<string, { hold: true; text?: string; usageLimit?: true } | ToolStep> = {};
const released: string[] = [];
const savePlan = () => {
  writeFileSync(planFile, JSON.stringify(plan));
  writeFileSync(releaseFile, JSON.stringify(released));
};
const release = (step: string) => {
  released.push(step);
  savePlan();
};
savePlan();

const ANSWER_LIMIT_MS = 10 * 60_000;
const answerLimits = new Set<() => void>();
const startTimer = globalThis.setTimeout;
globalThis.setTimeout = new Proxy(startTimer, {
  apply: (target, _self, input: Parameters<typeof startTimer>) => {
    const [run, delay] = input;
    if (delay === ANSWER_LIMIT_MS && typeof run === "function") answerLimits.add(() => run());
    return target(...input);
  },
});
const endAnswerLimits = () => {
  for (const run of answerLimits) run();
  answerLimits.clear();
};

const report: { label: string; checks: { scenario: string; name: string; passed: boolean; detail?: string }[] } = {
  label,
  checks: [],
};

await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });
const database = new OpenBotDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const pages = new DashboardPagesStore(join(userData, "pages.json"));
const hidden = { agentId: "" };

function createService() {
  return new AgentService({
    tables: mcpTables(store.sharedRoot),
    dashboardPages: new DashboardPagesService(pages).forAgents(),
    personCanAdminister: (personId) => personId === PERSON.id,
    store,
    mailbox,
    browser,
    preferredProvider: "codex",
    offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
    timezone: () => "UTC",
    channelRemotePerson: (personId) => personId === MEMBER.id,
    channelPersonAgentLevel: (personId, agentId) =>
      personId === MEMBER.id && agentId === hidden.agentId ? "none" : "chat",
    approvalAutomation: {
      autoApproves: () => true,
      set: () => Effect.succeed({ defaultAutoApprove: true, autoApproveOverrides: {} }),
    },
  });
}

type PromptEvent = Extract<AgentEvent, { type: "prompt" }>;
const prompts: PromptEvent[] = [];
const resolved = new Set<string | number>();
let agents = createService();
const watch = () =>
  agents.on("event", (event) => {
    if (event.type === "prompt") prompts.push(event);
    if (event.type === "agent-input-resolved") resolved.add(event.requestId);
  });
watch();

const idle = (agentId: string) =>
  waitFor("the agent to finish", () =>
    mailbox
      .listQueue(agentId)
      .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status)),
  );

async function create(name: string) {
  const agent = await runCauseEffect(
    agents.createAgent({
      name,
      description: `${name} helps with tests.`,
      avatarSeed: name.toLowerCase(),
      avatarHue: null,
      initialMessage: "Hello.",
    }),
  );
  await idle(agent.id);
  return agent;
}

const send = (agentId: string, text: string, person = PERSON) =>
  runCauseEffect(agents.sendMessage({ agentId, text }, person));
const fromAgent = (recipientId: string, senderId: string) =>
  mailbox
    .listQueue(recipientId)
    .deliveries.filter((delivery) => delivery.sender.kind === "agent" && delivery.sender.agentId === senderId);
const promptOf = (agentId: string) =>
  waitFor("the question card", () => prompts.find((prompt) => prompt.agentId === agentId));
const answerCard = (prompt: PromptEvent, answer: string) =>
  runCauseEffect(
    agents.respondToPrompt({
      requestId: prompt.requestId,
      answers: Object.fromEntries(prompt.questions.map((question) => [question.id, [answer]])),
    }),
  );
async function closeCards(agentId: string) {
  for (const prompt of prompts)
    if (prompt.agentId === agentId && !resolved.has(prompt.requestId)) await answerCard(prompt, "Red").catch(() => {});
}
async function statuses(observerId: string, step: string) {
  plan[step] = { tool: "list_agents", args: {} };
  savePlan();
  await send(observerId, `STEP:${step}`);
  const { text } = await stepResult(step);
  await idle(observerId);
  return new Map(listedAgents.parse(JSON.parse(text)).agents.map((agent) => [agent.id, agent]));
}

type Check = (name: string, passed: boolean, detail?: string) => void;
async function scenario(name: string, run: (check: Check) => Promise<void>) {
  try {
    await run((check, passed, detail) => {
      report.checks.push({ scenario: name, name: check, passed, ...(passed || !detail ? {} : { detail }) });
    });
  } catch (error) {
    report.checks.push({
      scenario: name,
      name: "The scenario ends",
      passed: false,
      detail: error instanceof Error ? error.message : String(error),
    });
  }
}

const question = (step: string, extra: { isSecret?: true; options?: undefined } = {}) => ({
  tool: "ask_user",
  args: {
    questions: [
      {
        id: "color",
        question: `Which color does the user want? STEP:${step}`,
        options: [{ label: "Blue" }, { label: "Red" }],
        ...extra,
      },
    ],
  },
});
const ask = (recipientId: string, step: string) => ({
  tool: "send_message",
  args: { recipientAgentIds: [recipientId], text: `Paint the wall. STEP:${step}` },
});
const answerTool = (answers: string[], messageId = "$MESSAGE_ID") => ({
  tool: "answer_teammate_question",
  args: { messageId, answers },
});

try {
  await runCauseEffect(agents.initialize());
  const observer = await create("Observer");

  await Promise.all([
    scenario("list_agents status", async (check) => {
      const [lead, middle, worker] = [await create("Lead1"), await create("Middle1"), await create("Worker1")];
      plan["s-lead"] = ask(middle.id, "s-middle");
      plan["s-middle"] = ask(worker.id, "s-worker");
      plan["s-worker"] = { hold: true, text: "Done. STEP:s-report" };
      savePlan();
      await send(lead.id, "STEP:s-lead");
      await waitFor("the worker's turn", () => stepInput("s-worker"));
      await waitFor("the middle turn to end", () => toolResult("s-middle"));
      await idle(middle.id);
      await waitFor("the interim text to reach the lead", () =>
        fromAgent(lead.id, middle.id).some((delivery) => delivery.status === "completed"),
      );
      await idle(lead.id);
      const during = await statuses(observer.id, "s-list-during");
      check("The worker is working", during.get(worker.id)?.status === "working", during.get(worker.id)?.status);
      check(
        "An agent that waits for its teammate is waiting, not ready",
        during.get(middle.id)?.status === "waiting",
        during.get(middle.id)?.status,
      );
      check(
        "The status names the teammate",
        JSON.stringify(during.get(middle.id)?.waitingForAgents) === JSON.stringify([worker.id]),
        JSON.stringify(during.get(middle.id)?.waitingForAgents),
      );
      check(
        "The first agent of the chain is waiting too",
        during.get(lead.id)?.status === "waiting",
        during.get(lead.id)?.status,
      );
      plan["s-report"] = {
        tool: "send_message",
        args: {
          recipientAgentIds: [lead.id],
          text: "Status: done",
          replyToMessageId: fromAgent(middle.id, lead.id)[0]?.messageId,
          expectsReply: false,
        },
      };
      savePlan();
      release("s-worker");
      await waitFor("the final result to reach the lead", () => toolResult("s-report"));
      for (const agent of [worker, middle, lead]) await idle(agent.id);
      const after = await statuses(observer.id, "s-list-after");
      check(
        "Each agent is ready after the results",
        [lead, middle, worker].every((agent) => after.get(agent.id)?.status === "ready"),
        JSON.stringify([...after.values()].map((agent) => agent.status)),
      );
    }),

    scenario("requester answers", async (check) => {
      const [lead, worker] = [await create("Lead2"), await create("Worker2")];
      plan["a-lead"] = ask(worker.id, "a-ask");
      plan["a-ask"] = question("a-answer");
      plan["a-answer"] = answerTool(["Blue"]);
      savePlan();
      const startedAt = Date.now();
      await send(lead.id, "Use blue. STEP:a-lead");
      const prompt = await promptOf(worker.id);
      const wake = await waitFor("the wake", () => stepInput("a-answer"), WAIT_MS).catch(() => null);
      check("The question wakes the requester", wake !== null);
      const result = await stepResult("a-ask", wake ? 20_000 : 100).catch(() => null);
      check("The teammate continues with no person", result?.text.includes("Blue") === true, result?.text);
      check(
        "The result says who answered",
        result?.text.includes('"answeredBy":"Lead2"') === true && result.text.includes("say that Lead2 made it"),
        result?.text,
      );
      if (result) check(`The teammate continues in under ${WAIT_MS} ms`, Date.now() - startedAt < WAIT_MS);
      check("The card closes", resolved.has(prompt.requestId));
      await closeCards(worker.id);
      await waitFor("the automatic result", () =>
        fromAgent(lead.id, worker.id).some((delivery) => delivery.replyToMessageId !== null),
      );
      await idle(lead.id);
      const { messages } = await runCauseEffect(agents.readConversation(worker.id));
      check(
        "The teammate's chat names the agent that answered",
        messages.some(({ questionPrompt }) => {
          const resolution = questionPrompt?.resolution;
          return resolution?.status === "answered" && resolution.answeredBy === "Lead2";
        }),
      );
      const card = messages.findIndex((message) => message.questionPrompt);
      const forwarded = messages.findIndex(
        ({ exchange }) => exchange?.direction === "outgoing" && exchange.replyToMessageId === null,
      );
      const sentResult = messages.findIndex(
        ({ exchange }) => exchange?.direction === "outgoing" && exchange.replyToMessageId !== null,
      );
      check(
        "The chat shows the card, then the forwarded question, then the result",
        card !== -1 && card < forwarded && forwarded < sentResult,
        `${card}, ${forwarded}, ${sentResult}`,
      );
      const page = await runCauseEffect(agents.readConversationPageFor(worker.id, PERSON.id));
      const shown = (list: readonly { id: string }[]) =>
        JSON.stringify(list.map(({ id }) => id).filter((id) => page.messages.some((message) => message.id === id)));
      check(
        "A loaded page has the order of the live chat",
        shown(page.messages) === shown(messages),
        `${shown(page.messages)} ${shown(messages)}`,
      );
      check(
        "The forwarded question belongs to the turn of the card",
        messages[card]?.turnId !== undefined && messages[card]?.turnId === messages[forwarded]?.turnId,
      );
      check(
        "A teammate's answer does not count as a person's answer",
        wake !== null && inputsWith("a person answered Worker2's question").length === 0,
      );
      check(
        "The answer is not a user message",
        messages.every((message) => message.author !== "user" || !message.text.includes("Blue")),
      );
    }),

    scenario("person answers first", async (check) => {
      const [lead, worker] = [await create("Lead3"), await create("Worker3")];
      plan["c-lead"] = ask(worker.id, "c-ask");
      plan["c-ask"] = question("c-answer");
      plan["c-answer"] = answerTool(["Blue"]);
      plan["c-busy"] = { hold: true };
      savePlan();
      await send(lead.id, "STEP:c-lead");
      await send(lead.id, "Now do another thing. STEP:c-busy");
      const prompt = await promptOf(worker.id);
      await waitFor("the lead's own turn", () => stepInput("c-busy"));
      const queued = await waitFor(
        "the queued wake",
        () => fromAgent(lead.id, worker.id).find((delivery) => delivery.status === "queued"),
        WAIT_MS,
      ).catch(() => null);
      check("The wake waits behind the person's turn", queued !== null);
      await answerCard(prompt, "Red");
      const result = await stepResult("c-ask");
      check("The person's answer reaches the teammate as before", result.text.includes("Red"), result.text);
      release("c-busy");
      await waitFor("the automatic result", () =>
        fromAgent(lead.id, worker.id).some((delivery) => delivery.replyToMessageId !== null),
      );
      await idle(lead.id);
      check("The closed question starts no turn", queued !== null && stepInput("c-answer") === null);
    }),

    scenario("person answers after the wake", async (check) => {
      const [lead, worker] = [await create("Lead9"), await create("Worker9")];
      plan["late-lead"] = ask(worker.id, "late-ask");
      plan["late-ask"] = question("late-wake");
      savePlan();
      await send(lead.id, "STEP:late-lead");
      const prompt = await promptOf(worker.id);
      const wake = await waitFor("the wake", () => stepInput("late-wake"), WAIT_MS).catch(() => null);
      await idle(lead.id);
      await answerCard(prompt, "Red");
      await waitFor("the automatic result", () =>
        fromAgent(lead.id, worker.id).some(
          (delivery) => delivery.replyToMessageId !== null && delivery.status === "completed",
        ),
      );
      const confirmations = inputsWith("a person answered Worker9's question");
      check("The question reaches the requester before the answer", wake !== null);
      check(
        "The result tells the requester that a person answered",
        confirmations.length === 1 && confirmations[0]?.text.includes('"Red"') === true,
        JSON.stringify(confirmations).slice(0, 300),
      );
    }),

    scenario("follow-up request", async (check) => {
      const [lead, worker] = [await create("Lead10"), await create("Worker10")];
      plan["f-lead"] = ask(worker.id, "f-work");
      savePlan();
      await send(lead.id, "STEP:f-lead");
      const result = await waitFor("the first result", () =>
        fromAgent(lead.id, worker.id).find(
          (delivery) => delivery.replyToMessageId !== null && delivery.status === "completed",
        ),
      );
      plan["f-again"] = {
        tool: "send_message",
        args: {
          recipientAgentIds: [worker.id],
          text: "Now paint the door. STEP:f-ask",
          replyToMessageId: result.messageId,
        },
      };
      plan["f-ask"] = question("f-answer");
      plan["f-answer"] = answerTool(["Blue"]);
      savePlan();
      await send(lead.id, "STEP:f-again");
      await promptOf(worker.id);
      const answered = await stepResult("f-ask", WAIT_MS).catch(() => null);
      check(
        "A question in follow-up work reaches the requester",
        answered?.text.includes("Blue") === true,
        answered?.text,
      );
      await closeCards(worker.id);
      await idle(worker.id);
      await idle(lead.id);
    }),

    scenario("question after a helper's reply", async (check) => {
      const [worker, helper] = [await create("Worker11"), await create("Helper11")];
      plan["h-worker"] = ask(helper.id, "h-helper");
      plan["h-helper"] = {
        tool: "send_message",
        args: { recipientAgentIds: [worker.id], text: "Done. STEP:h-ask", replyToMessageId: "$MESSAGE_ID" },
      };
      plan["h-ask"] = question("h-wake");
      savePlan();
      await send(worker.id, "STEP:h-worker");
      const prompt = await promptOf(worker.id);
      await idle(helper.id);
      check(
        "The question does not go to an agent that only helped",
        fromAgent(helper.id, worker.id).length === 1 && stepInput("h-wake") === null,
      );
      await answerCard(prompt, "Red");
      await stepResult("h-ask");
      await idle(worker.id);
    }),

    scenario("person answers during a steer", async (check) => {
      const [lead, worker, other] = [await create("Lead12"), await create("Worker12"), await create("Other12")];
      plan["d-other"] = ask(lead.id, "d-busy");
      plan["d-lead"] = ask(worker.id, "d-ask");
      plan["d-ask"] = { ...question("d-wake"), hold: true };
      plan["d-wake"] = { ...answerTool(["Blue"]), holdSteer: true };
      plan["d-busy"] = { hold: true };
      savePlan();
      await send(lead.id, "STEP:d-lead");
      await waitFor("the request", () => fromAgent(worker.id, lead.id)[0]);
      await idle(lead.id);
      await send(other.id, "STEP:d-other");
      await waitFor("the lead's own turn", () => stepInput("d-busy"));
      release("d-ask");
      const prompt = await promptOf(worker.id);
      const steered = await waitFor(
        "the steer",
        () => logs().some((entry) => entry.kind === "steer" && entry.step === "d-wake"),
        WAIT_MS,
      ).catch(() => false);
      check("The question goes into the running turn", steered);
      await answerCard(prompt, "Red");
      await stepResult("d-ask");
      release("d-wake");
      release("d-busy");
      await idle(worker.id);
      await waitFor("the automatic result", () =>
        fromAgent(lead.id, worker.id).some((delivery) => delivery.replyToMessageId !== null),
      );
      await idle(lead.id);
      await idle(other.id);
      check("A question that closed during the steer starts no turn", stepInput("d-wake") === null);
    }),

    scenario("start that goes back to the queue", async (check) => {
      const run = async (name: string, step: string, whileStarting: (prompt: PromptEvent) => Promise<void>) => {
        const [lead, worker] = [await create(`Lead${name}`), await create(`Worker${name}`)];
        plan[`${step}-lead`] = ask(worker.id, `${step}-ask`);
        plan[`${step}-ask`] = question(`${step}-wake`);
        plan[`${step}-wake`] = { ...answerTool(["Blue"]), refuseStart: true };
        savePlan();
        await send(lead.id, `STEP:${step}-lead`);
        const prompt = await promptOf(worker.id);
        const started = await waitFor(
          "the held start",
          () => logs().some((entry) => entry.kind === "start" && entry.step === `${step}-wake`),
          WAIT_MS,
        ).catch(() => false);
        await whileStarting(prompt);
        release(`${step}-wake`);
        const result = await stepResult(`${step}-ask`);
        await idle(worker.id);
        await waitFor("the automatic result", () =>
          fromAgent(lead.id, worker.id).some(
            (delivery) => delivery.replyToMessageId !== null && delivery.status === "completed",
          ),
        );
        await idle(lead.id);
        return { started, result: result.text };
      };
      const [closed, open] = await Promise.all([
        run("14", "g", (prompt) => answerCard(prompt, "Red")),
        run("15", "k", async () => {}),
      ]);
      check(
        "A question that closed during its start starts no turn",
        closed.started && closed.result.includes("Red") && stepInput("g-wake") === null,
        JSON.stringify(closed),
      );
      check(
        "An open question starts again after a refused start",
        open.started && open.result.includes("Blue"),
        JSON.stringify(open),
      );
    }),

    scenario("person-only cards", async (check) => {
      const [lead, worker] = [await create("Lead4"), await create("Worker4")];
      plan["p-lead"] = ask(worker.id, "p-ask");
      plan["p-ask"] = question("p-answer", { isSecret: true, options: undefined });
      plan["p-answer"] = answerTool(["Blue"]);
      plan["q-lead"] = ask(worker.id, "q-ask");
      plan["q-ask"] = {
        tool: "ask_ui",
        args: {
          block: { type: "confirm", title: "Delete the wall? STEP:p-answer", actions: [{ id: "ok", label: "OK" }] },
        },
      };
      savePlan();
      for (const step of ["p", "q"]) {
        const open = prompts.filter((prompt) => prompt.agentId === worker.id).length;
        await send(lead.id, `STEP:${step}-lead`);
        const prompt = await waitFor("the card", () => prompts.filter((item) => item.agentId === worker.id)[open]);
        await idle(lead.id);
        check(
          step === "p" ? "A secret question wakes no agent" : "A confirm card wakes no agent",
          fromAgent(lead.id, worker.id).every((delivery) => delivery.replyToMessageId !== null),
        );
        await answerCard(prompt, step === "p" ? "Red" : "OK");
        await stepResult(`${step}-ask`);
        await idle(worker.id);
        await idle(lead.id);
      }
    }),

    scenario("wrong agent and closed question", async (check) => {
      const [lead, worker, other] = [await create("Lead5"), await create("Worker5"), await create("Other5")];
      plan["w-lead"] = ask(worker.id, "w-ask");
      plan["w-ask"] = question("w-wake");
      savePlan();
      await send(lead.id, "STEP:w-lead");
      const prompt = await promptOf(worker.id);
      const wake = await waitFor(
        "the wake",
        () => fromAgent(lead.id, worker.id).find((delivery) => delivery.replyToMessageId === null),
        WAIT_MS,
      ).catch(() => null);
      await idle(lead.id);
      plan["w-other"] = answerTool(["Blue"], wake?.messageId ?? "none");
      plan["w-count"] = answerTool(["Blue", "Red"], wake?.messageId ?? "none");
      plan["w-late"] = answerTool(["Blue"], wake?.messageId ?? "none");
      savePlan();
      await send(other.id, "STEP:w-other");
      const foreign = await stepResult("w-other");
      check(
        "An agent that did not get the question cannot answer it",
        wake !== null && !foreign.success && !resolved.has(prompt.requestId),
        foreign.text,
      );
      await send(lead.id, "STEP:w-count");
      const count = await stepResult("w-count");
      check(
        "A wrong number of answers is refused",
        wake !== null && !count.success && !resolved.has(prompt.requestId),
        count.text,
      );
      await answerCard(prompt, "Red");
      await stepResult("w-ask");
      await idle(worker.id);
      await idle(lead.id);
      await send(lead.id, "STEP:w-late");
      const late = await stepResult("w-late");
      check("A closed question refuses a second answer", wake !== null && !late.success, late.text);
    }),

    scenario("person in the teammate's turn", async (check) => {
      const worker = await create("Worker6");
      plan["u-ask"] = question("u-wake");
      savePlan();
      await send(worker.id, "STEP:u-ask");
      const prompt = await promptOf(worker.id);
      await answerCard(prompt, "Red");
      await stepResult("u-ask");
      await idle(worker.id);
      check("A question to the person wakes no agent", stepInput("u-wake") === null);
    }),

    scenario("thread that the requester started", async (check) => {
      const [lead, worker] = [await create("Lead14"), await create("Worker14")];
      const brief = ask(worker.id, "n-ask");
      plan["n-lead"] = { ...brief, args: { ...brief.args, newThreadTitle: "Wall" } };
      plan["n-ask"] = question("n-answer");
      plan["n-answer"] = answerTool(["Blue"]);
      savePlan();
      const before = (await runCauseEffect(agents.readConversation(worker.id))).messages.length;
      await send(lead.id, "Use blue. STEP:n-lead");
      await waitFor("the wake", () => stepInput("n-answer"));
      const result = await stepResult("n-ask");
      check("The thread continues with the requester's answer", result.text.includes("Blue"), result.text);
      await waitFor("the result of the thread", () =>
        fromAgent(lead.id, worker.id).some((delivery) => delivery.replyToMessageId !== null),
      );
      await idle(lead.id);
      const own = (await runCauseEffect(agents.readConversation(worker.id))).messages.slice(before);
      check(
        "The question does not show in the teammate's own chat",
        own.length === 0,
        own.map((message) => message.text).join(" | "),
      );
    }),

    scenario("side thread", async (check) => {
      const [lead, worker] = [await create("Lead7"), await create("Worker7")];
      plan["t-lead"] = { tool: "start_task", args: { title: "Paint", brief: "Use blue. STEP:t-task" } };
      plan["t-task"] = ask(worker.id, "t-ask");
      plan["t-ask"] = question("t-answer");
      plan["t-answer"] = answerTool(["Blue"]);
      savePlan();
      await send(lead.id, "STEP:t-lead");
      const prompt = await promptOf(worker.id);
      const wake = await waitFor("the wake", () => stepInput("t-answer"), WAIT_MS).catch(() => null);
      check("The question wakes the side thread", wake !== null);
      if (wake) await stepResult("t-ask");
      const message = mailbox
        .listQueue(lead.id)
        .deliveries.find((delivery) => delivery.sender.kind === "agent" && delivery.sender.agentId === worker.id);
      check(
        "The answer closes the card",
        resolved.has(prompt.requestId),
        message ? JSON.stringify(message.status) : "no delivery",
      );
      await closeCards(worker.id);
      await idle(worker.id);
      await idle(lead.id);
    }),
  ]);

  await scenario("answer limit", async (check) => {
    const [lead, worker] = [await create("Lead13"), await create("Worker13")];
    plan["l-lead"] = ask(worker.id, "l-ask");
    plan["l-ask"] = question("l-wake");
    plan["l-busy"] = { hold: true };
    savePlan();
    await send(lead.id, "STEP:l-lead");
    await send(lead.id, "STEP:l-busy");
    await promptOf(worker.id);
    await waitFor("the lead's own turn", () => stepInput("l-busy"));
    const queued = await waitFor(
      "the queued wake",
      () => fromAgent(lead.id, worker.id).find((delivery) => delivery.status === "queued"),
      WAIT_MS,
    ).catch(() => null);
    endAnswerLimits();
    await stepResult("l-ask");
    await idle(worker.id);
    release("l-busy");
    await idle(lead.id);
    check(
      "A question whose answer limit ended starts no turn",
      queued !== null && inputsWith("STEP:l-wake").length === 0,
    );
  });

  await scenario("restart", async (check) => {
    const [lead, worker] = [await create("Lead8"), await create("Worker8")];
    plan["r-lead"] = ask(worker.id, "r-ask");
    plan["r-ask"] = question("r-wake");
    plan["r-busy"] = { hold: true };
    savePlan();
    await send(lead.id, "STEP:r-lead");
    await send(lead.id, "STEP:r-busy");
    await promptOf(worker.id);
    const queued = await waitFor(
      "the queued wake",
      () => fromAgent(lead.id, worker.id).find((delivery) => delivery.status === "queued"),
      WAIT_MS,
    ).catch(() => null);
    await runCauseEffect(agents.stop());
    release("r-busy");
    agents = createService();
    watch();
    await runCauseEffect(agents.initialize());
    await idle(lead.id);
    check("A question from before the restart starts no turn", queued !== null && stepInput("r-wake") === null);
  });

  await scenario("usage limit in the woken turn", async (check) => {
    const names = ["answer", "limit", "restart"] as const;
    const pairs = await Promise.all(
      names.map(async (name, index) => {
        const [lead, worker] = [await create(`Lead${16 + index}`), await create(`Worker${16 + index}`)];
        plan[`m-${name}-lead`] = ask(worker.id, `m-${name}-ask`);
        plan[`m-${name}-ask`] = question(`m-${name}-wake`);
        plan[`m-${name}-wake`] = { hold: true, usageLimit: true };
        return { name, lead, worker };
      }),
    );
    savePlan();
    const wakes = await Promise.all(
      pairs.map(async ({ name, lead, worker }) => {
        await send(lead.id, `STEP:m-${name}-lead`);
        const prompt = await promptOf(worker.id);
        await waitFor("the woken turn", () => stepInput(`m-${name}-wake`));
        const wake = fromAgent(lead.id, worker.id).find((delivery) => delivery.replyToMessageId === null);
        return { name, prompt, deliveryId: wake?.id ?? "none" };
      }),
    );
    for (const { name } of wakes) release(`m-${name}-wake`);
    const keepsWork = (deliveryId: string) => {
      const context = mailbox.getDelivery(deliveryId);
      return context?.delivery.status === "queued" && Boolean(context.resumeAfterUsageLimit?.workSteps);
    };
    await waitFor("the turns to go back to the queue", () => wakes.every((wake) => keepsWork(wake.deliveryId)));
    for (const { name } of wakes) delete plan[`m-${name}-wake`];
    savePlan();
    const answered = wakes.find((wake) => wake.name === "answer");
    if (answered) await answerCard(answered.prompt, "Red");
    await stepResult("m-answer-ask");
    endAnswerLimits();
    await stepResult("m-limit-ask");
    await runCauseEffect(agents.stop());
    agents = createService();
    watch();
    await runCauseEffect(agents.initialize());
    for (const { lead } of pairs) await idle(lead.id);
    const outcome = (name: (typeof names)[number]) => {
      const wake = wakes.find((item) => item.name === name);
      const status = wake && mailbox.getDelivery(wake.deliveryId)?.delivery.status;
      return { resumed: status === "completed" && inputsWith(`STEP:m-${name}-wake`).length > 1, status };
    };
    const [answer, limit, restart] = names.map(outcome);
    check("A turn with work continues after a person answers", answer?.resumed === true, answer?.status);
    check("A turn with work continues after the answer limit", limit?.resumed === true, limit?.status);
    check("A turn with work continues after a restart", restart?.resumed === true, restart?.status);
  });
} catch (error) {
  report.checks.push({
    scenario: "setup",
    name: "The service starts",
    passed: false,
    detail: error instanceof Error ? (error.stack ?? error.message) : String(error),
  });
} finally {
  await runCauseEffect(agents.stop()).catch(() => {});
  database.close();
  mkdirSync(OUT, { recursive: true });
  const file = join(OUT, `${label}.json`);
  writeFileSync(file, `${JSON.stringify({ ...report, inputs: logs() }, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  const failed = report.checks.filter((check) => !check.passed);
  for (const check of report.checks)
    process.stdout.write(
      `${check.passed ? "pass" : "FAIL"} | ${check.scenario} | ${check.name}${check.detail ? ` | ${check.detail.slice(0, 300)}` : ""}\n`,
    );
  process.stdout.write(`${report.checks.length - failed.length}/${report.checks.length} ${file}\n`);
  process.exitCode = failed.length > 0 ? 1 : 0;
}
