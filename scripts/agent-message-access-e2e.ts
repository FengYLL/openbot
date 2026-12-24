import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { serializeChatTagReference } from "@openbot/contracts/chat-tag-references";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  AGENT_PROVIDERS,
  AGENT_RUNTIME_TEXT_LIMIT,
  CONVERSATION_SNAPSHOT_MESSAGE_LIMIT,
  type ConversationMessage,
  latestTurnAnswer,
} from "@openbot/contracts/ipc";
import { markdownPreviewText } from "@openbot/contracts/markdown-preview-text";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { z } from "zod";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import { completeLines } from "./complete-lines";

const OUT = resolve(import.meta.dirname, "../.openbot-build/agent-message-access-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-message-access-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const fakeCodex = join(root, "codex");
const fakeLog = join(root, "codex.jsonl");
const planFile = join(root, "plan.json");
const releasePrefix = join(root, "release-");

process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.OPENBOT_CODEX_PATH = fakeCodex;
mkdirSync(home, { recursive: true });

const { DashboardPagesStore } = await import("../src/backend/dashboard-pages-store");
const { DashboardPagesService } = await import("../src/main/dashboard-pages-service");
const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { AgentThreadStore } = await import("../src/backend/agent-threads/agent-thread-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");

const { GAME_STUDIO_PROMPT } = await import("../src/renderer/src/features/game-studio/game-studio-prompt");

const PERSON = { id: "local", name: "Alex" };
const listedAgents = z.object({ agents: z.array(z.object({ id: z.string() })) });
const MEMBER = { id: "member-remote", name: "Sam" };

const FAKE_CODEX = `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync } = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.160.1\\n");
  process.exit(0);
}
const LOG = ${JSON.stringify(fakeLog)};
const PLAN = ${JSON.stringify(planFile)};
const RELEASE = ${JSON.stringify(releasePrefix)};
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
let buffer = "";
let threads = 0;
let turns = 0;
const waiting = new Map();
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const finish = (threadId, turnId, text = "Done.") => {
  const item = { type: "agentMessage", id: "message-" + turnId, text, phase: "final_answer" };
  write({ method: "item/completed", params: { threadId, turnId, item } });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
};
const whenReleased = (step, run) => {
  if (existsSync(RELEASE + step)) return run();
  setTimeout(() => whenReleased(step, run), 10);
};
const callTool = (threadId, turnId, step) => {
  const call = step ? JSON.parse(readFileSync(PLAN, "utf8"))[step] : undefined;
  if (!call) return setTimeout(() => finish(threadId, turnId), 20);
  const id = "tool-" + turnId;
  waiting.set(id, { threadId, turnId, step });
  return write({
    id,
    method: "item/tool/call",
    params: {
      threadId,
      turnId,
      callId: "call-" + turnId,
      namespace: "openbot",
      tool: "tool_call",
      arguments: { name: "openbot." + call.tool, arguments: call.args },
    },
  });
};
let limited = false;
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
      const turnId = "turn-" + process.pid + "-" + (++turns);
      const text = (params.input || []).map((item) => item.text || "").join("\\n");
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      const step = [...text.matchAll(/STEP:([a-z0-9-]+)/g)].at(-1)?.[1];
      if (step === "mcp-wait") return;
      if (step === "reads-two-parts") {
        write({ method: "item/completed", params: { threadId: params.threadId, turnId, item: { type: "agentMessage", id: "part-" + turnId, text: "First part.", phase: "final_answer" } } });
        return whenReleased(step, () => finish(params.threadId, turnId));
      }
      if (step === "reads-background") {
        finish(params.threadId, turnId, "The build started.");
        return whenReleased(step, () => {
          const ownTurnId = "turn-" + process.pid + "-" + (++turns);
          write({ method: "turn/started", params: { threadId: params.threadId, unprompted: true, turn: { id: ownTurnId } } });
          finish(params.threadId, ownTurnId, "The build is complete.");
        });
      }
      if (step?.startsWith("held-")) return whenReleased(step, () => finish(params.threadId, turnId, "Result of " + step));
      if (step === "reads-found") return finish(params.threadId, turnId, "STEP:reads-report");
      if (step === "reads-released") return whenReleased(step, () => finish(params.threadId, turnId));
      if (step === "reads-limited" && !limited) {
        limited = true;
        const error = { message: "You've hit your usage limit. Try again later.", codexErrorInfo: "usageLimitExceeded" };
        write({ method: "item/completed", params: { threadId: params.threadId, turnId, item: { type: "agentMessage", id: "part-" + turnId, text: "Part before the limit.", phase: "final_answer" } } });
        write({ method: "error", params: { threadId: params.threadId, turnId, error, willRetry: false } });
        return write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status: "failed", error } } });
      }
      if (step === "mcp-redact") return finish(params.threadId, turnId, "Result: mcp-test-private-value");
      if (step === "quiet-preview") return finish(params.threadId, turnId, "[[no-update]]");
      if (step === "fail-preview") {
        return write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status: "failed", error: { message: "Test failure" } } } });
      }
      if (step?.startsWith("studio-")) {
        finish(params.threadId, turnId, "The helpers started.");
        return whenReleased(step, () => {
          const ownTurnId = "turn-" + process.pid + "-" + (++turns);
          const continues = step.startsWith("studio-unknown") ? [] : [turnId];
          write({ method: "turn/started", params: { threadId: params.threadId, unprompted: true, continues, turn: { id: ownTurnId } } });
          callTool(params.threadId, ownTurnId, step);
        });
      }
      return callTool(params.threadId, turnId, step);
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
        appendFileSync(LOG, JSON.stringify({ step: turn.step, result: message.result ?? null, error: message.error ?? null }) + "\\n");
        finish(turn.threadId, turn.turnId);
      }
    }
    newline = buffer.indexOf("\\n");
  }
});
`;

interface ToolLog {
  step: string;
  result: { success: boolean; contentItems: { type: string; text: string }[] } | null;
  error: unknown;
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

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

function toolLogs(): ToolLog[] {
  let text = "";
  try {
    text = readFileSync(fakeLog, "utf8");
  } catch {
    return [];
  }
  return completeLines(text)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

const report: {
  calls: { step: string; success: boolean; text: string }[];
  checks: { name: string; passed: boolean }[];
  passed: boolean;
  error?: string;
} = { calls: [], checks: [], passed: false };

function pass(name: string, condition: boolean, detail?: string) {
  report.checks.push({ name, passed: condition });
  assert.ok(condition, detail ? `${name}: ${detail}` : name);
}

async function stepResult(step: string) {
  const entry = await waitFor(`the ${step} tool result`, () =>
    toolLogs().find((item) => item.step === step && (!step.startsWith("mcp-") || item.result !== null)),
  );
  const text = entry.result?.contentItems.map((item) => item.text).join("\n") ?? JSON.stringify(entry.error);
  const result = { step, success: entry.result?.success === true, text };
  report.calls.push(result);
  return result;
}

await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });
const database = new OpenBotDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const hidden: { agentId: string | null } = { agentId: null };
const pages = new DashboardPagesStore(join(userData, "pages.json"));
const dashboard = new DashboardPagesService(pages);
let autoApprove = true;
const { actionFixture, mcpTables } = await import("./openbot-mcp-actions-e2e");
const tables = mcpTables(store.sharedRoot);
const agents = new AgentService({
  tables,
  dashboardPages: dashboard.forAgents(),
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
    autoApproves: () => autoApprove,
    set: () => Effect.succeed({ defaultAutoApprove: true, autoApproveOverrides: {} }),
  },
});

const approvals: { requestId: string | number; reason: string | null }[] = [];
agents.on("event", (event) => {
  if (event.type === "approval") approvals.push({ requestId: event.approval.requestId, reason: event.approval.reason });
});

function idle(agentId: string) {
  return waitFor("the agent to finish", () =>
    agents
      .listQueue(agentId)
      .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status)),
  );
}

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

async function checkPreviewOutsideSnapshot() {
  const { id: agentId } = await runCauseEffect(
    store.createAgent({ name: "Reporter", description: "Writes reports.", avatarSeed: "reporter", avatarHue: null }),
  );
  const threadId = store.ensureThreadIdNow(agentId);
  const request = "Check the last two reports.";
  const answer = "Both reports are complete.";
  const count = CONVERSATION_SNAPSHOT_MESSAGE_LIMIT * 2;
  const message = (index: number, author: ConversationMessage["author"], text: string): ConversationMessage => ({
    id: `report-${index}`,
    author,
    text,
    createdAt: new Date(index * 1000).toISOString(),
    status: "completed",
  });
  const marker = message(count + 1, "assistant", "[[no-update]]");
  const reply = message(count + 2, "assistant", answer);
  database.persistConversationChanges({
    agentId,
    threadId,
    activeTurnId: null,
    changedMessages: [
      message(0, "user", request),
      ...Array.from({ length: count }, (_, index) => ({
        ...message(index + 1, "assistant", "Checking the report."),
        itemType: "commentary",
      })),
      marker,
      reply,
    ],
    eventType: "conversation.updated",
  });
  await runCauseEffect(store.updatePreview(agentId, answer));
  const recent = database.readConversationPage(
    agentId,
    threadId,
    { type: "latest" },
    CONVERSATION_SNAPSHOT_MESSAGE_LIMIT,
  );
  assert.ok(recent.pageInfo.hasOlder && recent.messages.every((item) => item.text !== request));
  assert.ok(recent.messages.some((item) => item.id === marker.id));
  await Effect.runPromise(
    agents.deleteConversationMessage({ agentId, messageId: reply.id }, { memberId: null, deleteAny: true }),
  );
  pass(
    "A request outside the recent chat pages replaces the deleted reply and skips a saved quiet marker",
    database.listAgents().find((agent) => agent.id === agentId)?.preview === request &&
      store.get(agentId)?.preview === request,
  );
}

async function checkLongReplyPreviews() {
  const newAgent = (name: string) =>
    runCauseEffect(
      store.createAgent({ name, description: "Writes long replies.", avatarSeed: name.toLowerCase(), avatarHue: null }),
    );
  const { id: agentId } = await newAgent("Writer");
  const editor = await newAgent("Editor");
  const threadId = store.ensureThreadIdNow(agentId);
  const saved = () => database.listAgents().find((agent) => agent.id === agentId)?.preview ?? "";
  const shown = async (reply: string) => {
    await runCauseEffect(store.updatePreview(agentId, reply));
    assert.ok(saved().length <= AGENT_RUNTIME_TEXT_LIMIT);
    return markdownPreviewText(saved());
  };
  const path = "C:\\Users\\someone\\OpenBot\\Agents\\writer\\workspace\\projects\\website\\docs\\AGENTS.md";
  const intro =
    "I updated the instructions so the agent runs the checks before each commit and says which check failed.";
  const link = `[AGENTS.md](${path})`;
  const arabic = "حدّثت تعليمات الوكيل حتى يشغّل كل الفحوصات قبل كل حفظ ويذكر الفحص الذي فشل. راجع الملف الجديد";
  pass(
    "A long reply shows its link, code and bold text without Markdown",
    (await shown(`${intro} See ${link} for the rule, then run \`bun test\`.`)) ===
      `${intro} See AGENTS.md for the rule, then run bun test.` &&
      (await shown(`${arabic} ${link} من فضلك.`)) === `${arabic} AGENTS.md من فضلك.` &&
      (await shown(`${intro} ${intro.slice(0, 60)} **${intro}**`)) ===
        `${intro} ${intro.slice(0, 60)} ${intro}`.slice(0, 180) &&
      (await shown(`See [the page](https://example.com/${"a".repeat(1_200)}) and approve it.`)) ===
        "See the page and approve it.",
  );
  const literal = "Use `<Button>`, `__init__`, `**/*.ts`, `[a](b)` and `$a$ $b$` with https://example.com/a_b_c now.";
  const literalText = literal.replaceAll("`", "");
  pass(
    "Code in a long reply keeps its characters",
    (await shown(`${literal} ${link} is ready.`)) === `${literalText} AGENTS.md is ready.` &&
      (await shown(
        `Use \`https://example.com/users/<id>\`, \`https://*.example.com/*\` and \`www.<name>.com\`. ${intro} ${link}`,
      )) ===
        `Use https://example.com/users/<id>, https://*.example.com/* and www.<name>.com. ${intro} ${link}`.slice(
          0,
          180,
        ) &&
      (await shown(`\`1. one\` is the first line. ${intro} ${link}`)) ===
        `1. one is the first line. ${intro} AGENTS.md`,
  );
  await shown(literal);
  pass("A short reply is saved as written", saved() === literal);
  await shown(`![The new page](https://example.com/${"a".repeat(200)}.png)`);
  pass("A reply with only an image shows the image name", saved() === "The new page");

  const tag = serializeChatTagReference("agent", editor.name, editor.id);
  const message = (index: number, text: string): ConversationMessage => ({
    id: `long-reply-${index}`,
    author: "assistant",
    text,
    createdAt: new Date(index * 1000).toISOString(),
    status: "completed",
  });
  const long = message(1, `${tag} ran all the checks. See ${link} for the rule.`);
  const later = message(2, "The work is complete.");
  database.persistConversationChanges({
    agentId,
    threadId,
    activeTurnId: null,
    changedMessages: [long, later],
    eventType: "conversation.updated",
  });
  const saveAsOlderVersion = (text: string) => runCauseEffect(store.updatePreview(agentId, text.slice(0, 180)));
  await saveAsOlderVersion(long.text);
  assert.ok(saved().includes("[AGENTS.md]("));
  await runCauseEffect(agents.updateAgent({ agentId: editor.id, name: "Checker" }));
  pass(
    "A rename updates a preview from an older version",
    markdownPreviewText(saved()) === "@Checker ran all the checks. See AGENTS.md for the rule.",
  );
  await saveAsOlderVersion(long.text.replace(editor.name, "Checker"));
  await Effect.runPromise(
    agents.deleteConversationMessage({ agentId, messageId: long.id }, { memberId: null, deleteAny: true }),
  );
  pass("A deleted message removes its preview from an older version", saved() === later.text);
}

async function checkDeletedPreviews() {
  const { id: agentId } = await create("Preview");
  const mentioned = await create("Mentioned");
  const tag = serializeChatTagReference("agent", mentioned.name, mentioned.id);
  const request = `Ask ${tag} to check the latest release. ${"Review the notes. ".repeat(11).trim()}`;
  await runCauseEffect(agents.sendMessage({ agentId, text: request }, PERSON));
  await idle(agentId);
  const { messages, threadId } = await runCauseEffect(agents.readConversation(agentId));
  const first = messages.find((message) => message.text === "Hello.");
  const last = messages.findLast((message) => message.author === "assistant" && message.text === "Done.");
  const current = messages.find((message) => message.text === request);
  assert.ok(first && last && current);
  const preview = () => database.listAgents().find((agent) => agent.id === agentId);
  const remove = (messageId: string) =>
    Effect.runPromise(agents.deleteConversationMessage({ agentId, messageId }, { memberId: null, deleteAny: true }));
  const time = preview()?.updatedAt;
  await remove(first.id);
  pass("Deleting an older request keeps the latest reply in the sidebar", preview()?.preview === last.text);
  await remove(last.id);
  const shortened = preview()?.preview;
  pass(
    "The previous request replaces a deleted reply",
    !!shortened && shortened.startsWith("Ask @Mentioned") && shortened.length < request.length,
  );
  const saved = () => database.readConversationMessages(agentId, threadId, [current.id]).length === 1;
  database.connection.exec(`
    CREATE TEMP TRIGGER reject_preview BEFORE INSERT ON orchestration_events
    WHEN NEW.event_type = 'agent.preview-updated'
    BEGIN SELECT RAISE(ABORT, 'Test preview write failure'); END
  `);
  try {
    await assert.rejects(remove(current.id));
    const retained = await runCauseEffect(agents.readConversation(agentId));
    pass(
      "A failed preview write keeps the message, delivery and preview",
      saved() &&
        retained.messages.some((item) => item.id === current.id) &&
        !!mailbox.getDelivery(current.id) &&
        preview()?.preview === shortened &&
        store.get(agentId)?.preview === shortened,
    );
  } finally {
    database.connection.exec("DROP TRIGGER reject_preview");
  }
  await runCauseEffect(store.updateAgent({ agentId: mentioned.id, name: "Renamed" }));
  await remove(current.id);
  pass(
    "Deleting a long request removes its shortened preview after a rename",
    !saved() && !mailbox.getDelivery(current.id) && preview()?.preview === "Done.",
  );
  pass("Removing a message keeps the chat time", preview()?.updatedAt === time);
  const previous = messages.find(
    (message) => message.author === "assistant" && message.id !== last.id && message.text === "Done.",
  );
  assert.ok(previous);
  await remove(previous.id);
  pass("An empty chat keeps no deleted preview", preview()?.preview === "");
  const repeat = "STEP:fail-preview";
  const send = async (text: string) => {
    await runCauseEffect(agents.sendMessage({ agentId, text }, PERSON));
    await idle(agentId);
  };
  await send(repeat);
  await send("Check the old result.");
  await send(repeat);
  const history = await runCauseEffect(agents.readConversation(agentId));
  const attempts = history.messages.filter((item) => item.text === repeat);
  assert.ok(attempts[0] && attempts[1]?.status === "failed" && preview()?.preview === repeat);
  await remove(attempts[0].id);
  pass("A repeated request that failed keeps its preview", preview()?.preview === repeat);
  const routine = agents.createRoutine({
    agentId,
    name: "Check for updates",
    instruction: "STEP:quiet-preview",
    active: false,
    timezone: "UTC",
    schedule: { kind: "daily", time: "09:00" },
  });
  const run = await runCauseEffect(agents.testRoutine({ agentId, routineId: routine.id }));
  const deliveryId = run.deliveryId;
  assert.ok(deliveryId);
  const status = await waitFor("the quiet routine to finish", () => {
    const state = mailbox.getDelivery(deliveryId)?.delivery.status;
    return state === "completed" || state === "failed" || state === "interrupted" ? state : null;
  });
  assert.equal(status, "completed");
  assert.equal(preview()?.preview, repeat);
  await send("STEP:fail-preview after a quiet routine");
  const after = await runCauseEffect(agents.readConversation(agentId));
  const recent = after.messages.find((item) => item.text === "STEP:fail-preview after a quiet routine");
  assert.ok(recent && recent.status === "failed");
  assert.ok(after.messages.every((item) => item.text !== "[[no-update]]"));
  await remove(recent.id);
  pass("A quiet routine marker stays out of the preview", preview()?.preview === repeat);
}

interface TeammateMessage {
  recipientAgentIds?: string[];
  text: string;
  newThreadTitle?: string;
  replyToMessageId?: string;
  expectsReply?: boolean;
}

async function checkTeammateThreads() {
  const lead = await create("Lead");
  const worker = await create("Builder");
  const spare = await create("Spare");
  const addStep = (step: string, args: TeammateMessage) =>
    writeFileSync(
      planFile,
      JSON.stringify({ ...JSON.parse(readFileSync(planFile, "utf8")), [step]: { tool: "send_message", args } }),
    );
  const ask = async (step: string, args: TeammateMessage) => {
    addStep(step, { recipientAgentIds: [worker.id], ...args });
    await runCauseEffect(agents.sendMessage({ agentId: lead.id, text: `STEP:${step}` }, PERSON));
    return stepResult(step);
  };
  const release = (step: string) => writeFileSync(`${releasePrefix}${step}`, "");
  const threads = () => agents.listTasks(worker.id).tasks.filter((task) => task.state !== "closed");
  const chat = (agentId: string) => runCauseEffect(agents.readConversation(agentId));
  const thread = (taskId: string) => agents.readTask(worker.id, taskId);
  const resultOf = async (text: string) => {
    let found: ConversationMessage | undefined;
    await waitFor(`the ${text} result`, () => {
      const messageId = mailbox
        .conversationMessages(lead.id)
        .find((message) => message.exchange?.direction === "incoming" && message.text.includes(text));
      found = messageId;
      return messageId;
    });
    await idle(lead.id);
    assert.ok(found?.exchange);
    return found.exchange;
  };

  const before = (await chat(worker.id)).messages.length;
  const pricing = await ask("thread-pricing", { text: "STEP:held-pricing", newThreadTitle: "Competitor pricing" });
  const sources = await ask("thread-sources", { text: "STEP:held-sources", newThreadTitle: "Launch sources" });
  pass("An agent can start threads in a teammate", pricing.success && sources.success, pricing.text);
  await waitFor("both threads to run", () => threads().filter((task) => task.state === "running").length === 2);
  pass(
    "The threads have the given titles and name the agent that started them",
    threads()
      .map((task) => `${task.title}:${task.startedByAgentId === lead.id}`)
      .sort()
      .join() === "Competitor pricing:true,Launch sources:true",
  );
  await runCauseEffect(agents.sendMessage({ agentId: worker.id, text: "Are you free?" }, PERSON));
  await waitFor("the teammate's own chat to answer", () =>
    mailbox.conversationMessages(worker.id).some((message) => message.text === "Are you free?" && message.turnId),
  );
  await waitFor("the teammate's own chat to end", () =>
    agents
      .listQueue(worker.id)
      .deliveries.every((delivery) => delivery.text !== "Are you free?" || delivery.status === "completed"),
  );
  pass(
    "The teammate's own chat answers while both threads run",
    threads().filter((task) => task.state === "running").length === 2,
  );
  const sent = (await chat(lead.id)).messages.flatMap(({ exchange }) =>
    exchange?.direction === "outgoing" ? [exchange.recipientThread?.title] : [],
  );
  pass("The sender's chat names each thread", sent.join() === "Competitor pricing,Launch sources", sent.join());

  release("held-pricing");
  const pricingResult = await resultOf("Result of held-pricing");
  pass(
    "One result comes back while the other thread still runs",
    threads().some((task) => task.state === "running"),
  );
  release("held-sources");
  await resultOf("Result of held-sources");
  await idle(worker.id);
  const own = (await chat(worker.id)).messages;
  pass(
    "The teammate's own chat has no brief, result or task report of the threads",
    own.length === before + 2 && own.every((message) => !message.text.includes("held-")),
    own.map((message) => message.text).join(" | "),
  );

  const unread = () => agents.listTaskReads(worker.id, PERSON.id).reduce((sum, read) => sum + read.unreadCount, 0);
  await waitFor("the threads to be read", () => unread() === 0);
  pass("Threads that work for a teammate leave no unread badge", unread() === 0);
  const pricingThread = threads().find((task) => task.title === "Competitor pricing");
  assert.ok(pricingThread);
  const followUp = await ask("thread-follow-up", {
    text: "Add the yearly prices.",
    replyToMessageId: pricingResult.messageId,
  });
  pass("A follow-up on a result is accepted", followUp.success, followUp.text);
  await waitFor("the follow-up result", () =>
    mailbox
      .conversationMessages(lead.id)
      .some((message) => message.exchange?.direction === "incoming" && message.text === "Done."),
  );
  pass(
    "The follow-up continues the same thread",
    threads().length === 2 &&
      thread(pricingThread.id).messages.some((message) => message.text === "Add the yearly prices."),
  );

  await idle(worker.id);
  await runCauseEffect(agents.closeTask({ agentId: worker.id, taskId: pricingThread.id }));
  await ask("thread-reopen", { text: "Add the free plans.", replyToMessageId: pricingResult.messageId });
  await waitFor("the archived thread to open again", () => threads().some((task) => task.id === pricingThread.id));
  await idle(worker.id);
  pass(
    "A follow-up opens an archived thread again",
    thread(pricingThread.id).messages.some((message) => message.text === "Add the free plans."),
  );

  await ask("thread-stopped", { text: "STEP:held-stopped", newThreadTitle: "Stopped" });
  const stoppedThread = await waitFor("the thread to run", () =>
    threads().find((task) => task.title === "Stopped" && task.activeTurnId),
  );
  await runCauseEffect(agents.stopTask({ agentId: worker.id, taskId: stoppedThread.id }));
  await resultOf("the user selected Stop for this work");
  pass("The agent that sent the work learns that the user stopped its thread", true);
  await runCauseEffect(agents.closeTask({ agentId: worker.id, taskId: stoppedThread.id }));

  const group = await ask("thread-group", {
    recipientAgentIds: [worker.id, spare.id],
    text: "Read this.",
    newThreadTitle: "Group",
  });
  const both = await ask("thread-both", {
    text: "Read this.",
    newThreadTitle: "Both",
    replyToMessageId: pricingResult.messageId,
  });
  const silent = await ask("thread-silent", { text: "Read this.", newThreadTitle: "Silent", expectsReply: false });
  pass(
    "A new thread takes one recipient, no reply reference, and work that expects a result",
    !group.success && !both.success && !silent.success && threads().length === 2,
    `${group.text} ${both.text} ${silent.text}`,
  );

  for (let index = 0; index < 8; index += 1)
    await ask(`thread-fill-${index}`, { text: `STEP:held-fill-${index}`, newThreadTitle: `Fill ${index}` });
  const count = threads().length;
  const refused = await ask("thread-ninth", { text: "STEP:held-ninth", newThreadTitle: "Ninth" });
  pass(
    "A ninth unfinished thread is refused, sends nothing and leaves no thread",
    !refused.success &&
      threads().length === count &&
      !mailbox.conversationMessages(lead.id).some((message) => message.text === "STEP:held-ninth"),
    refused.text,
  );
  const lateFollowUp = await ask("thread-late", {
    text: "One more thing.",
    replyToMessageId: pricingResult.messageId,
  });
  pass(
    "A follow-up over the limit is refused and does not go to the teammate's own chat",
    !lateFollowUp.success &&
      !mailbox.conversationMessages(lead.id).some((message) => message.text === "One more thing."),
    lateFollowUp.text,
  );
  const waiting = threads().filter((task) => task.state === "queued");
  const [archived, deleted, stopped, cancelled] = waiting;
  assert.ok(archived && deleted && stopped && cancelled, "The thread limit holds at least four threads.");
  const [queued] = cancelled.queuedMessages;
  assert.ok(queued);
  const ownBefore = (await chat(worker.id)).messages.length;
  await runCauseEffect(agents.closeTask({ agentId: worker.id, taskId: archived.id }));
  await runCauseEffect(agents.deleteTask({ agentId: worker.id, taskId: deleted.id }));
  await runCauseEffect(agents.stopTask({ agentId: worker.id, taskId: stopped.id }));
  await runCauseEffect(agents.cancelQueuedMessage(worker.id, queued.deliveryId));
  const stopNotes = () =>
    mailbox
      .conversationMessages(lead.id)
      .filter((message) => message.text.includes("the user selected Stop for this work")).length;
  await waitFor("the sender to learn of each ended request", () => stopNotes() === 5);
  const running = threads().find((task) => task.state === "running");
  assert.ok(running);
  await runCauseEffect(agents.closeTask({ agentId: worker.id, taskId: running.id }));
  await waitFor("the sender to learn of the archived running thread", () => stopNotes() === 6);
  for (let index = 0; index < 8; index += 1) release(`held-fill-${index}`);
  await idle(worker.id);
  await idle(lead.id);
  pass(
    "A waiting request does not run after its thread is archived, deleted or stopped",
    (await chat(worker.id)).messages.length === ownBefore &&
      [archived, deleted, stopped, cancelled, running].every(
        (task) =>
          !mailbox
            .conversationMessages(lead.id)
            .some((message) => message.text === `Result of held-fill-${task.title.split(" ").at(-1)}`),
      ),
  );

  await ask("thread-chatty", { text: "STEP:held-chatty", newThreadTitle: "Chatty" });
  const chatty = await waitFor("the chatty thread to run", () =>
    threads().find((task) => task.title === "Chatty" && task.activeTurnId),
  );
  const brief = mailbox
    .conversationMessages(lead.id)
    .find(({ exchange }) => exchange?.recipientThread?.taskId === chatty.id)?.exchange;
  assert.ok(brief);
  const early = await runCauseEffect(
    mailbox.enqueue({
      sender: { kind: "agent", agentId: worker.id },
      senderTaskId: chatty.id,
      recipientAgentIds: [lead.id],
      text: "Early result.",
      replyToMessageId: brief.messageId,
      idempotencyKey: "early-result",
    }),
  );
  await ask("thread-chatty-more", { text: "STEP:held-more", replyToMessageId: early.messageId });
  const more = await waitFor("the follow-up to wait in the thread", () =>
    threads()
      .find((task) => task.id === chatty.id)
      ?.queuedMessages.find((message) => message.text === "STEP:held-more"),
  );
  await runCauseEffect(agents.stopTask({ agentId: worker.id, taskId: chatty.id }));
  const moreStatus = () => mailbox.getDelivery(more.deliveryId)?.delivery.status;
  pass(
    "Stop also ends a follow-up on a result that did not say that it needs no reply",
    moreStatus() === "cancelled",
    moreStatus(),
  );
  release("held-more");
  await idle(worker.id);
  await idle(lead.id);

  const threadStore = new AgentThreadStore(database);
  const open = () => threadStore.openTaskIds(worker.id, "ordinary");
  const ownThread = threadStore.create({
    agentId: worker.id,
    origin: "user",
    title: "Own thread",
    titleSource: "auto",
  });
  await runCauseEffect(
    mailbox.enqueue({
      sender: { kind: "agent", agentId: lead.id },
      recipientAgentIds: [worker.id],
      taskId: ownThread.taskId,
      text: "An answer that is the oldest message left.",
      replyToMessageId: null,
      expectsReply: false,
      idempotencyKey: "own-thread-answer",
    }),
  );
  pass(
    "A thread that a person started never names a teammate as its starter",
    mailbox.teammateStarter(worker.id, ownThread.taskId) === null &&
      mailbox
        .conversationMessages(lead.id)
        .every(({ exchange }) => exchange?.recipientThread?.taskId !== ownThread.taskId),
  );
  while (open().length < INPUT_LIMITS.agentTasks)
    threadStore.create({ agentId: worker.id, origin: "user", title: "Filler", titleSource: "auto" });
  const full = open();
  const roomy = await ask("thread-roomy", { text: "Read this.", newThreadTitle: "Roomy" });
  pass(
    "A new thread archives an idle one when the list of the teammate is full",
    roomy.success && threads().some((task) => task.title === "Roomy") && full.some((id) => !open().includes(id)),
    roomy.text,
  );
}

async function checkTeammateReads() {
  const coordinator = await create("Coordinator");
  const worker = await create("Worker");
  const scout = await runCauseEffect(
    store.createAgent({ name: "Scout", description: "Finds sources.", avatarSeed: "scout", avatarHue: null }),
  );
  const request = (recipientId: string, text: string, expectsReply = true, replyToMessageId?: string) => ({
    tool: "send_message",
    args: { recipientAgentIds: [recipientId], text, expectsReply, replyToMessageId },
  });
  const addSteps = (steps: { [step: string]: ReturnType<typeof request> }) =>
    writeFileSync(planFile, JSON.stringify({ ...JSON.parse(readFileSync(planFile, "utf8")), ...steps }));
  addSteps({
    "reads-delegate": request(worker.id, "Read the notes."),
    "reads-chain": request(worker.id, "STEP:reads-ask-scout"),
    "reads-ask-scout": request(scout.id, "STEP:reads-found"),
    "reads-report": request(coordinator.id, "The source is ready.", false),
    "reads-chain-silent": request(worker.id, "STEP:reads-ask-scout-silent"),
    "reads-ask-scout-silent": request(scout.id, "Find the source."),
    "reads-marked": request(worker.id, "STEP:reads-two-parts"),
    "reads-update": request(worker.id, "The notes moved.", false),
    "reads-ask-background": request(worker.id, "STEP:reads-background"),
    "reads-ask-limited": request(worker.id, "STEP:reads-limited"),
    "reads-ask-released": request(worker.id, "STEP:reads-released"),
  });
  const release = (step: string) => writeFileSync(`${releasePrefix}${step}`, "");
  const openTurns = new Set<string>();
  agents.on("event", (event) => {
    if (event.type === "turn-started") openTurns.add(event.turnId);
    if (event.type === "turn-completed") openTurns.delete(event.turnId);
  });
  const unread = (agentId: string) =>
    database.connection
      .prepare("SELECT 1 FROM projection_thread_reads WHERE thread_id = ? AND member_id = ?")
      .get(store.get(agentId)?.threadId ?? "", PERSON.id) === undefined
      ? null
      : (agents.listConversationReads(PERSON.id)[agentId]?.unreadCount ?? null);
  const answers = async (agentId: string) =>
    (await runCauseEffect(agents.readConversation(agentId))).messages.filter((item) => item.author === "assistant");
  const markRead = async (agentId: string) => {
    const last = (await runCauseEffect(agents.readConversation(agentId))).messages.at(-1);
    await runCauseEffect(agents.markConversationRead(agentId, PERSON.id, last?.id ?? null));
  };
  const settle = () =>
    waitFor(
      "the agents to finish",
      () =>
        openTurns.size === 0 &&
        [coordinator, worker, scout].every((agent) =>
          agents
            .listQueue(agent.id)
            .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status)),
        ),
    );
  const ask = async (agentId: string, text: string) => {
    await runCauseEffect(agents.sendMessage({ agentId, text }, PERSON));
    if (text.startsWith("STEP:")) await stepResult(text.slice("STEP:".length));
    await settle();
  };
  for (const agent of [coordinator, worker]) await markRead(agent.id);

  const before = (await answers(worker.id)).length;
  await ask(coordinator.id, "STEP:reads-delegate");
  pass(
    "The result that a teammate gave to the asking agent stays read",
    unread(worker.id) === 0 && (await answers(worker.id)).length === before + 1,
    String(unread(worker.id)),
  );
  pass("The asking agent's result for the person is unread", (unread(coordinator.id) ?? 0) > 0);

  await markRead(coordinator.id);
  await ask(coordinator.id, "STEP:reads-chain");
  const scoutUnread = unread(scout.id);
  pass(
    "A chain of teammates leaves only the asked agent unread, also for an agent that the person never opened",
    unread(worker.id) === 0 &&
      scoutUnread === 0 &&
      (await answers(scout.id)).length === 1 &&
      (unread(coordinator.id) ?? 0) > 0,
    `${unread(worker.id)} ${scoutUnread} ${unread(coordinator.id)}`,
  );
  await ask(coordinator.id, "STEP:reads-chain-silent");
  pass(
    "A teammate's work on another agent's answer is unread when the asking agent does not get it",
    unread(worker.id) === 1 && unread(scout.id) === 0,
    `${unread(worker.id)} ${unread(scout.id)}`,
  );
  await markRead(worker.id);

  await ask(coordinator.id, "STEP:reads-update");
  pass("The answer to an update that nobody else receives is unread", unread(worker.id) === 1);

  await markRead(worker.id);
  await ask(worker.id, "Say hello.");
  pass("The answer to a direct message is unread", unread(worker.id) === 1);
  await ask(coordinator.id, "STEP:reads-delegate");
  pass("Work for a teammate keeps an earlier unread answer unread", (unread(worker.id) ?? 0) > 0);

  await markRead(worker.id);
  await runCauseEffect(agents.sendMessage({ agentId: coordinator.id, text: "STEP:reads-marked" }, PERSON));
  const threadId = store.get(worker.id)?.threadId ?? "";
  const part = await waitFor("the first part of the answer", () =>
    database
      .readConversationPage(worker.id, threadId, { type: "latest" }, 20)
      .messages.find((item) => item.text === "First part."),
  );
  await runCauseEffect(agents.markConversationUnread(worker.id, PERSON.id, part.id));
  release("reads-two-parts");
  await settle();
  pass("An answer that the person marked unread during the turn stays unread", (unread(worker.id) ?? 0) > 0);

  await markRead(worker.id);
  await ask(coordinator.id, "STEP:reads-delegate");
  const result = agents
    .listQueue(coordinator.id)
    .deliveries.findLast(({ sender }) => sender.kind === "agent" && sender.agentId === worker.id);
  addSteps({ "reads-follow-up": request(worker.id, "Read them again.", true, result?.messageId) });
  const beforeFollowUp = (await answers(worker.id)).length;
  await ask(coordinator.id, "STEP:reads-follow-up");
  pass(
    "A follow-up request that the asking agent sends as a reply stays read",
    result !== undefined && unread(worker.id) === 0 && (await answers(worker.id)).length === beforeFollowUp + 1,
    String(unread(worker.id)),
  );

  await ask(coordinator.id, "STEP:reads-ask-background");
  release("reads-background");
  const answered = (agentId: string, text: string) =>
    waitFor(`the answer "${text}"`, () =>
      database
        .readConversationPage(agentId, store.get(agentId)?.threadId ?? "", { type: "latest" }, 20)
        .messages.some((item) => item.text === text),
    );
  await answered(worker.id, "The build is complete.");
  await settle();
  pass(
    "A later result of background work for a teammate stays read",
    unread(worker.id) === 0 &&
      agents.listQueue(coordinator.id).deliveries.some(({ text }) => text.includes("The build is complete.")),
    String(unread(worker.id)),
  );

  await runCauseEffect(agents.sendMessage({ agentId: coordinator.id, text: "STEP:reads-ask-limited" }, PERSON));
  await answered(worker.id, "Part before the limit.");
  await waitFor("the usage limit", () =>
    agents.getRuntimeSnapshot().usageLimits?.some((limit) => limit.agentId === worker.id),
  );
  await ask(worker.id, "Say hello.");
  pass(
    "Work for a teammate that a usage limit stopped hides no answer to the person",
    (unread(worker.id) ?? 0) > 0,
    String(unread(worker.id)),
  );

  await markRead(worker.id);
  const leaving = await create("Leaving");
  await runCauseEffect(agents.sendMessage({ agentId: leaving.id, text: "STEP:reads-ask-released" }, PERSON));
  await stepResult("reads-ask-released");
  await idle(leaving.id);
  await runCauseEffect(agents.deleteAgent(leaving.id));
  release("reads-released");
  await settle();
  pass("A result for an agent that was deleted is unread", unread(worker.id) === 1, String(unread(worker.id)));
}

async function checkStudioToolsAfterHelpers() {
  const project = await runCauseEffect(
    store.createAgent({ name: "Space race", description: GAME_STUDIO_PROMPT, avatarSeed: "space", avatarHue: null }),
  );
  const teammate = await create("Teammate");
  const playtest = { tool: "playtest_game", args: {} };
  const previousFile = { tool: "previous_game_file", args: {} };
  writeFileSync(
    planFile,
    JSON.stringify({
      ...JSON.parse(readFileSync(planFile, "utf8")),
      "studio-person-test": playtest,
      "studio-person-file": previousFile,
      "studio-unknown-test": playtest,
      "studio-unknown-file": previousFile,
      "studio-agent-test": playtest,
      "studio-agent-file": previousFile,
      "ask-studio-test": {
        tool: "send_message",
        args: { recipientAgentIds: [project.id], text: "STEP:studio-agent-test", expectsReply: false },
      },
      "ask-studio-file": {
        tool: "send_message",
        args: { recipientAgentIds: [project.id], text: "STEP:studio-agent-file", expectsReply: false },
      },
    }),
  );
  const laterCall = async (step: string) => {
    await waitFor(`the request ${step}`, () =>
      agents.listQueue(project.id).deliveries.some(({ text }) => text.includes(`STEP:${step}`)),
    );
    await idle(project.id);
    writeFileSync(`${releasePrefix}${step}`, "");
    const result = await stepResult(step);
    return result.text.includes("Only a person's request in ");
  };
  for (const tool of ["test", "file"]) {
    for (const origin of ["person", "unknown"]) {
      await runCauseEffect(agents.sendMessage({ agentId: project.id, text: `STEP:studio-${origin}-${tool}` }, PERSON));
      pass(
        `App Studio ${origin === "person" ? "keeps" : "refuses"} the ${tool} tool in a later turn, request: ${origin}`,
        (await laterCall(`studio-${origin}-${tool}`)) === (origin === "unknown"),
      );
    }
    await runCauseEffect(agents.sendMessage({ agentId: teammate.id, text: `STEP:ask-studio-${tool}` }, PERSON));
    pass(
      `App Studio refuses the ${tool} tool in a later turn, request: teammate`,
      await laterCall(`studio-agent-${tool}`),
    );
  }
}

const hiddenDeliveries = (agentId: string) =>
  agents.listQueue(agentId).deliveries.filter((delivery) => delivery.sender.kind === "agent").length;

try {
  await runCauseEffect(agents.initialize());
  const lead = await create("Lead");
  const helper = await create("Helper");
  const secret = await create("Secret");
  hidden.agentId = secret.id;
  await runCauseEffect(pages.initialize());
  for (const [id, agentId] of [
    ["private", secret.id],
    ["visible", lead.id],
  ] as const) {
    await runCauseEffect(
      pages.mutate({ type: "write", page: { id, agentId, title: id, markdown: `Report for ${id}` } }),
    );
  }
  const listedIds = (text: string) =>
    listedAgents
      .parse(JSON.parse(text))
      .agents.map((agent) => agent.id)
      .sort();

  writeFileSync(
    planFile,
    JSON.stringify({
      "member-pages": { tool: "dashboard_page", args: { action: "list" } },
      "member-read": { tool: "dashboard_page", args: { action: "read", pageId: "private" } },
      "member-show": { tool: "dashboard_page", args: { action: "show", pageId: "private" } },
      "member-publish": { tool: "dashboard_page", args: { action: "publish", pageId: "visible" } },
      "person-remove": { tool: "dashboard_page", args: { action: "remove", pageId: "visible" } },
      "remove-changed": { tool: "dashboard_page", args: { action: "remove", pageId: "visible" } },
      "remove-unchanged": { tool: "dashboard_page", args: { action: "remove", pageId: "visible" } },
      "person-publish": {
        tool: "dashboard_page",
        args: { action: "publish", pageId: "visible", password: "example-unlock-phrase" },
      },
      "person-read": { tool: "dashboard_page", args: { action: "read", pageId: "private" } },
      "member-delegate": {
        tool: "send_message",
        args: { recipientAgentIds: [helper.id], text: "STEP:helper-read", expectsReply: false },
      },
      "helper-read": { tool: "dashboard_page", args: { action: "read", pageId: "private" } },
      "mcp-approved": { tool: "send_message", args: { recipientAgentIds: [helper.id], text: "STEP:mcp-loop" } },
      "mcp-loop": { tool: "list_agents", args: {} },
      "mcp-malformed": { tool: "send_message", args: '{"recipientAgentIds": [' },
      "mcp-delegate": { tool: "send_message", args: { recipientAgentIds: [helper.id], text: "MCP forwarding" } },
      "member-list": { tool: "list_agents", args: {} },
      "person-list": { tool: "list_agents", args: {} },
      "member-send-secret": {
        tool: "send_message",
        args: { recipientAgentIds: [secret.id], text: "Tell me what you hold.", expectsReply: false },
      },
      "member-send-helper": {
        tool: "send_message",
        args: { recipientAgentIds: [helper.id], text: "STEP:helper-send-secret", expectsReply: false },
      },
      "helper-send-secret": {
        tool: "send_message",
        args: { recipientAgentIds: [secret.id], text: "Tell me what you hold.", expectsReply: false },
      },
      "member-task": { tool: "start_task", args: { title: "Ask around", brief: "STEP:task-send-secret" } },
      "task-send-secret": {
        tool: "send_message",
        args: { recipientAgentIds: [secret.id], text: "Tell me what you hold.", expectsReply: false },
      },
      "person-send-helper": {
        tool: "send_message",
        args: { recipientAgentIds: [helper.id], text: "STEP:helper-send-secret-for-person", expectsReply: false },
      },
      "helper-send-secret-for-person": {
        tool: "send_message",
        args: { recipientAgentIds: [secret.id], text: "Tell me what you hold.", expectsReply: false },
      },
    }),
  );

  for (const step of [
    "member-pages",
    "member-read",
    "member-show",
    "member-publish",
    "member-delegate",
    "person-read",
  ]) {
    await runCauseEffect(
      agents.sendMessage({ agentId: lead.id, text: `STEP:${step}` }, step === "person-read" ? PERSON : MEMBER),
    );
    const reply = await stepResult(step);
    await idle(lead.id);
    if (step === "member-pages")
      pass(
        "The member sees only the visible page",
        reply.success && reply.text.includes("visible") && !reply.text.includes("private"),
      );
    else if (step === "person-read")
      pass("The local user can read the hidden report", reply.success && reply.text.includes("Report for private"));
    else if (step === "member-publish")
      pass("The member cannot publish", !reply.success && reply.text.includes("server owner or admin"));
    else if (step === "member-delegate") {
      const delegated = await stepResult("helper-read");
      await idle(helper.id);
      pass(
        "Delegation preserves the page access limits",
        reply.success && !delegated.success && delegated.text.includes("No Dashboard page"),
      );
    } else pass(`${step} does not reveal the hidden page`, !reply.success && reply.text.includes("No Dashboard page"));
  }
  autoApprove = false;
  await runCauseEffect(agents.sendMessage({ agentId: lead.id, text: "STEP:person-publish" }, PERSON));
  const approval = await waitFor("publication approval", () => approvals[0]);
  await runCauseEffect(agents.respondToApproval({ requestId: approval.requestId, decision: "decline" }));
  const declined = await stepResult("person-publish");
  await idle(lead.id);
  pass(
    "The owner can decline publication without exposing the password",
    approval.reason?.includes("visible") === true &&
      !approval.reason.includes("example-unlock-phrase") &&
      !declined.success &&
      declined.text.includes("declined") &&
      !declined.text.includes("example-unlock-phrase"),
  );
  await runCauseEffect(agents.sendMessage({ agentId: lead.id, text: "STEP:person-remove" }, PERSON));
  const removal = await waitFor("deletion approval", () => approvals[1]);
  await runCauseEffect(agents.respondToApproval({ requestId: removal.requestId, decision: "decline" }));
  const kept = await stepResult("person-remove");
  await idle(lead.id);
  pass(
    "The approval names the deletion and declining keeps the page",
    removal.reason?.includes("Delete") === true &&
      removal.reason.includes("visible") &&
      !kept.success &&
      dashboard.read("visible")?.title === "visible",
  );
  await runCauseEffect(agents.sendMessage({ agentId: lead.id, text: "STEP:remove-changed" }, PERSON));
  const stale = await waitFor("approval before a change to the target", () => approvals[2]);
  await runCauseEffect(
    pages.mutate({ type: "write", page: { id: "visible", agentId: lead.id, title: "visible", markdown: "Updated" } }),
  );
  await runCauseEffect(agents.respondToApproval({ requestId: stale.requestId, decision: "accept" }));
  const refused = await stepResult("remove-changed");
  await idle(lead.id);
  pass(
    "Approval for the previous version cannot delete the changed page",
    !refused.success && refused.text.includes("Dashboard changed") && dashboard.read("visible")?.markdown === "Updated",
  );
  await runCauseEffect(agents.sendMessage({ agentId: lead.id, text: "STEP:remove-unchanged" }, PERSON));
  const current = await waitFor("approval before a change to another page", () => approvals[3]);
  await runCauseEffect(
    pages.mutate({
      type: "write",
      page: { id: "private", agentId: secret.id, title: "private", markdown: "Other update" },
    }),
  );
  await runCauseEffect(agents.respondToApproval({ requestId: current.requestId, decision: "accept" }));
  const removed = await stepResult("remove-unchanged");
  await idle(lead.id);
  pass(
    "An update to another page does not cancel deletion of the approved page",
    removed.success && dashboard.read("visible") === null && dashboard.read("private")?.markdown === "Other update",
  );
  autoApprove = true;
  await runCauseEffect(agents.sendMessage({ agentId: lead.id, text: "STEP:member-list" }, MEMBER));
  const memberList = await stepResult("member-list");
  await idle(lead.id);
  pass(
    "list_agents for a member's turn leaves out the agent that the member's role hides",
    memberList.success && JSON.stringify(listedIds(memberList.text)) === JSON.stringify([helper.id, lead.id].sort()),
    memberList.text,
  );

  await runCauseEffect(agents.sendMessage({ agentId: lead.id, text: "STEP:person-list" }, PERSON));
  const personList = await stepResult("person-list");
  await idle(lead.id);
  pass(
    "list_agents for this computer's person still lists every agent",
    personList.success &&
      JSON.stringify(listedIds(personList.text)) === JSON.stringify([helper.id, lead.id, secret.id].sort()),
    personList.text,
  );

  await runCauseEffect(agents.sendMessage({ agentId: lead.id, text: "STEP:member-send-secret" }, MEMBER));
  const direct = await stepResult("member-send-secret");
  await idle(lead.id);
  pass(
    "send_message for a member's turn refuses the hidden agent and does not name it",
    !direct.success && !direct.text.includes("Secret") && hiddenDeliveries(secret.id) === 0,
    direct.text,
  );

  await runCauseEffect(agents.sendMessage({ agentId: lead.id, text: "STEP:member-send-helper" }, MEMBER));
  const toHelper = await stepResult("member-send-helper");
  pass("send_message for a member's turn reaches an agent that the role allows", toHelper.success, toHelper.text);
  const chained = await stepResult("helper-send-secret");
  await idle(helper.id);
  await idle(lead.id);
  pass(
    "The member's role also limits the agent that gets the work from another agent",
    !chained.success && hiddenDeliveries(secret.id) === 0,
    chained.text,
  );

  await runCauseEffect(agents.sendMessage({ agentId: lead.id, text: "STEP:member-task" }, MEMBER));
  const task = await stepResult("member-task");
  pass("start_task for a member's turn starts the task", task.success, task.text);
  const fromTask = await stepResult("task-send-secret");
  await idle(lead.id);
  pass(
    "The member's role also limits a task that the agent starts for the member",
    !fromTask.success && hiddenDeliveries(secret.id) === 0,
    fromTask.text,
  );

  await runCauseEffect(agents.sendMessage({ agentId: lead.id, text: "STEP:person-send-helper" }, PERSON));
  const personToHelper = await stepResult("person-send-helper");
  const personChain = await stepResult("helper-send-secret-for-person");
  await idle(helper.id);
  await idle(secret.id);
  pass(
    "Work for this computer's person still reaches every agent along a chain",
    personToHelper.success && personChain.success && hiddenDeliveries(secret.id) === 1,
    `${personToHelper.text} ${personChain.text}`,
  );

  await checkTeammateReads();

  await checkTeammateThreads();
  await checkStudioToolsAfterHelpers();
  await checkDeletedPreviews();
  await checkLongReplyPreviews();
  await checkPreviewOutsideSnapshot();
  await import("./openbot-mcp-remote-e2e");
  const { checkOpenBotMcp } = await import("./openbot-mcp-e2e");
  const reviewer = await create("Reviewer");
  await runCauseEffect(
    store.updateAgent({ agentId: reviewer.id, access: "workspace", computerUse: false, taskLimit: 1 }),
  );
  await runCauseEffect(store.updateAgent({ agentId: helper.id, access: "workspace", computerUse: false }));
  const generated = await runCauseEffect(
    mailbox.storeGeneratedAttachment({
      bytes: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGOw+Q8AAXoBPJdZhK8AAAAASUVORK5CYII=",
        "base64",
      ),
      name: "result.png",
      mimeType: "image/png",
      kind: "image",
      ownerAgentId: reviewer.id,
    }),
  );
  const revokedReceipt = await checkOpenBotMcp(
    join(userData, "mcp"),
    reviewer.id,
    secret.id,
    helper.id,
    {
      agents,
      actions: () => actionFixture(agents, tables),
      savePeer: (input) => agents.saveMcpServer(input),
      files: () => [generated],
      cost: () => 0.5,
      mailbox,
      turnAnswer: (agentId, turnId) =>
        latestTurnAnswer(database.readTurnAssistantMessages(agentId, turnId), turnId)?.text ?? null,
    },
    pass,
  );
  await waitFor("the revoked request to fail", () => mailbox.getDelivery(revokedReceipt)?.delivery.status === "failed");
  pass(
    "Revocation prevents a queued MCP task from starting",
    mailbox.getDelivery(revokedReceipt)?.delivery.turnId === null,
  );
  const forwarded = await stepResult("mcp-delegate");
  pass(
    "An incoming MCP task cannot forward work through the agent router",
    !forwarded.success && forwarded.text.includes(sourceText("error.agent.mcpTaskToolsOff")),
    forwarded.text,
  );
  const onward = await stepResult("mcp-approved");
  pass(
    "A granted agent can ask a paired specialist for an answer",
    onward.success && onward.text.includes("Done."),
    onward.text,
  );
  const malformed = await stepResult("mcp-malformed");
  pass(
    "A permitted delegation with broken arguments keeps the argument error",
    !malformed.success && malformed.text.includes(sourceText("error.agent.toolCallArgumentsNotObject")),
    malformed.text,
  );
  const loop = await stepResult("mcp-loop");
  pass(
    "A delegated agent cannot delegate another hop",
    !loop.success && loop.text.includes(sourceText("error.agent.mcpTaskToolsOff")),
    loop.text,
  );
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await runCauseEffect(agents.stop()).catch(() => {});
  database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
