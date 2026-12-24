import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  type AgentSummary,
  CHANNEL_ASSIGNMENT_LIMIT,
  CHANNEL_ASSIGNMENT_LIMIT_ERROR,
  type ChannelMessage,
  type ChannelTask,
  type ConversationSnapshot,
  isChannelHandoff,
  parseChannelCommand,
} from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { ChannelImages } from "../src/backend/channel-images";
import { ChannelService } from "../src/backend/channel-service";
import type { ChannelAssignment } from "../src/backend/channel-store";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { MailboxStore } from "../src/backend/mailbox-store";
import { OpenBotDatabase } from "../src/backend/openbot-database";

const OUT = resolve(import.meta.dirname, "../.openbot-build/channel-follow-up-budget-e2e");
const PERSON = { id: "member-e2e", name: "Owner" };
const WAIT_MS = 5_000;
const PARENT_CHANGED = "The parent request changed.";

interface CaseReport {
  rootAssignmentCountBefore: number;
  rootAssignmentCountAfter: number;
  rootRevisionBefore?: number;
  rootRevisionAfter?: number;
  subtaskStates: string[];
  subtaskErrors: (string | null)[];
}
interface Report {
  cases: Record<string, CaseReport>;
  guard: {
    acceptedHandoffs: number;
    shownHandoffs: number;
    handoffsWithQuote: number;
    ninthAccepted: boolean | null;
    rootState: string;
    rootError: string | null;
    refusedLimits: number[];
    raisedLimit: number | null;
    acceptedAfterRaise: number;
    refusedAfterRaise: boolean;
    countAfterRaise: number;
  } | null;
  replacements: Record<string, { owner: string | null; state: string; error: string | null }[]>;
  repliesToAnotherAgent: Record<string, { interrupted: string[]; tasks: { owner: string | null; state: string }[] }>;
  lateResultFile?: { beforeFollowUp: string[]; whileNextTurnWaits: string[]; afterResultDelete: string[] };
  passed: boolean;
  failure?: string;
}
const report: Report = { cases: {}, guard: null, replacements: {}, repliesToAnotherAgent: {}, passed: false };

const agent = (id: string, name: string): AgentSummary => ({
  id,
  name,
  title: "",
  description: "",
  notifications: false,
  provider: "codex",
  model: "gpt-5.5",
  reasoningEffort: "medium",
  threadId: null,
  workspacePath: "/workspace",
  preview: "",
  updatedAt: null,
  avatarSeed: id,
  avatarHue: null,
  avatarUrl: null,
});
const lead = agent("agent-lead", "Chief of Staff");
const writer = agent("agent-writer", "Ana");
const reviewer = agent("agent-reviewer", "Ben");
const agents = [lead, writer, reviewer];

const directory = await mkdtemp(join(tmpdir(), "openbot-channel-follow-up-budget-"));
const database = new OpenBotDatabase(directory);
let channels: ChannelService | null = null;
let routingAnswer = "";
let routingCalls = 0;
let interrupted: string[] = [];
let limitedAgentId: string | null = null;

const active = (assignment: ChannelAssignment) =>
  assignment.state === "starting" || assignment.state === "running" || assignment.state === "queued";

async function until<T>(read: () => T | undefined, what: string): Promise<T> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
    await new Promise((done) => setImmediate(done));
  }
}

try {
  await Effect.runPromise(database.initialize());
  const service = new ChannelService(
    database,
    new MailboxStore(directory, join(directory, "shared"), database),
    new ChannelImages(join(directory, "channel-images")),
    {
      agents: () => agents,
      generate: () =>
        Effect.sync(() => {
          routingCalls += 1;
          return routingAnswer;
        }),
      schedule: () => {},
      interrupt: (agentId) =>
        Effect.sync(() => {
          interrupted.push(agentId);
        }),
      busy: () => false,
      usageLimited: (agentId) => agentId === limitedAgentId,
      channelTurnLimit: () => 10,
      changed: () => {},
      error: (error) => {
        throw error;
      },
    },
  );
  channels = service;

  const send = (channelId: string, text: string, replyToMessageId: string | null) =>
    runCauseEffect(
      service.command(
        {
          type: "send",
          operationId: randomUUID(),
          channelId,
          text,
          recipientAgentId: null,
          replyToMessageId,
          attachmentDraftIds: [],
        },
        PERSON,
      ),
    );

  const agentMessage = (channelId: string, taskId: string, author: AgentSummary, text: string): ChannelMessage => {
    const id = randomUUID();
    return {
      id,
      channelId,
      taskId,
      author: { kind: "agent", id: author.id, name: author.name },
      sequence: 0,
      superseded: false,
      message: { id, text, author: "system", createdAt: new Date().toISOString(), status: "completed" },
    };
  };

  const startTask = async (name: string) => {
    const channelId = randomUUID();
    await runCauseEffect(
      service.command(
        {
          type: "save",
          operationId: randomUUID(),
          channelId,
          draft: {
            name,
            title: "Prepare the launch",
            instructions: "",
            members: agents.map((item) => ({ agentId: item.id })),
            leadAgentId: lead.id,
          },
        },
        PERSON,
      ),
    );
    await runCauseEffect(
      service.command(
        {
          type: "send",
          operationId: randomUUID(),
          channelId,
          text: "Prepare the launch notes with the team.",
          recipientAgentId: lead.id,
          replyToMessageId: null,
          attachmentDraftIds: [],
        },
        PERSON,
      ),
    );
    const root = await until(
      () => service.store.tasks(channelId).find((task) => task.parentTaskId === null),
      "the first request",
    );
    const leadTurn = await until(
      () => service.store.assignments(channelId).find((item) => item.taskId === root.id && active(item)),
      "the lead's first turn",
    );
    return { channelId, root, leadTurn };
  };

  const withSubtasks = async (name: string, rootPatch: Partial<ChannelTask>) => {
    const { channelId, root, leadTurn } = await startTask(name);
    const subtask = (owner: AgentSummary, instruction: string): ChannelTask => ({
      ...root,
      id: randomUUID(),
      parentTaskId: root.id,
      ownerAgentId: owner.id,
      instruction,
      sourceMessageIds: [],
      dependencies: [],
      state: "queued",
      error: null,
      revision: 1,
      assignmentCount: 0,
    });
    const subtasks = [subtask(writer, "Write the launch notes."), subtask(reviewer, "Check the launch date.")];
    const rootMessage = agentMessage(channelId, root.id, lead, "I gave the notes and the date check to the team.");
    const subtaskMessage = agentMessage(channelId, subtasks[0]?.id ?? "", writer, "I started the launch notes.");
    const storedRoot: ChannelTask = {
      ...root,
      state: "waiting",
      dependencies: subtasks.map((item) => item.id),
      ...rootPatch,
    };
    service.store.update(service.store.get(channelId), {
      tasks: [storedRoot, ...subtasks],
      assignments: [{ ...leadTurn, state: "completed" }],
      messages: [rootMessage, subtaskMessage],
    });
    return { channelId, root: storedRoot, subtasks, rootMessage, subtaskMessage };
  };

  const settle = (channelId: string) =>
    service.store.update(service.store.get(channelId), {
      assignments: service.store
        .assignments(channelId)
        .filter(active)
        .map((item) => ({ ...item, state: "completed" as const })),
    });

  const outcome = (
    channelId: string,
    before: ChannelTask,
    subtaskIds: readonly string[],
    after = service.store.tasks(channelId),
  ): CaseReport => {
    const root = after.find((task) => task.id === before.id);
    assert.ok(root, "The root task is gone.");
    const subtasks = subtaskIds.map((id) => after.find((task) => task.id === id));
    return {
      rootAssignmentCountBefore: before.assignmentCount,
      rootAssignmentCountAfter: root.assignmentCount,
      rootRevisionBefore: before.revision,
      rootRevisionAfter: root.revision,
      subtaskStates: subtasks.map((task) => task?.state ?? "missing"),
      subtaskErrors: subtasks.map((task) => task?.error ?? null),
    };
  };

  const limitStopped = await withSubtasks("Typed continue", {
    state: "paused",
    error: CHANNEL_ASSIGNMENT_LIMIT_ERROR,
    assignmentCount: CHANNEL_ASSIGNMENT_LIMIT,
  });
  await send(limitStopped.channelId, "continue", null);
  await until(
    () =>
      service.store
        .tasks(limitStopped.channelId)
        .find((task) => task.id === limitStopped.root.id && task.state !== "paused"),
    "the root to continue",
  );
  report.cases.typedContinue = outcome(limitStopped.channelId, limitStopped.root, []);
  assert.equal(report.cases.typedContinue.rootAssignmentCountAfter, 0, "A typed continue kept the assignment count.");
  settle(limitStopped.channelId);

  const replyRoot = await withSubtasks("Reply to the lead", { assignmentCount: 3 });
  await send(replyRoot.channelId, "Please also add the pricing.", replyRoot.rootMessage.id);
  await until(
    () =>
      service.store
        .tasks(replyRoot.channelId)
        .find((task) => task.id === replyRoot.root.id && task.state !== "waiting"),
    "the root to take the follow-up",
  );
  report.cases.replyToRoot = outcome(
    replyRoot.channelId,
    replyRoot.root,
    replyRoot.subtasks.map((task) => task.id),
  );
  assert.equal(report.cases.replyToRoot.rootAssignmentCountAfter, 0, "A follow-up to the lead kept the count.");
  assert.deepEqual(report.cases.replyToRoot.subtaskErrors, [PARENT_CHANGED, PARENT_CHANGED]);
  settle(replyRoot.channelId);

  const replySubtask = await withSubtasks("Reply to a member", { assignmentCount: 5 });
  await send(replySubtask.channelId, "Make the notes shorter.", replySubtask.subtaskMessage.id);
  await until(
    () =>
      service.store
        .assignments(replySubtask.channelId)
        .find((item) => item.taskId === replySubtask.subtasks[0]?.id && active(item)),
    "the subtask to take the follow-up",
  );
  report.cases.replyToSubtask = outcome(replySubtask.channelId, replySubtask.root, [
    replySubtask.subtasks[0]?.id ?? "",
  ]);
  assert.equal(report.cases.replyToSubtask.rootAssignmentCountAfter, 0, "A follow-up to a member kept the count.");
  assert.equal(
    report.cases.replyToSubtask.rootRevisionAfter,
    replySubtask.root.revision,
    "The reset changed the revision of the root, so its running turn would be stale.",
  );
  settle(replySubtask.channelId);

  const routed = await withSubtasks("Routed follow-up", { assignmentCount: 6 });
  routingAnswer = JSON.stringify({ taskId: routed.root.id });
  const routedCalls = routingCalls;
  await send(routed.channelId, "Add a pricing table too.", null);
  const routedTasks = await until(() => {
    const tasks = service.store.tasks(routed.channelId);
    return tasks.find((task) => task.id === routed.root.id)?.state === "queued" ? tasks : undefined;
  }, "the lead to route the follow-up to the open task");
  assert.equal(routingCalls, routedCalls + 1, "The follow-up did not go through lead routing.");
  report.cases.leadRouting = outcome(
    routed.channelId,
    routed.root,
    routed.subtasks.map((task) => task.id),
    routedTasks,
  );
  assert.equal(report.cases.leadRouting.rootAssignmentCountAfter, 0, "A routed follow-up kept the count.");
  assert.deepEqual(report.cases.leadRouting.subtaskErrors, [PARENT_CHANGED, PARENT_CHANGED]);
  settle(routed.channelId);

  const routine = await withSubtasks("Routine request", { assignmentCount: 4 });
  routingAnswer = JSON.stringify({ taskId: routine.root.id });
  const routineCalls = routingCalls;
  await runCauseEffect(
    service.command(
      {
        type: "request",
        operationId: randomUUID(),
        channelId: routine.channelId,
        text: "Check the launch notes again.",
        recipientAgentId: null,
        requestMessageId: randomUUID(),
        origin: { kind: "routine", routineId: "routine-e2e", routineName: "Daily check", runId: randomUUID() },
      },
      PERSON,
    ),
  );
  const routineTasks = await until(() => {
    const tasks = service.store.tasks(routine.channelId);
    return routingCalls > routineCalls && tasks.find((task) => task.id === routine.root.id)?.state === "queued"
      ? tasks
      : undefined;
  }, "the lead to route the routine request to the open task");
  report.cases.routineRequest = outcome(routine.channelId, routine.root, [], routineTasks);
  assert.equal(report.cases.routineRequest.rootAssignmentCountAfter, 4, "A routine request reset the count.");
  settle(routine.channelId);

  const nameAnotherAgent = async (name: string, channelId: string, text: string, replyToMessageId: string) => {
    interrupted = [];
    await send(channelId, text, replyToMessageId);
    const tasks = service.store.tasks(channelId);
    report.repliesToAnotherAgent[name] = {
      interrupted,
      tasks: tasks.map((task) => ({ owner: task.ownerAgentId, state: task.state })),
    };
    return tasks;
  };

  const busy = await startTask("Reply that names another agent");
  const busyNote = agentMessage(busy.channelId, busy.root.id, lead, "I am preparing the launch notes.");
  const busyRoot: ChannelTask = { ...busy.root, state: "running" };
  service.store.update(service.store.get(busy.channelId), {
    tasks: [busyRoot],
    assignments: [{ ...busy.leadTurn, state: "running", turnId: randomUUID() }],
    messages: [busyNote],
  });
  for (const [name, replyToMessageId] of [
    ["replyToAgentMessage", busyNote.id],
    ["replyToOwnRequest", busy.root.requestMessageId],
  ] as const) {
    const before = service.store.tasks(busy.channelId).length;
    const tasks = await nameAnotherAgent(name, busy.channelId, "@Ana check the numbers.", replyToMessageId);
    assert.deepEqual(interrupted, [], "A message to another agent stopped the agent that works.");
    assert.equal(tasks.find((task) => task.id === busy.root.id)?.ownerAgentId, lead.id);
    assert.equal(tasks.find((task) => task.id === busy.root.id)?.revision, busyRoot.revision);
    assert.equal(tasks.length, before + 1, "The named agent got no task of its own.");
    assert.equal(tasks.filter((task) => task.ownerAgentId === writer.id).length, before);
  }
  settle(busy.channelId);

  const shared = await withSubtasks("Reply to the lead that names a member", {});
  const sharedTasks = await nameAnotherAgent(
    "replyToLeadNamesMember",
    shared.channelId,
    "@Ana make the notes shorter.",
    shared.rootMessage.id,
  );
  const sharedRoot = sharedTasks.find((task) => task.id === shared.root.id);
  assert.equal(sharedTasks.length, 3, "The member got a second task beside its own part.");
  assert.equal(sharedRoot?.ownerAgentId, lead.id);
  assert.equal(sharedRoot?.state, "waiting");
  assert.deepEqual(sharedRoot?.dependencies, shared.root.dependencies);
  assert.ok(sharedTasks.find((task) => task.id === shared.subtasks[0]?.id)?.sourceMessageIds.length);
  assert.equal(sharedTasks.find((task) => task.id === shared.subtasks[1]?.id)?.error, null);
  settle(shared.channelId);

  const ordered = await withSubtasks("Reply to the lead that names a member who waits", {});
  const [notes, dateCheck] = ordered.subtasks;
  assert.ok(notes && dateCheck);
  service.store.update(service.store.get(ordered.channelId), {
    tasks: [{ ...notes, dependencies: [dateCheck.id] }],
  });
  const orderedTasks = await nameAnotherAgent(
    "replyToLeadNamesWaitingMember",
    ordered.channelId,
    "@Ana make the notes shorter.",
    ordered.rootMessage.id,
  );
  await until(
    () => service.store.assignments(ordered.channelId).find((item) => item.taskId === dateCheck.id && active(item)),
    "the first part to start",
  );
  assert.equal(orderedTasks.length, 3);
  assert.deepEqual(orderedTasks.find((task) => task.id === notes.id)?.dependencies, [dateCheck.id]);
  assert.equal(
    service.store.assignments(ordered.channelId).some((item) => item.taskId === notes.id),
    false,
    "The named member started before the part that it waits for.",
  );
  settle(ordered.channelId);

  const stopped = await startTask("Reply that moves a stopped task");
  service.store.update(service.store.get(stopped.channelId), {
    tasks: [{ ...stopped.root, state: "paused" }],
    assignments: [{ ...stopped.leadTurn, state: "interrupted" }],
  });
  const movedTasks = await nameAnotherAgent(
    "replyToStoppedTask",
    stopped.channelId,
    "@Ana continue this.",
    stopped.root.requestMessageId,
  );
  assert.equal(movedTasks.length, 1);
  assert.equal(movedTasks[0]?.ownerAgentId, writer.id, "A stopped task did not move to the named agent.");
  settle(stopped.channelId);

  for (const [name, waiting, limited] of [
    [
      "replyToTaskThatWaitsForRetry",
      { state: "waiting", retry: { attempt: 1, limit: 3, at: Date.now() + 600_000 } },
      null,
    ],
    ["replyToTaskAtUsageLimit", { state: "queued" }, lead.id],
  ] as const) {
    const held = await startTask(name);
    service.store.update(service.store.get(held.channelId), {
      tasks: [{ ...held.root, ...waiting }],
      assignments: [{ ...held.leadTurn, state: "failed" }],
    });
    limitedAgentId = limited;
    const tasks = await nameAnotherAgent(name, held.channelId, "@Ana do this instead.", held.root.requestMessageId);
    limitedAgentId = null;
    assert.equal(tasks.length, 1, "The agent at its limit kept the task, so both agents do it.");
    assert.equal(tasks[0]?.ownerAgentId, writer.id);
    assert.equal(tasks[0]?.retry, undefined);
    settle(held.channelId);
  }

  const guarded = await startTask("Limit still stops a loop");
  const turnId = randomUUID();
  const runLead = () => {
    const root = service.store.tasks(guarded.channelId).find((task) => task.id === guarded.root.id);
    assert.ok(root);
    service.store.update(service.store.get(guarded.channelId), {
      tasks: [{ ...root, state: "running", error: null }],
      assignments: [{ ...guarded.leadTurn, state: "running", turnId, taskRevision: root.revision }],
    });
  };
  const sourceMessageId = guarded.root.requestMessageId;
  const handOff = async (attempt: number): Promise<boolean> => {
    runLead();
    const answer = await runCauseEffect(
      service.tool(guarded.channelId, lead.id, turnId, randomUUID(), "channel_assign", {
        recipientAgentId: attempt % 2 ? reviewer.id : writer.id,
        task: `Part ${attempt + 1} of the launch notes.`,
        expectedResult: "A short draft.",
        sourceMessageIds: [sourceMessageId],
      }),
    );
    return typeof answer === "object" && answer !== null && "accepted" in answer && answer.accepted === true;
  };
  let acceptedHandoffs = 0;
  let ninthAccepted: boolean | null = null;
  for (let attempt = 0; attempt <= CHANNEL_ASSIGNMENT_LIMIT; attempt++) {
    const accepted = await handOff(attempt);
    if (attempt < CHANNEL_ASSIGNMENT_LIMIT) {
      assert.equal(accepted, true, `Handoff ${attempt + 1} was refused.`);
      acceptedHandoffs += 1;
    } else ninthAccepted = accepted;
  }
  const guardedRoot = service.store.tasks(guarded.channelId).find((task) => task.id === guarded.root.id);
  assert.ok(guardedRoot);
  const messages = service.store.messages(guarded.channelId);
  const handoffs = messages.filter(isChannelHandoff);
  report.guard = {
    acceptedHandoffs,
    shownHandoffs: handoffs.length,
    handoffsWithQuote: handoffs.filter(({ message }) => message.replyToMessageId).length,
    ninthAccepted,
    rootState: guardedRoot.state,
    rootError: guardedRoot.error,
    refusedLimits: [],
    raisedLimit: null,
    acceptedAfterRaise: 0,
    refusedAfterRaise: false,
    countAfterRaise: 0,
  };
  assert.equal(handoffs.length, acceptedHandoffs, "The chat does not recognize each handoff.");
  assert.deepEqual(
    handoffs,
    messages.filter(({ message }) => /^(Ana|Ben): Part \d/u.test(message.text)),
  );
  assert.equal(ninthAccepted, false, "The handoff after the limit was accepted.");
  assert.equal(guardedRoot.state, "paused");
  assert.equal(guardedRoot.error, CHANNEL_ASSIGNMENT_LIMIT_ERROR);

  const setLimit = (limit: number) =>
    parseChannelCommand({
      type: "set-assignment-limit",
      channelId: guarded.channelId,
      operationId: randomUUID(),
      limit,
    });
  for (const limit of [0, 65, 8.5]) {
    assert.throws(() => setLimit(limit));
    report.guard.refusedLimits.push(limit);
  }
  const storedRoot = () => {
    const root = service.store.tasks(guarded.channelId).find((task) => task.id === guarded.root.id);
    assert.ok(root);
    return root;
  };
  const raised = CHANNEL_ASSIGNMENT_LIMIT * 2;
  await runCauseEffect(service.command(setLimit(raised), PERSON));
  report.guard.raisedLimit = service.store.get(guarded.channelId).assignmentLimit ?? null;
  assert.equal(report.guard.raisedLimit, raised);
  assert.equal(storedRoot().state, "paused", "A higher limit continued the task without a person.");
  await runCauseEffect(
    service.command(
      {
        type: "resume",
        operationId: randomUUID(),
        channelId: guarded.channelId,
        taskId: guarded.root.id,
        recipientAgentId: null,
      },
      PERSON,
    ),
  );
  assert.equal(storedRoot().assignmentCount, 0);
  for (let attempt = 0; attempt < raised; attempt++) {
    assert.equal(await handOff(attempt), true, `Handoff ${attempt + 1} of ${raised} was refused.`);
    report.guard.acceptedAfterRaise += 1;
  }
  report.guard.refusedAfterRaise = !(await handOff(raised));
  report.guard.countAfterRaise = storedRoot().assignmentCount;
  assert.ok(report.guard.refusedAfterRaise, "The handoff after the raised limit was accepted.");
  assert.equal(report.guard.countAfterRaise, raised);
  assert.equal(storedRoot().error, CHANNEL_ASSIGNMENT_LIMIT_ERROR);

  const FAILURE = "The agent could not reach its provider.";
  const taskById = (channelId: string, id: string) => {
    const found = service.store.tasks(channelId).find((task) => task.id === id);
    assert.ok(found);
    return found;
  };
  const patchTask = (channelId: string, id: string, patch: Partial<ChannelTask>) =>
    service.store.update(service.store.get(channelId), { tasks: [{ ...taskById(channelId, id), ...patch }] });
  const startLead = async (channelId: string, rootId: string) => {
    const turnId = randomUUID();
    const assignment = await until(
      () => service.store.assignments(channelId).find((item) => item.taskId === rootId && active(item)),
      "the lead's turn",
    );
    const root = taskById(channelId, rootId);
    service.store.update(service.store.get(channelId), {
      tasks: [{ ...root, state: "running" }],
      assignments: [
        {
          ...assignment,
          state: "running",
          turnId,
          taskRevision: root.revision,
          awaitedTaskIds: [...root.dependencies],
        },
      ],
    });
    return turnId;
  };
  const give = async (
    channelId: string,
    turnId: string,
    recipient: AgentSummary,
    task: string,
    more: { replacesTaskIds?: string[]; dependencies?: string[] } = {},
  ) => {
    const answer = await runCauseEffect(
      service.tool(channelId, lead.id, turnId, randomUUID(), "channel_assign", {
        recipientAgentId: recipient.id,
        task,
        expectedResult: "A short draft.",
        sourceMessageIds: [service.store.tasks(channelId)[0]?.requestMessageId],
        ...more,
      }),
    );
    assert.ok(typeof answer === "object" && answer !== null);
    return {
      accepted: "accepted" in answer && answer.accepted === true,
      reason: "reason" in answer ? String(answer.reason) : "",
      taskId: "taskId" in answer ? String(answer.taskId) : "",
    };
  };
  const endTurn = async (channelId: string, turnId: string, agentId: string) => {
    const { threadId } = service.store.context(channelId, agentId);
    service.event({ type: "turn-completed", agentId, threadId, turnId, status: "completed" });
    await until(
      () => service.store.assignments(channelId).find((item) => item.turnId === turnId && !active(item)),
      "the turn to end",
    );
  };
  const finishPart = async (channelId: string, taskId: string, owner: AgentSummary) => {
    const turnId = randomUUID();
    const assignment = await until(
      () => service.store.assignments(channelId).find((item) => item.taskId === taskId && active(item)),
      "the replacement to start",
    );
    patchTask(channelId, taskId, { state: "running" });
    service.store.update(service.store.get(channelId), {
      assignments: [{ ...assignment, state: "running", turnId, taskRevision: taskById(channelId, taskId).revision }],
    });
    await endTurn(channelId, turnId, owner.id);
  };
  const resumeTask = (channelId: string, taskId: string) =>
    runCauseEffect(
      service.command({ type: "resume", operationId: randomUUID(), channelId, taskId, recipientAgentId: null }, PERSON),
    );
  const note = (name: string, channelId: string) => {
    report.replacements[name] = service.store
      .tasks(channelId)
      .map(({ ownerAgentId, state, error }) => ({ owner: ownerAgentId, state, error }));
  };
  const withFailedPart = async (name: string) => {
    const { channelId, root } = await startTask(name);
    const turnId = await startLead(channelId, root.id);
    const original = await give(channelId, turnId, writer, "Write the launch notes.");
    assert.ok(original.accepted);
    patchTask(channelId, original.taskId, { state: "failed", error: FAILURE });
    return { channelId, rootId: root.id, turnId, originalId: original.taskId };
  };

  const swapped = await withFailedPart("Replacement, then the limit");
  const siblingId = randomUUID();
  service.store.update(service.store.get(swapped.channelId), {
    tasks: [
      {
        ...taskById(swapped.channelId, swapped.originalId),
        id: siblingId,
        ownerAgentId: writer.id,
        instruction: "Send the launch notes.",
        dependencies: [swapped.originalId],
        state: "queued",
        error: null,
      },
    ],
  });
  patchTask(swapped.channelId, swapped.rootId, { dependencies: [swapped.originalId, siblingId] });
  const asked = await give(swapped.channelId, swapped.turnId, reviewer, "Write the launch notes instead.");
  assert.equal(asked.accepted, false, "OpenBot did not ask which failed subtask the new one replaces.");
  assert.ok(asked.reason.includes(swapped.originalId) && asked.reason.includes(FAILURE));
  assert.equal(taskById(swapped.channelId, swapped.rootId).assignmentCount, 1, "The question used a handoff.");
  const unknown = await give(swapped.channelId, swapped.turnId, reviewer, "Write the launch notes instead.", {
    replacesTaskIds: [siblingId],
  });
  assert.equal(unknown.accepted, false, "A subtask that did not fail was replaced.");
  const circular = await give(swapped.channelId, swapped.turnId, reviewer, "Write the launch notes instead.", {
    replacesTaskIds: [swapped.originalId],
    dependencies: [siblingId],
  });
  assert.equal(circular.accepted, false, "The replacement waits for a task that waits for it.");
  const replacement = await give(swapped.channelId, swapped.turnId, reviewer, "Write the launch notes instead.", {
    replacesTaskIds: [swapped.originalId],
  });
  assert.equal(replacement.accepted, true);
  assert.equal(taskById(swapped.channelId, swapped.originalId).state, "cancelled");
  assert.deepEqual(taskById(swapped.channelId, swapped.rootId).dependencies, [replacement.taskId, siblingId]);
  assert.deepEqual(taskById(swapped.channelId, siblingId).dependencies, [replacement.taskId]);
  patchTask(swapped.channelId, swapped.rootId, { assignmentCount: CHANNEL_ASSIGNMENT_LIMIT });
  assert.equal((await give(swapped.channelId, swapped.turnId, writer, "One more part.")).accepted, false);
  note("replacedAtLimit", swapped.channelId);
  assert.equal(taskById(swapped.channelId, replacement.taskId).error, CHANNEL_ASSIGNMENT_LIMIT_ERROR);
  await resumeTask(swapped.channelId, swapped.rootId);
  note("replacedAfterContinue", swapped.channelId);
  assert.equal(taskById(swapped.channelId, swapped.originalId).state, "cancelled", "Continue started replaced work.");
  for (const id of [swapped.rootId, replacement.taskId, siblingId])
    assert.equal(taskById(swapped.channelId, id).error, null);
  settle(swapped.channelId);

  const finished = await withFailedPart("The main task continues after the replacement");
  const second = await give(finished.channelId, finished.turnId, reviewer, "Write the launch notes instead.", {
    replacesTaskIds: [finished.originalId],
  });
  await endTurn(finished.channelId, finished.turnId, lead.id);
  assert.equal(taskById(finished.channelId, finished.rootId).state, "waiting");
  await finishPart(finished.channelId, second.taskId, reviewer);
  note("replacementFinished", finished.channelId);
  assert.notEqual(
    taskById(finished.channelId, finished.rootId).state,
    "waiting",
    "The main task still waits for the replaced subtask.",
  );
  settle(finished.channelId);

  const unrelated = await withFailedPart("A new part that replaces nothing");
  assert.equal(
    (await give(unrelated.channelId, unrelated.turnId, reviewer, "Check the date.", { replacesTaskIds: [] })).accepted,
    true,
  );
  assert.equal(
    (await give(unrelated.channelId, unrelated.turnId, reviewer, "Check the price.")).accepted,
    false,
    "OpenBot did not ask when the agent left out the failed subtask.",
  );
  assert.equal(
    (await give(unrelated.channelId, unrelated.turnId, reviewer, "Check the price.")).accepted,
    true,
    "OpenBot asked for the same failed subtask two times in one turn.",
  );
  patchTask(unrelated.channelId, unrelated.rootId, { assignmentCount: CHANNEL_ASSIGNMENT_LIMIT });
  assert.equal((await give(unrelated.channelId, unrelated.turnId, writer, "One more part.")).accepted, false);
  note("unrelatedAtLimit", unrelated.channelId);
  const untouched = taskById(unrelated.channelId, unrelated.originalId);
  assert.deepEqual([untouched.state, untouched.error], ["failed", FAILURE], "The limit hid why the subtask failed.");
  await resumeTask(unrelated.channelId, unrelated.rootId);
  assert.equal(
    taskById(unrelated.channelId, unrelated.originalId).error,
    null,
    "Continue left out a failed subtask that the main task still waits for.",
  );
  settle(unrelated.channelId);

  const followedUp = await withFailedPart("A person's follow-up replaced the part");
  await endTurn(followedUp.channelId, followedUp.turnId, lead.id);
  await send(
    followedUp.channelId,
    "Let Ben write the notes.",
    taskById(followedUp.channelId, followedUp.rootId).requestMessageId,
  );
  assert.equal(taskById(followedUp.channelId, followedUp.originalId).error, PARENT_CHANGED);
  const followUpTurn = await startLead(followedUp.channelId, followedUp.rootId);
  const third = await give(followedUp.channelId, followUpTurn, reviewer, "Write the launch notes instead.");
  assert.equal(third.accepted, true);
  patchTask(followedUp.channelId, followedUp.rootId, { assignmentCount: CHANNEL_ASSIGNMENT_LIMIT });
  assert.equal((await give(followedUp.channelId, followUpTurn, writer, "One more part.")).accepted, false);
  await resumeTask(followedUp.channelId, followedUp.rootId);
  note("followUpAfterContinue", followedUp.channelId);
  const left = taskById(followedUp.channelId, followedUp.originalId);
  assert.deepEqual([left.state, left.error], ["paused", PARENT_CHANGED], "Continue started replaced work.");
  assert.equal(taskById(followedUp.channelId, third.taskId).error, null);
  settle(followedUp.channelId);

  const afterFollowUp = async (name: string) => {
    const part = await withFailedPart(name);
    await endTurn(part.channelId, part.turnId, lead.id);
    await send(part.channelId, "Add the price.", taskById(part.channelId, part.rootId).requestMessageId);
    assert.equal(taskById(part.channelId, part.originalId).error, PARENT_CHANGED);
    return part;
  };
  const command = (channelId: string, taskId: string, type: "stop" | "resume") =>
    runCauseEffect(
      service.command({ type, operationId: randomUUID(), channelId, taskId, recipientAgentId: null }, PERSON),
    );

  const stoppedByPerson = await afterFollowUp("Stop keeps the replaced part out of Continue");
  await command(stoppedByPerson.channelId, stoppedByPerson.rootId, "stop");
  assert.equal(taskById(stoppedByPerson.channelId, stoppedByPerson.originalId).error, PARENT_CHANGED);
  await command(stoppedByPerson.channelId, stoppedByPerson.rootId, "resume");
  note("followUpStopContinue", stoppedByPerson.channelId);
  assert.equal(taskById(stoppedByPerson.channelId, stoppedByPerson.originalId).state, "paused");
  settle(stoppedByPerson.channelId);

  const needed = await afterFollowUp("Continue starts a replaced part that new work needs");
  const nestedId = randomUUID();
  service.store.update(service.store.get(needed.channelId), {
    tasks: [
      {
        ...taskById(needed.channelId, needed.originalId),
        id: nestedId,
        parentTaskId: needed.originalId,
        instruction: "Find a title for the notes.",
      },
    ],
  });
  const neededTurn = await startLead(needed.channelId, needed.rootId);
  const dependent = await give(needed.channelId, neededTurn, reviewer, "Send the notes.", {
    dependencies: [needed.originalId],
  });
  assert.equal(dependent.accepted, true);
  await command(needed.channelId, needed.rootId, "stop");
  await command(needed.channelId, needed.rootId, "resume");
  note("neededAfterContinue", needed.channelId);
  assert.equal(
    taskById(needed.channelId, needed.originalId).error,
    null,
    "The new subtask waits for a subtask that Continue left out.",
  );
  assert.equal(
    taskById(needed.channelId, nestedId).state,
    "paused",
    "Continue started a replaced part of the subtask that the new work needs.",
  );
  settle(needed.channelId);

  const restarted = await afterFollowUp("Continue starts a part that a person restarted");
  await command(restarted.channelId, restarted.originalId, "resume");
  await command(restarted.channelId, restarted.rootId, "stop");
  await command(restarted.channelId, restarted.rootId, "resume");
  note("restartedAfterContinue", restarted.channelId);
  assert.equal(
    taskById(restarted.channelId, restarted.originalId).error,
    null,
    "Continue left out a subtask that the person had restarted.",
  );
  settle(restarted.channelId);

  const late = await startTask("A follow-up on a late result with a file");
  await endTurn(late.channelId, await startLead(late.channelId, late.root.id), lead.id);
  const { threadId: lateThreadId } = service.store.context(late.channelId, lead.id);
  const lateTurnId = randomUUID();
  const lateSnapshot: ConversationSnapshot = {
    agentId: lead.id,
    threadId: lateThreadId,
    activeTurnId: lateTurnId,
    revision: 1,
    messages: [],
  };
  const captureLate = () => service.event({ type: "conversation", snapshot: structuredClone(lateSnapshot) });
  const filesShown = () =>
    service.store
      .messages(late.channelId)
      .filter((message) => message.author.id === lead.id && message.message.itemType !== "commentary")
      .flatMap((message) => (message.message.attachments ?? []).map((file) => `${message.message.text}: ${file.name}`));
  service.event({
    type: "turn-started",
    agentId: lead.id,
    threadId: lateThreadId,
    turnId: lateTurnId,
    origin: "unknown",
  });
  await runCauseEffect(
    service.tool(late.channelId, lead.id, lateTurnId, randomUUID(), "channel_result", { text: "LATE" }),
  );
  const pathText: ConversationSnapshot["messages"][number] = {
    id: randomUUID(),
    turnId: lateTurnId,
    author: "assistant",
    text: "/workspace/notes.txt",
    createdAt: new Date().toISOString(),
    status: "completed",
    itemType: "agentMessage",
  };
  lateSnapshot.messages.push(pathText);
  captureLate();
  pathText.attachments = [
    {
      id: randomUUID(),
      name: "notes.txt",
      size: 1,
      kind: "file",
      mimeType: "text/plain",
      previewKind: "text",
      previewUrl: null,
    },
  ];
  lateSnapshot.activeTurnId = null;
  captureLate();
  service.event({
    type: "turn-completed",
    agentId: lead.id,
    threadId: lateThreadId,
    turnId: lateTurnId,
    status: "completed",
  });
  const beforeFollowUp = filesShown();
  const lateResult = service.store.messages(late.channelId).find((message) => message.message.text === "LATE");
  assert.ok(lateResult);
  await send(late.channelId, "Add the price.", lateResult.id);
  await until(
    () =>
      service.store
        .assignments(late.channelId)
        .find((item) => item.taskId === late.root.id && active(item) && item.turnId === null),
    "the follow-up to wait for its turn",
  );
  captureLate();
  const whileNextTurnWaits = filesShown();
  await endTurn(late.channelId, await startLead(late.channelId, late.root.id), lead.id);
  await Effect.runPromise(
    service.deleteMessage(
      { channelId: late.channelId, messageId: lateResult.id },
      { memberId: PERSON.id, deleteAny: true },
    ),
  );
  await send(late.channelId, "Add the date.", late.root.requestMessageId);
  await until(
    () => service.store.assignments(late.channelId).find((item) => item.taskId === late.root.id && active(item)),
    "the second follow-up to wait for its turn",
  );
  captureLate();
  report.lateResultFile = { beforeFollowUp, whileNextTurnWaits, afterResultDelete: filesShown() };
  assert.deepEqual(report.lateResultFile, {
    beforeFollowUp: ["LATE: notes.txt"],
    whileNextTurnWaits: ["LATE: notes.txt"],
    afterResultDelete: [],
  });
  settle(late.channelId);

  const draft = service.store.get(guarded.channelId);
  await runCauseEffect(
    service.command(
      {
        type: "save",
        operationId: randomUUID(),
        channelId: guarded.channelId,
        update: true,
        draft: {
          name: "Renamed",
          title: draft.title,
          instructions: draft.instructions,
          members: draft.members,
          leadAgentId: draft.leadAgentId,
        },
      },
      PERSON,
    ),
  );
  assert.equal(service.store.get(guarded.channelId).assignmentLimit, raised, "A save removed the limit.");
  report.passed = true;
} catch (error) {
  report.failure = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
} finally {
  if (channels) await Effect.runPromise(channels.stop());
  database.close();
  await rm(directory, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
