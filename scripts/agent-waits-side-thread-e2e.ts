import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  type AgentEvent,
  type AgentWait,
  type ConversationMessage,
  isAgentEvent,
  isAgentTasksSnapshot,
  routineCardMessageId,
  routineReportMessageId,
  routineRunConversationEventItemType,
} from "@openbot/contracts/ipc";
import { type DynamicRecord, isDynamicRecord } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import { projectChatMessages } from "../apps/mobile/src/features/chat/model/chat-messages";
import { ConversationRuntime } from "../src/backend/agent/conversation-runtime";
import { deliveryPromptInput } from "../src/backend/agent/delivery-content";
import { RoutineScheduler } from "../src/backend/agent/routine-scheduler";
import type { OpenBotToolResponse } from "../src/backend/agent/routine-tools";
import { AgentRoutineStore } from "../src/backend/agent-routine-store";
import { AgentStore } from "../src/backend/agent-store";
import { AgentTasks, AgentThreadLimitError } from "../src/backend/agent-tasks/agent-tasks";
import { AgentThreadStore } from "../src/backend/agent-threads/agent-thread-store";
import { AgentWaitStore } from "../src/backend/agent-waits/agent-wait-store";
import { AgentWaits, AWAIT_EVENT_TOOL } from "../src/backend/agent-waits/agent-waits";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { MailboxStore } from "../src/backend/mailbox-store";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import { RoutineTimer } from "../src/backend/routine-timer";
import { parseCreateRoutine } from "../src/main/ipc/agent-inputs";

interface DesktopRow {
  body: string;
  turnId?: string;
  actionMarker?: { kind: string; status?: string };
}

const DESKTOP_PROJECTION_MODULE = "../src/renderer/src/app-message-projection";
const DESKTOP_THREAD_MODULE = "../src/renderer/src/features/conversation/narration-rows";
const DESKTOP_TIMELINE_MODULE = "../src/renderer/src/features/conversation/routine-run-timeline";
const { toAgentMessage }: { toAgentMessage(message: ConversationMessage): DesktopRow } = await import(
  DESKTOP_PROJECTION_MODULE
);
const { classicThreadRows }: { classicThreadRows(rows: readonly DesktopRow[], provider: "codex"): DesktopRow[] } =
  await import(DESKTOP_THREAD_MODULE);
const {
  placeRoutineRunTurns,
  routineRunTurnMessages,
  summarizeRoutineRunMessages,
}: {
  placeRoutineRunTurns(
    rows: readonly DesktopRow[],
    turns: ReadonlyMap<string, readonly DesktopRow[]>,
    openRuns: ReadonlyMap<string, boolean>,
  ): DesktopRow[];
  routineRunTurnMessages(stored: readonly DesktopRow[], drawn: readonly DesktopRow[]): Map<string, DesktopRow[]>;
  summarizeRoutineRunMessages(rows: readonly DesktopRow[]): DesktopRow[];
} = await import(DESKTOP_TIMELINE_MODULE);

const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, ".openbot-build", "agent-waits-side-thread-e2e");

interface Step {
  name: string;
  passed: boolean;
  detail?: unknown;
  error?: string;
}

const report: { passed: boolean; steps: Step[] } = { passed: false, steps: [] };

async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
  process.stdout.write(`- ${name}\n`);
  try {
    const value = await run();
    report.steps.push({ name, passed: true, detail: value });
    return value;
  } catch (error) {
    report.steps.push({ name, passed: false, error: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}

function body(response: OpenBotToolResponse | null): { success: boolean; value: DynamicRecord } {
  assert.ok(response, "AgentWaits answers the tool.");
  const item = response.contentItems[0];
  assert.ok(item && item.type === "inputText", "The answer is text.");
  const value = JSON.parse(item.text);
  assert.ok(isDynamicRecord(value), "The answer is a JSON object.");
  return { success: response.success, value };
}

const root = await mkdtemp(join(tmpdir(), "openbot-agent-waits-side-thread-"));
const database = new OpenBotDatabase(join(root, "state"));
const store = new AgentStore(join(root, "state"), join(root, "home"), database);
const mailbox = new MailboxStore(join(root, "state"), store.sharedRoot, database);
const conversation = new ConversationRuntime(
  store,
  () => {},
  () => store.list(),
);
const threads = new AgentThreadStore(database);
const events: AgentEvent[] = [];
const threadsWaitingForUser = new Set<string>();
const tasks = new AgentTasks({
  store: threads,
  mailbox,
  conversation,
  hooks: {
    emit: (event) => events.push(event),
    agent: (agentId) => store.list().find((agent) => agent.id === agentId),
    defaultTaskLimit: () => 4,
    hold: () => null,
    queued: () => {},
    messagedTask: () => {},
    reportShown: () => Effect.void,
    turnActive: () => false,
    backgroundWork: () => false,
    waitsForUser: (_agentId, threadId) => threadsWaitingForUser.has(threadId),
    activeRoutineIds: (agentId) => scheduler.activeRoutineIds(agentId),
    archived: () => Effect.void,
    turnAnswer: () => null,
    closeTask: () => Effect.void,
    fork: (work) => {
      Effect.runFork(work);
    },
  },
});
const waits = new AgentWaits({
  store: new AgentWaitStore({ database }),
  mailbox,
  hooks: {
    emit: (event) => events.push(event),
    ownsRoutine: () => true,
    hasRoutine: () => true,
    requireKnownAgent: (agentId) => {
      conversation.requireKnownAgent(agentId);
    },
    isSideThread: (agentId, taskId) => tasks.isSideThread(agentId, taskId),
  },
});
const timer = new RoutineTimer(
  () => [],
  () => false,
  () => {},
);
const drains: string[] = [];
const forks: Promise<void>[] = [];
const createScheduler = () =>
  new RoutineScheduler({
    store,
    mailbox,
    conversation,
    timer,
    waits,
    timezone: () => "UTC",
    hooks: {
      emit: (event) => events.push(event),
      emitError: () => {},
      emitQueue: () => {},
      scheduleDrain: (agentId) => drains.push(agentId),
      interrupt: () => Effect.void,
      awaitDrain: () => undefined,
      syncMailboxMessages: () => {},
      listAgents: () => store.list(),
      excludedAgents: () => new Set(),
      isRunning: () => false,
      usageLimited: () => false,
      routineThread: tasks.routineThread.bind(tasks),
      archiveFinishedRoutine: tasks.archiveFinishedRoutine.bind(tasks),
      waitThread: (agentId, taskId) => tasks.waitThread(agentId, taskId),
      queueHold: () => null,
      routineDeleted: () => Effect.void,
      checkScriptSkips: () => Effect.succeed(false),
      forkRun: (run) => {
        forks.push(Effect.runPromise(run));
      },
    },
  });
let scheduler = createScheduler();

let turn = 0;

async function endRun(agentId: string, deliveryId: string, status: "completed" | "failed" | "interrupted", error = "") {
  await runCauseEffect(mailbox.markTerminal(deliveryId, status, error || null));
  const delivery = mailbox.getDelivery(deliveryId)?.delivery;
  assert.ok(delivery);
  scheduler.reconcileDeliveries(agentId, [delivery]);
  await Promise.all(forks.splice(0));
}

async function requestInTurn(
  agentId: string,
  text: string,
  taskId?: string,
  from: "user" | "agent" = "user",
): Promise<string> {
  const sender = from === "agent" ? { kind: "agent" as const, agentId } : { kind: "user" as const };
  const receipt = await runCauseEffect(
    mailbox.enqueue({ sender, recipientAgentIds: [agentId], text, ...(taskId ? { taskId } : {}) }),
  );
  const delivery = receipt.deliveries[0];
  assert.ok(delivery, "The request has a delivery.");
  const turnId = `side-thread-wait-turn-${++turn}`;
  await runCauseEffect(mailbox.markStarting(delivery.id));
  await runCauseEffect(mailbox.markRunning(delivery.id, turnId));
  return turnId;
}

function awaitEvent(agentId: string, threadId: string, turnId: string, note: string) {
  return body(
    waits.handleTool(
      {
        threadId,
        turnId,
        callId: crypto.randomUUID(),
        namespace: "openbot",
        tool: AWAIT_EVENT_TOOL,
        arguments: { note },
      },
      { agentId, inExecutionThread: false },
    ),
  );
}

function deliveryTask(deliveryId: string | null | undefined): string | null {
  assert.ok(deliveryId, "The run has a delivery.");
  return mailbox.taskIdForDelivery(deliveryId);
}

function promptText(agentId: string, deliveryId: string, forgottenWaits: readonly AgentWait[] = []): string {
  const context = mailbox.getDelivery(deliveryId);
  assert.ok(context, "The delivery is stored.");
  const input = deliveryPromptInput(context, {
    agentNames: new Map(store.list().map((agent) => [agent.id, agent.name])),
    snapshot: { agentId, threadId: null, activeTurnId: null, revision: 0, messages: [] },
    routineRun: scheduler.runForDelivery(deliveryId),
    wokenWaits: scheduler.wokenWaits(deliveryId),
    continuesWait: scheduler.continuesWait(deliveryId),
    endedRun: scheduler.endedRunOfWake(deliveryId),
    forgottenWaits,
    routineTimezone: "UTC",
  });
  return input.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("\n");
}

async function finish(agentId: string, deliveryIds: readonly (string | null | undefined)[]): Promise<void> {
  for (const deliveryId of deliveryIds) {
    if (!deliveryId) continue;
    if (mailbox.getDelivery(deliveryId)?.delivery.status === "queued")
      await runCauseEffect(mailbox.cancel(agentId, deliveryId));
  }
}

try {
  await runCauseEffect(store.initialize());
  await runCauseEffect(mailbox.initialize());
  const agent = await runCauseEffect(
    store.createAgent({ name: "Builder", description: "Waits for builds", avatarSeed: "side-wait", avatarHue: null }),
  );
  const routine = scheduler.create(
    parseCreateRoutine({
      agentId: agent.id,
      name: "Build finished",
      instruction: "Check the result of the build.",
      active: false,
      timezone: "UTC",
      schedule: { kind: "custom", expression: "0 9 * * *" },
    }),
    { recordConversationEvent: false },
  );
  const side = tasks.create(agent.id, "Run the long build", "user");

  const opened = await step("A side thread and the agent's own chat each open a wait", async () => {
    const chatTurn = await requestInTurn(agent.id, "Deploy the site.");
    const chat = awaitEvent(agent.id, agent.threadId ?? "", chatTurn, "Deploy runs");
    assert.equal(chat.success, true);
    const sideTurn = await requestInTurn(agent.id, "Build the release and tell me the result.", side.taskId);
    const fromSide = awaitEvent(agent.id, side.threadId, sideTurn, "Release build runs");
    assert.equal(fromSide.success, true, "await_event works in a side thread.");
    assert.equal(waits.sideThreadOfWait(agent.id, String(fromSide.value.waitId)), side.taskId);
    assert.equal(waits.sideThreadOfWait(agent.id, String(chat.value.waitId)), null);
    return { chatWait: String(chat.value.waitId), sideWait: String(fromSide.value.waitId) };
  });

  await step("Each progress line of a side thread leaves the host as a numbered step of that thread", async () => {
    const progress = (turnId: string, detail: string, extra: { running?: boolean; error?: string } = {}) =>
      tasks.event({
        type: "turn-progress",
        agentId: agent.id,
        threadId: side.threadId,
        turnId,
        detail,
        ...extra,
      });
    const before = events.length;
    assert.equal(progress("turn-steps-1", "Run the tests", { running: true }), true, "The main chat gets no progress.");
    progress("turn-steps-1", "Read the log", { error: "No such file" });
    progress("turn-steps-2", "x".repeat(INPUT_LIMITS.agentTaskProgress + 50));
    const base = { type: "agent-task-step", taskId: side.taskId, agentId: agent.id, threadId: side.threadId };
    const sent = events.slice(before);
    assert.deepEqual(sent, [
      { ...base, turnId: "turn-steps-1", step: 0, detail: "Run the tests", running: true },
      { ...base, turnId: "turn-steps-1", step: 1, detail: "Read the log", error: "No such file" },
      { ...base, turnId: "turn-steps-2", step: 0, detail: "x".repeat(INPUT_LIMITS.agentTaskProgress) },
    ]);
    assert.ok(sent.every(isAgentEvent), "The window accepts each step.");
    return sent.length;
  });

  await step("A routine run continues each wait in the chat where it opened", async () => {
    const run = await runCauseEffect(
      scheduler.runWithPayload({ agentId: agent.id, routineId: routine.id, payload: "exit 0", source: "script" }),
    );
    const workerId = threads.threadForRoutine(agent.id, routine.id)?.taskId;
    assert.ok(workerId);
    assert.equal(deliveryTask(run.deliveryId), workerId, "The run has its own thread.");
    const chatWakeId = waits.list(agent.id).waits.find((wait) => wait.id === opened.chatWait)?.wakeDeliveryId;
    assert.ok(chatWakeId && chatWakeId !== run.deliveryId);
    assert.equal(deliveryTask(chatWakeId), null);
    assert.ok(!promptText(agent.id, chatWakeId).includes("Perform the task below now"));
    const chatWoken = waits.wokenBy(chatWakeId);
    assert.deepEqual(
      chatWoken.map((wait) => wait.id),
      [opened.chatWait],
      "The run continues only the wait of the own chat.",
    );
    const sideWait = waits.list(agent.id).waits.find((wait) => wait.id === opened.sideWait);
    assert.ok(sideWait?.wakeDeliveryId, "The side-thread wait is woken.");
    assert.notEqual(sideWait.wakeDeliveryId, run.deliveryId);
    assert.equal(deliveryTask(sideWait.wakeDeliveryId), side.taskId, "The side thread gets its own message.");
    const sideDelivery = mailbox.getDelivery(sideWait.wakeDeliveryId)?.delivery;
    assert.equal(sideDelivery?.sender.kind, "routine");
    assert.ok(sideDelivery?.text.includes("exit 0"), "The side thread gets the event of the script.");
    assert.deepEqual(
      scheduler.wokenWaits(sideWait.wakeDeliveryId).map((wait) => wait.id),
      [opened.sideWait],
      "The side-thread turn sees its wait.",
    );
    assert.ok(drains.includes(agent.id), "The side-thread message is drained.");
    const sidePrompt = promptText(agent.id, sideWait.wakeDeliveryId);
    assert.ok(sidePrompt.includes(opened.sideWait), "The side-thread turn names its wait.");
    assert.ok(
      !sidePrompt.includes("Perform the task below now"),
      "The side-thread turn does not run the routine again.",
    );
    assert.ok(
      promptText(agent.id, run.deliveryId ?? "").includes("Perform the task below now"),
      "The run does the task.",
    );
    assert.equal(
      waits.sideThreadOfWait(agent.id, opened.sideWait),
      null,
      "A script event does not take a side thread while its wake is pending.",
    );
    await finish(agent.id, [run.deliveryId, chatWakeId, sideWait.wakeDeliveryId]);
    return { runDelivery: run.deliveryId, sideDelivery: sideWait.wakeDeliveryId };
  });

  await step("A script event that names a side-thread wait runs in that side thread", async () => {
    const run = await runCauseEffect(
      scheduler.runWithPayload({
        agentId: agent.id,
        routineId: routine.id,
        payload: "exit 1",
        source: "script",
        waitId: opened.sideWait,
      }),
    );
    assert.equal(deliveryTask(run.deliveryId), side.taskId, "The run goes to the side thread.");
    assert.deepEqual(
      waits.wokenBy(run.deliveryId ?? "").map((wait) => wait.id),
      [opened.sideWait],
    );
    await finish(agent.id, [run.deliveryId]);
    return { runDelivery: run.deliveryId };
  });

  await step("An archived side thread opens again when its wait wakes", async () => {
    threads.close(side.taskId);
    assert.notEqual(threads.task(side.taskId)?.closedAt, null);
    const run = await runCauseEffect(
      scheduler.runWithPayload({
        agentId: agent.id,
        routineId: routine.id,
        payload: "exit 0",
        source: "script",
        waitId: opened.sideWait,
      }),
    );
    assert.equal(deliveryTask(run.deliveryId), side.taskId);
    assert.equal(threads.task(side.taskId)?.closedAt, null, "The side thread is open again.");
    await finish(agent.id, [run.deliveryId]);
    return { runDelivery: run.deliveryId };
  });

  await step("A side-thread message whose wait closed still does not run the routine again", async () => {
    const sideTurn = await requestInTurn(agent.id, "Tell me when the nightly build ends.", side.taskId);
    const opened = awaitEvent(agent.id, side.threadId, sideTurn, "Nightly build runs");
    const waitId = String(opened.value.waitId);
    const run = await runCauseEffect(
      scheduler.runWithPayload({ agentId: agent.id, routineId: routine.id, payload: "exit 0", source: "script" }),
    );
    const wakeDeliveryId = waits.list(agent.id).waits.find((wait) => wait.id === waitId)?.wakeDeliveryId;
    assert.ok(wakeDeliveryId && wakeDeliveryId !== run.deliveryId, "The side thread gets its own message.");
    for (const wait of scheduler.wokenWaits(wakeDeliveryId)) waits.cancel(agent.id, wait.id);
    assert.deepEqual(scheduler.wokenWaits(wakeDeliveryId), [], "Each wait of the side-thread message is closed.");
    const sidePrompt = promptText(agent.id, wakeDeliveryId);
    assert.ok(!sidePrompt.includes("Perform the task below now"), "The closed wait does not start a second run.");
    const handoff = await runCauseEffect(
      scheduler.enqueueHandoff({
        run,
        agentId: agent.id,
        text: "Publish the build notes.",
        idempotencyKey: `handoff:${run.id}`,
      }),
    );
    assert.equal(scheduler.continuesWait(handoff), false, "A routine flow handoff is not a wait message.");
    assert.ok(promptText(agent.id, handoff).includes("Perform the task below now"), "A handoff does its task.");
    await finish(agent.id, [run.deliveryId, wakeDeliveryId, handoff]);
    return { runDelivery: run.deliveryId, sideDelivery: wakeDeliveryId, handoff };
  });

  await step("A wait that stays open after its wake is named once in the next message of its chat", async () => {
    const owner = await runCauseEffect(
      store.createAgent({
        name: "Deployer",
        description: "Waits for deploys",
        avatarSeed: "reminder",
        avatarHue: null,
      }),
    );
    const thread = tasks.create(owner.id, "Watch the nightly build", "user");
    const deploy = scheduler.create(
      parseCreateRoutine({
        agentId: owner.id,
        name: "Deploy finished",
        instruction: "Check the deploy.",
        active: false,
        timezone: "UTC",
        schedule: { kind: "custom", expression: "0 9 * * *" },
      }),
      { recordConversationEvent: false },
    );
    const chatTurn = await requestInTurn(owner.id, "Deploy the shop.");
    const chatWait = String(awaitEvent(owner.id, owner.threadId ?? "", chatTurn, "Shop deploy runs").value.waitId);
    const threadTurn = await requestInTurn(owner.id, "Tell me when the build ends.", thread.taskId);
    const threadWait = String(awaitEvent(owner.id, thread.threadId, threadTurn, "Build runs").value.waitId);
    const forgotten = (taskId: string | null) => scheduler.forgottenWaits(owner.id, taskId).map((wait) => wait.id);
    const wake = async () => {
      const run = await runCauseEffect(
        scheduler.runWithPayload({ agentId: owner.id, routineId: deploy.id, payload: "exit 0", source: "script" }),
      );
      return [run.deliveryId, ...waits.list(owner.id).waits.map((wait) => wait.wakeDeliveryId)];
    };
    const endTurns = async (deliveryIds: readonly (string | null)[]) => {
      for (const deliveryId of new Set(deliveryIds)) {
        assert.ok(deliveryId);
        await runCauseEffect(mailbox.markStarting(deliveryId));
        await runCauseEffect(mailbox.markRunning(deliveryId, `reminder-turn-${++turn}`));
        for (const taskId of [null, thread.taskId])
          assert.ok(!scheduler.forgottenWaits(owner.id, taskId).some((wait) => wait.wakeDeliveryId === deliveryId));
        await runCauseEffect(mailbox.markTerminal(deliveryId, "completed"));
      }
    };

    assert.deepEqual([forgotten(null), forgotten(thread.taskId)], [[], []], "A wait that no run woke has no reminder.");
    const firstWake = await wake();
    assert.deepEqual([forgotten(null), forgotten(thread.taskId)], [[], []], "A pending wake has no reminder.");
    const wakePrompt = promptText(owner.id, firstWake[1] ?? "");
    assert.ok(
      wakePrompt.indexOf("first call openbot.close_wait") < wakePrompt.indexOf("as your final answer"),
      "The wake asks for close_wait before the answer.",
    );
    await endTurns(firstWake);
    assert.deepEqual([forgotten(null), forgotten(thread.taskId)], [[chatWait], [threadWait]]);

    const next = await runCauseEffect(
      mailbox.enqueue({ sender: { kind: "user" }, recipientAgentIds: [owner.id], text: "What is next?" }),
    );
    const nextId = next.deliveries[0]?.id ?? "";
    const reminded = promptText(owner.id, nextId, scheduler.forgottenWaits(owner.id, null));
    assert.ok(reminded.includes(chatWait) && reminded.includes("Shop deploy runs"), "The next message names the wait.");
    assert.ok(!reminded.includes(threadWait), "The wait of a side thread is not in the main chat.");
    assert.ok(reminded.endsWith("What is next?"), "The user's message comes last.");
    const remind = async () => {
      await runCauseEffect(mailbox.markStarting(nextId));
      const named = scheduler.forgottenWaits(owner.id, null);
      await runCauseEffect(mailbox.markRunning(nextId, `reminder-turn-${++turn}`));
      await runCauseEffect(scheduler.rememberForgottenWaits(nextId, named));
      return named.map((wait) => wait.id);
    };
    assert.deepEqual(await remind(), [chatWait]);
    await runCauseEffect(mailbox.requeueRefused(nextId));
    assert.deepEqual(forgotten(null), [chatWait], "A message that goes back to the queue reminds again.");
    assert.deepEqual(await remind(), [chatWait], "The message that runs again names the wait again.");
    await runCauseEffect(mailbox.markTerminal(nextId, "completed"));
    assert.deepEqual([forgotten(null), forgotten(thread.taskId)], [[], [threadWait]], "Each chat gets one reminder.");
    assert.ok(!("waitReminders" in (mailbox.getDelivery(nextId)?.delivery ?? {})), "The queue does not show the mark.");

    const restarted = new MailboxStore(join(root, "state"), store.sharedRoot, database);
    await runCauseEffect(restarted.initialize());
    assert.equal(restarted.sentWaitReminders(owner.id).size, 1, "A restart keeps which reminder was sent.");

    await endTurns(await wake());
    assert.deepEqual(forgotten(null), [chatWait], "A new wake gives a new reminder.");
    const unseen = (await wake()).slice(1).find((id) => id && deliveryTask(id) === null) ?? "";
    await runCauseEffect(mailbox.cancel(owner.id, unseen));
    assert.deepEqual(forgotten(null), [], "A wake that never reached the agent gives no reminder.");
    await endTurns((await wake()).filter((id) => id !== null && mailbox.getDelivery(id)?.delivery.status === "queued"));
    assert.deepEqual(forgotten(null), [chatWait]);
    waits.cancel(owner.id, chatWait);
    assert.deepEqual(forgotten(null), [], "A closed wait has no reminder.");
    await finish(owner.id, [nextId]);
    return { reminder: reminded.split("\n\n")[0] };
  });

  await step("A wait that opens after a run started continues when that run ends", async () => {
    const owner = await runCauseEffect(
      store.createAgent({ name: "Tester", description: "Tests routines", avatarSeed: "ended-run", avatarHue: null }),
    );
    const check = scheduler.create(
      parseCreateRoutine({
        agentId: owner.id,
        name: "Build check",
        instruction: "Check the build.",
        active: false,
        timezone: "UTC",
        schedule: { kind: "custom", expression: "0 9 * * *" },
      }),
      { recordConversationEvent: false },
    );
    const routines = new AgentRoutineStore(database);
    const thread = tasks.create(owner.id, "Follow the build", "user");
    const start = async (source: "test" | "script" = "test") => {
      const run = await runCauseEffect(
        scheduler.runWithPayload({ agentId: owner.id, routineId: check.id, payload: "", source }),
      );
      assert.ok(run.deliveryId);
      const turnId = `ended-run-turn-${++turn}`;
      await runCauseEffect(mailbox.markStarting(run.deliveryId));
      await runCauseEffect(mailbox.markRunning(run.deliveryId, turnId));
      return { run, deliveryId: run.deliveryId, turnId };
    };
    const openWait = async (text: string, taskId?: string) => {
      const turnId = await requestInTurn(owner.id, text, taskId);
      return String(awaitEvent(owner.id, owner.threadId ?? "", turnId, `Wait for ${text}`).value.waitId);
    };
    const wakeOf = (waitId: string) => waits.list(owner.id).waits.find((wait) => wait.id === waitId)?.wakeDeliveryId;
    const routineMessages = () =>
      mailbox.listQueue(owner.id).deliveries.length + mailbox.taskRoutineDeliveries(owner.id).length;

    const first = await start();
    const chatWait = await openWait("Test the routine and tell me the result.");
    const sideWait = await openWait("Tell me here too.", thread.taskId);
    assert.deepEqual([wakeOf(chatWait), wakeOf(sideWait)], [null, null], "An active run wakes no wait.");
    routines.rememberNextAgentReport(first.run, owner.id, first.turnId, "Build 7 passed.");
    await endRun(owner.id, first.deliveryId, "completed");
    const chatWake = wakeOf(chatWait);
    const sideWake = wakeOf(sideWait);
    assert.ok(chatWake && sideWake && chatWake !== sideWake);
    assert.deepEqual([deliveryTask(chatWake), deliveryTask(sideWake)], [null, thread.taskId]);
    const prompts = [promptText(owner.id, chatWake), promptText(owner.id, sideWake)];
    for (const [index, waitId] of [chatWait, sideWait].entries()) {
      assert.ok(prompts[index]?.includes(waitId), "The message names its wait.");
      assert.ok(prompts[index]?.includes("The run completed.") && prompts[index].includes("Build 7 passed."));
      assert.ok(!prompts[index]?.includes("Perform the task below now"), "The message does not run the routine.");
    }
    const messages = routineMessages();
    const ended = mailbox.getDelivery(first.deliveryId)?.delivery;
    assert.ok(ended);
    scheduler.reconcileDeliveries(owner.id, [ended]);
    const recheck = (waitId: string, since: number) =>
      scheduler.wakeWaitOfEndedRuns(owner.id, since, { waitId, openedAfterRun: true });
    for (const waitId of [chatWait, sideWait]) recheck(waitId, 0);
    await Promise.all(forks.splice(0));
    await finish(owner.id, [chatWake, sideWake]);
    for (const waitId of [chatWait, sideWait]) recheck(waitId, 0);
    await Promise.all(forks.splice(0));
    assert.deepEqual([wakeOf(chatWait), wakeOf(sideWait)], [chatWake, sideWake], "A run wakes a wait once.");
    assert.ok(routineMessages() <= messages, "A run sends one message to each chat.");
    for (const waitId of [chatWait, sideWait]) waits.cancel(owner.id, waitId);

    const failed = await start();
    const failedWait = await openWait("Check it again.");
    await endRun(owner.id, failed.deliveryId, "failed", "The build server is down.");
    const failedPrompt = promptText(owner.id, wakeOf(failedWait) ?? "");
    assert.ok(failedPrompt.includes("The run failed.") && failedPrompt.includes("The build server is down."));
    waits.cancel(owner.id, failedWait);

    const stopped = await start();
    const stoppedWait = await openWait("Check it one more time.");
    await runCauseEffect(scheduler.stopRun({ agentId: owner.id, routineId: check.id, runId: stopped.run.id }));
    await Promise.all(forks.splice(0));
    assert.ok(promptText(owner.id, wakeOf(stoppedWait) ?? "").includes("The run was stopped"));
    waits.cancel(owner.id, stoppedWait);

    const routineRef = { agentId: owner.id, routineId: check.id };
    scheduler.update({ ...routineRef, active: true });
    await runCauseEffect(scheduler.runWithPayload({ ...routineRef, payload: "", source: "test" }));
    const pausedWait = await openWait("Check it before the pause.");
    scheduler.update({ ...routineRef, active: false });
    await Promise.all(forks.splice(0));
    assert.ok(promptText(owner.id, wakeOf(pausedWait) ?? "").includes("The run was stopped"));
    waits.cancel(owner.id, pausedWait);

    const removed = scheduler.create(
      parseCreateRoutine({
        agentId: owner.id,
        name: "Old check",
        instruction: "Check the old build.",
        active: false,
        timezone: "UTC",
        schedule: { kind: "custom", expression: "0 9 * * *" },
      }),
      { recordConversationEvent: false },
    );
    const removedRef = { agentId: owner.id, routineId: removed.id };
    await runCauseEffect(scheduler.runWithPayload({ ...removedRef, payload: "", source: "test" }));
    const removedWait = await openWait("Check the old build.");
    await runCauseEffect(scheduler.delete(removedRef));
    await Promise.all(forks.splice(0));
    assert.equal(wakeOf(removedWait), null, "A deleted routine sends no message.");
    waits.cancel(owner.id, removedWait);

    const quick = await start();
    await endRun(owner.id, quick.deliveryId, "completed");
    const endedAt = Date.parse(scheduler.listRuns({ agentId: owner.id, routineId: check.id })[0]?.updatedAt ?? "");
    const quickWait = await openWait("Check the fast build.");
    recheck(quickWait, endedAt + 1);
    await Promise.all(forks.splice(0));
    assert.equal(wakeOf(quickWait), null, "A run that ended before the turn does not wake its wait.");
    recheck(quickWait, endedAt);
    await Promise.all(forks.splice(0));
    assert.ok(promptText(owner.id, wakeOf(quickWait) ?? "").includes("The run completed."));
    waits.cancel(owner.id, quickWait);

    const own = await start();
    const ownWait = String(awaitEvent(owner.id, owner.threadId ?? "", own.turnId, "The next run").value.waitId);
    await endRun(owner.id, own.deliveryId, "completed");
    assert.equal(wakeOf(ownWait), null, "A run does not wake the wait that it opened.");

    const scripted = await start("script");
    const laterWait = await openWait("Tell me about the next event.");
    await endRun(owner.id, scripted.deliveryId, "completed");
    assert.equal(wakeOf(laterWait), null, "A script event does not wake a wait that opened after it.");
    return { chatPrompt: prompts[0], failedPrompt };
  });

  await step("A run that ends or starts while an earlier wake is open still continues the wait", async () => {
    const owner = await runCauseEffect(
      store.createAgent({ name: "Overlap", description: "Overlaps runs", avatarSeed: "overlap-run", avatarHue: null }),
    );
    const make = (name: string) =>
      scheduler.create(
        parseCreateRoutine({
          agentId: owner.id,
          name,
          instruction: `Do ${name}.`,
          active: false,
          timezone: "UTC",
          schedule: { kind: "custom", expression: "0 9 * * *" },
        }),
        { recordConversationEvent: false },
      );
    const [build, lint] = [make("Build"), make("Lint")];
    const begin = async (deliveryId: string) => {
      await runCauseEffect(mailbox.markStarting(deliveryId));
      await runCauseEffect(mailbox.markRunning(deliveryId, `overlap-turn-${++turn}`));
    };
    const start = async (routineId: string, source: "test" | "script" = "test", waitId?: string) => {
      const run = await runCauseEffect(
        scheduler.runWithPayload({
          agentId: owner.id,
          routineId,
          payload: source,
          source,
          ...(waitId ? { waitId } : {}),
        }),
      );
      assert.ok(run.deliveryId);
      await begin(run.deliveryId);
      return run.deliveryId;
    };
    const openWait = async (text: string) => {
      const turnId = await requestInTurn(owner.id, text);
      return String(awaitEvent(owner.id, owner.threadId ?? "", turnId, text).value.waitId);
    };
    const wakeOf = (waitId: string) =>
      waits.list(owner.id).waits.find((wait) => wait.id === waitId)?.wakeDeliveryId ?? "";
    const names = (deliveryId: string) => mailbox.getDelivery(deliveryId)?.delivery.sender;
    const routineOf = (deliveryId: string) => {
      const sender = names(deliveryId);
      return sender?.kind === "routine" ? sender.routineId : null;
    };

    const buildRun = await start(build.id);
    const lintRun = await start(lint.id);
    const [both, second] = [await openWait("Release after both checks."), await openWait("Tell me the results.")];
    await endRun(owner.id, buildRun, "completed");
    const buildWake = wakeOf(both);
    assert.equal(routineOf(buildWake), build.id);
    assert.equal(wakeOf(second), buildWake, "Two waits of one chat share one message.");
    await begin(buildWake);
    await endRun(owner.id, lintRun, "failed", "Lint found 3 errors.");
    assert.equal(wakeOf(both), buildWake, "A run does not replace a wake that is in progress.");
    await endRun(owner.id, buildWake, "completed");
    const lintWake = wakeOf(both);
    assert.equal(routineOf(lintWake), lint.id, "The other run continues the wait after the first wake.");
    assert.ok(promptText(owner.id, lintWake).includes("Lint found 3 errors."));
    await begin(lintWake);
    await endRun(owner.id, lintWake, "completed");
    assert.equal(wakeOf(both), lintWake, "No run wakes the wait a second time.");
    waits.cancel(owner.id, second);

    for (const source of ["test", "script"] as const) {
      const first = await start(build.id);
      const wake = wakeOf(both);
      assert.equal(routineOf(wake), build.id, "A new run wakes the wait at its start.");
      await begin(wake);
      const next = await start(build.id, source, source === "script" ? both : undefined);
      assert.equal(wakeOf(both), wake);
      await endRun(owner.id, wake, "completed");
      await endRun(owner.id, first, "completed");
      assert.equal(wakeOf(both), wake, "The run that already woke the wait does not wake it again.");
      await endRun(owner.id, next, "completed");
      const nextWake = wakeOf(both);
      assert.notEqual(nextWake, wake, `A ${source} run that started during the wake continues the wait.`);
      assert.ok(promptText(owner.id, nextWake).includes("The run completed."));
      await begin(nextWake);
      await endRun(owner.id, nextWake, "completed");
      assert.equal(wakeOf(both), nextWake);
    }
    const failing = await start(build.id);
    const failingLint = await start(lint.id);
    const failedWake = wakeOf(both);
    await begin(failedWake);
    await endRun(owner.id, failedWake, "failed", "The provider stopped.");
    await endRun(owner.id, failing, "completed");
    await runCauseEffect(mailbox.requeueFailed(failedWake));
    await begin(failedWake);
    await endRun(owner.id, failingLint, "completed");
    assert.equal(wakeOf(both), failedWake, "A wake that runs again is in progress.");
    await endRun(owner.id, failedWake, "completed");
    const retriedWake = wakeOf(both);
    assert.equal(routineOf(retriedWake), lint.id, "The check runs again after a wake that was sent again.");
    await begin(retriedWake);
    await endRun(owner.id, retriedWake, "completed");

    const later = await openWait("Tell me about the next run.");
    scheduler = createScheduler();
    await endRun(owner.id, retriedWake, "completed");
    assert.equal(wakeOf(later), "", "After a restart, an old run does not wake a newer wait.");
    assert.equal(wakeOf(both), retriedWake, "After a restart, no run wakes the wait again.");
    waits.cancel(owner.id, later);
    waits.cancel(owner.id, both);
    assert.ok(!promptText(owner.id, lintWake).includes("Perform the task below now"), "A closed wait runs no task.");
    return { waits: waits.list(owner.id).waits.length };
  });

  await step("The second step of a workflow run for one agent keeps its own state", async () => {
    const step = (id: string, second: number, status: "completed" | "failed"): ConversationMessage => ({
      id,
      turnId: `${id}-turn`,
      author: "user",
      source: "routine",
      text: `Do ${id}.`,
      status: status === "failed" ? "failed" : "completed",
      createdAt: new Date(Date.UTC(2026, 0, 5, 9, 0, second)).toISOString(),
      itemType: "routine",
      delivery: { id, status, position: null },
      routine: { routineId: "workflow-1", runId: "workflow-run-1", name: "Release", scheduledFor: "" },
    });
    const messages = [step("step-1", 1, "completed"), step("step-2", 5, "failed")];
    const markers = projectChatMessages(messages).filter((row) => row.kind === "routine");
    assert.deepEqual(
      markers.map((marker) => [marker.id, marker.event]),
      [["routine:step-2", "failed"]],
    );
    const wake = (id: string, second: number): ConversationMessage => ({
      ...step(id, second, "completed"),
      text: "Check the build.",
    });
    const request: ConversationMessage = {
      id: "request",
      author: "user",
      source: "user",
      text: "Tell me about the build.",
      status: "completed",
      createdAt: new Date(Date.UTC(2026, 0, 5, 9, 0, 3)).toISOString(),
    };
    const answerOf = (id: string, second: number): ConversationMessage => ({
      id: `${id}-answer`,
      turnId: `${id}-turn`,
      author: "assistant",
      text: `Answer of ${id}.`,
      status: "completed",
      createdAt: new Date(Date.UTC(2026, 0, 5, 9, 0, second)).toISOString(),
      itemType: "final_answer",
    });
    const cardless = [wake("wake-1", 1), answerOf("wake-1", 2), request, wake("wake-2", 4), answerOf("wake-2", 5)].map(
      (message) => toAgentMessage(message),
    );
    assert.deepEqual(
      placeRoutineRunTurns(
        summarizeRoutineRunMessages(cardless),
        routineRunTurnMessages(cardless, cardless),
        new Map(),
      ).flatMap((row) => (row.actionMarker ? [] : [row.body])),
      ["Answer of wake-1.", "Tell me about the build.", "Answer of wake-2."],
      "With no card, the answer of a second wake stays after the request.",
    );
    const desktop = messages.map((message) => toAgentMessage(message));
    assert.equal(classicThreadRows(desktop, "codex").length, 2, "A thread shows each step.");
    assert.equal(routineRunTurnMessages(desktop, [{ body: "Step 2 failed.", turnId: "step-2-turn" }]).size, 1);
    return { markers: markers.length };
  });

  await step("The message that continues a wait leaves the card of its run as it is", async () => {
    const at = (second: number) => new Date(Date.UTC(2026, 0, 5, 9, 0, second)).toISOString();
    const run = { id: "run-1", routineId: "routine-1", name: "Build check" };
    const messages: ConversationMessage[] = [
      {
        id: routineCardMessageId(run.id),
        author: "system",
        source: "system",
        text: run.name,
        status: "completed",
        createdAt: at(1),
        itemType: routineRunConversationEventItemType("failed", run.routineId, run.id),
        routine: { routineId: run.routineId, runId: run.id, name: run.name, scheduledFor: at(0) },
      },
      {
        id: routineReportMessageId(run.id),
        author: "assistant",
        source: "assistant",
        text: "The build failed.",
        status: "completed",
        createdAt: at(8),
      },
      {
        id: "wake",
        turnId: "wake-turn",
        author: "user",
        source: "routine",
        text: "Check the build.",
        status: "completed",
        createdAt: at(9),
        itemType: "routine",
        delivery: { id: "wake", status: "completed", position: null },
        routine: { routineId: run.routineId, runId: run.id, name: run.name, scheduledFor: at(0) },
      },
      {
        id: "answer",
        turnId: "wake-turn",
        author: "assistant",
        text: "I did not deploy.",
        status: "completed",
        createdAt: at(10),
        itemType: "final_answer",
      },
    ];
    const desktop = messages.map((message) => toAgentMessage(message));
    const rows = placeRoutineRunTurns(
      summarizeRoutineRunMessages(desktop),
      routineRunTurnMessages(desktop, desktop),
      new Map(),
    );
    for (const shown of [rows, classicThreadRows(desktop, "codex")])
      assert.deepEqual(
        shown.map((row) => (row.actionMarker?.kind === "routine-run" ? row.actionMarker.status : row.body)),
        ["failed", "The build failed.", "I did not deploy."],
      );
    const markers = projectChatMessages(messages).filter((row) => row.kind === "routine");
    assert.deepEqual(
      markers.map((marker) => [marker.id, marker.event]),
      [[routineCardMessageId(run.id), "failed"]],
    );
    return { rows: rows.length };
  });

  const delegated = tasks.create(agent.id, "Check the logs", "agent");

  const delegatedWait = await step("A side thread that the agent started opens a wait", async () => {
    assert.equal(tasks.isSideThread(agent.id, delegated.taskId), true);
    const briefTurn = await requestInTurn(
      agent.id,
      "Check the logs after the alert and report.",
      delegated.taskId,
      "agent",
    );
    const opened = awaitEvent(agent.id, delegated.threadId, briefTurn, "Log check runs");
    assert.equal(opened.success, true, "await_event works in a side thread that the agent started.");
    const waitId = String(opened.value.waitId);
    assert.equal(waits.sideThreadOfWait(agent.id, waitId), delegated.taskId);
    return { taskId: delegated.taskId, waitId };
  });

  await step("A routine run continues the wait in the side thread that the agent started", async () => {
    const run = await runCauseEffect(
      scheduler.runWithPayload({ agentId: agent.id, routineId: routine.id, payload: "logs ok", source: "script" }),
    );
    const workerId = threads.threadForRoutine(agent.id, routine.id)?.taskId;
    assert.ok(workerId);
    assert.equal(deliveryTask(run.deliveryId), workerId, "The run has its own thread.");
    const wait = waits.list(agent.id).waits.find((item) => item.id === delegatedWait.waitId);
    assert.ok(wait?.wakeDeliveryId && wait.wakeDeliveryId !== run.deliveryId, "The side thread gets its own message.");
    assert.equal(deliveryTask(wait.wakeDeliveryId), delegated.taskId);
    const sidePrompt = promptText(agent.id, wait.wakeDeliveryId);
    assert.ok(sidePrompt.includes(delegatedWait.waitId), "The side-thread turn names its wait.");
    assert.ok(!sidePrompt.includes("Perform the task below now"), "The side-thread turn does not run the routine.");
    await finish(agent.id, [run.deliveryId, wait.wakeDeliveryId]);
    return { runDelivery: run.deliveryId, sideDelivery: wait.wakeDeliveryId };
  });

  await step("A closed side thread that the agent started opens again when its wait wakes", async () => {
    threads.close(delegated.taskId);
    const run = await runCauseEffect(
      scheduler.runWithPayload({
        agentId: agent.id,
        routineId: routine.id,
        payload: "logs ok",
        source: "script",
        waitId: delegatedWait.waitId,
      }),
    );
    assert.equal(deliveryTask(run.deliveryId), delegated.taskId, "The run goes to the side thread.");
    assert.equal(threads.task(delegated.taskId)?.closedAt, null, "The side thread is open again.");
    await finish(agent.id, [run.deliveryId]);
    return { runDelivery: run.deliveryId };
  });

  await step("A routine thread is not a side thread for waits", async () => {
    const routineThread = tasks.routineThread(agent.id, routine.id, "Build finished");
    assert.ok(routineThread, "The routine thread exists.");
    assert.equal(tasks.isSideThread(agent.id, routineThread.taskId), false);
    return { taskId: routineThread.taskId };
  });

  await step("With no free place for side threads, the wait continues in the run's place", async () => {
    threads.close(delegated.taskId);
    const open = threads.openTaskIds(agent.id, "ordinary").length;
    for (let index = open; index < INPUT_LIMITS.agentTasks; index += 1)
      tasks.create(agent.id, `Filler ${index}`, "user");
    assert.equal(tasks.waitThread(agent.id, delegated.taskId), null, "The closed side thread cannot open.");
    const run = await runCauseEffect(
      scheduler.runWithPayload({
        agentId: agent.id,
        routineId: routine.id,
        payload: "logs ok",
        source: "script",
        waitId: delegatedWait.waitId,
      }),
    );
    const workerId = threads.threadForRoutine(agent.id, routine.id)?.taskId;
    assert.ok(workerId);
    assert.equal(deliveryTask(run.deliveryId), workerId, "The run has its own thread.");
    assert.deepEqual(
      waits.wokenBy(run.deliveryId ?? "").map((wait) => wait.id),
      [delegatedWait.waitId],
      "The run continues the wait.",
    );
    await finish(agent.id, [run.deliveryId]);
    return { runDelivery: run.deliveryId };
  });

  await step("An older client can omit runIn and still run a schedule in chat", async () => {
    const saved = scheduler.create(
      parseCreateRoutine({
        agentId: agent.id,
        name: "Old client default",
        instruction: "Confirm the release.",
        active: false,
        timezone: "UTC",
        schedule: { kind: "daily", time: "15:30" },
      }),
      { legacyChat: true },
    );
    const ref = { agentId: agent.id, routineId: saved.id };
    scheduler.update({ ...ref, name: "Old client renamed" });
    assert.ok(scheduler.mainChatRoutineIds(agent.id).has(saved.id));
    const run = await runCauseEffect(scheduler.runWithPayload({ ...ref, payload: "", source: "test" }));
    assert.equal(deliveryTask(run.deliveryId), null);
    await runCauseEffect(scheduler.stopRun({ ...ref, runId: run.id }));
    return { delivery: run.deliveryId };
  });

  await step("Only idle routine threads make room for a new run", async () => {
    const owner = await runCauseEffect(
      store.createAgent({
        name: "Capacity",
        description: "Checks the thread limit",
        avatarSeed: "capacity",
        avatarHue: null,
      }),
    );
    const personal = Array.from({ length: INPUT_LIMITS.agentTasks - 2 }, (_, index) =>
      tasks.create(owner.id, `Personal ${index}`, "user"),
    );
    const openSaved = (index: number) => {
      const task = tasks.routineThread(owner.id, `opened-${index}`, `Saved ${index}`);
      assert.ok(task);
      scheduler.cards.rememberThreadOpen(task.threadId, "reader");
      return task;
    };
    for (let index = 0; index < INPUT_LIMITS.agentRoutines - 2; index++) openSaved(index);
    const routines = new AgentRoutineStore(database);
    const preparing = scheduler.create({
      agentId: owner.id,
      name: "First",
      instruction: "Confirm the build.",
      active: false,
      timezone: "UTC",
      schedule: { kind: "daily", time: "07:00" },
    });
    const pending = routines.createRun(preparing, null, "test", new Date().toISOString());
    const first = tasks.routineThread(owner.id, preparing.id, preparing.name);
    const concurrent = tasks.routineThread(owner.id, "concurrent", "Concurrent");
    assert.ok(first && concurrent);
    assert.equal(threads.task(first.taskId)?.closedAt, null, "A run waiting for a delivery lost its thread.");
    tasks.close(concurrent);
    await runCauseEffect(scheduler.stopRun({ agentId: owner.id, routineId: preparing.id, runId: pending.id }));
    const second = tasks.routineThread(owner.id, "second", "Second");
    assert.ok(first && second);
    assert.ok(threads.task(first.taskId)?.closedAt);
    assert.equal(tasks.routineThread(owner.id, preparing.id, preparing.name)?.threadId, first.threadId);
    assert.ok(threads.task(second.taskId)?.closedAt);
    scheduler.cards.rememberThreadOpen(first.threadId, "reader");
    const third = tasks.routineThread(owner.id, "third", "Third");
    assert.ok(third);
    assert.equal(threads.task(first.taskId)?.closedAt, null);
    tasks.close(third);
    tasks.rename(first, "Keep this thread");
    personal.push(tasks.create(owner.id, "Last personal thread", "user"));
    const full = scheduler.create(
      parseCreateRoutine({
        agentId: owner.id,
        name: "At capacity",
        instruction: "Check the build.",
        active: false,
        timezone: "UTC",
        schedule: { kind: "daily", time: "09:00" },
      }),
    );
    const ref = { agentId: owner.id, routineId: full.id };
    personal.push(tasks.create(owner.id, "Personal at capacity", "user"));
    const atLimit = await runCauseEffect(scheduler.runWithPayload({ ...ref, payload: "", source: "test" }));
    const background = threads.threadForRoutine(owner.id, full.id);
    assert.ok(background && atLimit.deliveryId);
    assert.equal(deliveryTask(atLimit.deliveryId), background.taskId);
    assert.equal(personal.length, INPUT_LIMITS.agentTasks);
    for (const task of personal) threadsWaitingForUser.add(task.threadId);
    assert.throws(() => tasks.create(owner.id, "One too many", "user"), AgentThreadLimitError);
    threadsWaitingForUser.clear();
    const snapshot = tasks.snapshot(owner.id);
    assert.ok(isAgentTasksSnapshot(snapshot));
    assert.equal(snapshot.tasks.length, INPUT_LIMITS.agentTasks + INPUT_LIMITS.agentRoutines);
    assert.ok(personal.every((entry) => snapshot.tasks.some((task) => task.id === entry.taskId)));
    assert.ok(snapshot.tasks.some((task) => task.id === background.taskId));
    await runCauseEffect(scheduler.stopRun({ ...ref, runId: atLimit.id }));
    assert.ok(threads.task(background.taskId)?.closedAt);
    const last = openSaved(INPUT_LIMITS.agentRoutines - 2);
    assert.ok(isAgentTasksSnapshot(tasks.snapshot(owner.id)));
    await assert.rejects(runCauseEffect(scheduler.runWithPayload({ ...ref, payload: "", source: "test" })));
    const run = scheduler.listRuns(ref)[0];
    assert.equal(run?.status, "failed");
    assert.equal(run.deliveryId, null);
    assert.equal(threads.task(first.taskId)?.closedAt, null);
    assert.ok(personal.every((task) => threads.task(task.taskId)?.closedAt === null));
    tasks.close(last);
    const retry = await runCauseEffect(scheduler.runWithPayload({ ...ref, payload: "", source: "test" }));
    assert.equal(deliveryTask(retry.deliveryId), threads.threadForRoutine(owner.id, full.id)?.taskId);
    assert.equal(deliveryTask(retry.deliveryId), background.taskId);
    assert.ok(personal.every((task) => threads.task(task.taskId)?.closedAt === null));
    return { personal: personal.length, atCapacity: run.status, retry: retry.status };
  });

  report.passed = true;
} finally {
  timer.dispose();
  conversation.dispose();
  database.close();
  await rm(root, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`Report: ${join(OUT, "report.json")}\n`);
}
