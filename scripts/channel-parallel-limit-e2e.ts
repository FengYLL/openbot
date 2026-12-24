import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  type AgentSummary,
  CHANNEL_PARALLEL_LIMIT,
  type ConversationSnapshot,
  parseChannelCommand,
} from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { ChannelImages } from "../src/backend/channel-images";
import { ChannelService } from "../src/backend/channel-service";
import type { ChannelAssignment } from "../src/backend/channel-store";
import { withTransaction } from "../src/backend/database/sqlite-transaction";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { MailboxStore } from "../src/backend/mailbox-store";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import { channelWaitsMark, type TeamSyncLogSources } from "../src/main/team-api/sync-logs";

const OUT = resolve(import.meta.dirname, "../.openbot-build/channel-parallel-limit-e2e");
const PERSON = { id: "member-e2e", name: "Owner" };
const WAIT_MS = 5_000;

const report: {
  defaultActive: number;
  raisedActive: number;
  loweredActive: number;
  limitedActive: number;
  waitReason: string;
  refused: number[];
  finishedWork: { stored: number; shown: number; marks: number };
  passed: boolean;
  failure: string;
} = {
  defaultActive: 0,
  raisedActive: 0,
  loweredActive: 0,
  limitedActive: 0,
  waitReason: "",
  refused: [],
  finishedWork: { stored: 0, shown: 0, marks: 0 },
  passed: false,
  failure: "",
};

const agent = (id: string): AgentSummary => ({
  id,
  name: id,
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
const wide = ["wide-1", "wide-2", "wide-3", "wide-4"].map(agent);
const narrow = ["narrow-1", "narrow-2", "narrow-3"].map(agent);
const solo = ["solo-1", "solo-2"].map(agent);
const agents = [...wide, ...narrow, ...solo];

const directory = await mkdtemp(join(tmpdir(), "openbot-channel-parallel-limit-"));
const database = new OpenBotDatabase(directory);
const loaded = new Map<string, ConversationSnapshot>();
let channels: ChannelService | null = null;

const active = (assignment: ChannelAssignment) =>
  assignment.state === "starting" || assignment.state === "running" || assignment.state === "queued";

async function settled<T>(read: () => T, done: (value: T) => boolean, what: string): Promise<T> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const value = read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function finishedWork(
  service: ChannelService,
  channelId: string,
  send: (channelId: string, recipientAgentId: string) => Promise<unknown>,
): Promise<void> {
  const { store } = service;
  const sources: TeamSyncLogSources = {
    database: () => database,
    channels: () => service,
    agents: () => {
      throw new Error("No agent read runs in this test.");
    },
    response: (_viewer, _method, _path, value) => value,
  };
  const marks = new Set<string>();
  const mark = () => {
    const value = channelWaitsMark(sources, channelId);
    assert(value);
    marks.add(value);
    return value;
  };
  const stream = (assignment: ChannelAssignment, messageId: string, text: string) => {
    const { agentId, turnId } = assignment;
    assert(turnId);
    const { threadId } = store.context(channelId, agentId);
    const createdAt = "2026-01-01T10:00:00.000Z";
    const message = {
      id: messageId,
      author: "assistant" as const,
      text,
      createdAt,
      status: "streaming" as const,
      turnId,
    };
    loaded.set(threadId, { agentId, threadId, activeTurnId: turnId, revision: 1, messages: [message] });
    service.event({
      type: "conversation-delta",
      agentId,
      threadId,
      turnId,
      messageId,
      delta: text,
      createdAt,
      revision: 1,
    });
  };
  const start = async (recipient: string, turnId: string) => {
    await send(channelId, recipient);
    const waiting = await settled(
      () => store.assignments(channelId).find((item) => active(item) && item.deliveryId),
      (item) => item !== undefined,
      "started work",
    );
    assert(waiting?.deliveryId);
    await Effect.runPromise(service.accepted(waiting.deliveryId, `session-${recipient}`, turnId));
    const running = store.assignment(channelId, waiting.id);
    assert(running);
    return running;
  };

  const before = mark();
  const first = await start("solo-1", "turn-first");
  const started = mark();
  assert.notEqual(started, before);
  stream(first, "answer-first", "The first");
  stream(first, "answer-first", "The first report is ready.");
  assert.equal(store.message(channelId, "answer-first")?.message.text, "The first report is ready.");
  assert.equal(mark(), started);
  service.event({
    type: "turn-completed",
    agentId: first.agentId,
    threadId: store.context(channelId, first.agentId).threadId,
    turnId: "turn-first",
    status: "completed",
  });
  await settled(
    () => store.assignment(channelId, first.id)?.state,
    (state) => state === "completed",
    "completed work",
  );
  assert.notEqual(mark(), started);
  stream(first, "answer-first", "The first report is ready. It has two pages.");
  stream(first, "answer-late", "A message after the end of the work.");
  assert.equal(store.message(channelId, "answer-first")?.message.text, "The first report is ready. It has two pages.");
  assert.equal(store.message(channelId, "answer-late"), null);

  const task = store.task(channelId, first.taskId);
  assert(task);
  store.update(store.get(channelId), {
    tasks: ["unlinked", "retried"].map((id) => ({
      ...task,
      id,
      rootTaskId: id,
      requestMessageId: `request-${id}`,
      sourceMessageIds: [],
      error: id === "retried" ? "The first attempt failed." : null,
    })),
  });
  const second = await start("solo-2", "turn-second");
  const shownIds = () => service.page(channelId).tasks.map((item) => item.id);
  const kept = [task.id, "retried", second.taskId];
  assert.deepEqual(shownIds(), kept);
  const steady = mark();
  assert.throws(
    () =>
      withTransaction(database.connection, () => {
        store.update(store.get(channelId), { tasks: [{ ...task, id: "rolled-back", state: "running" }] });
        assert.equal(channelWaitsMark(sources, channelId), null);
        assert(shownIds().includes("rolled-back"));
        throw new Error("Roll back");
      }),
    /Roll back/u,
  );
  assert.deepEqual(shownIds(), kept);
  report.finishedWork.stored = store.tasks(channelId).length;
  report.finishedWork.shown = shownIds().length;
  store.update({ ...store.get(channelId), name: "Renamed" });
  const renamed = mark();
  assert.notEqual(renamed, steady);
  store.delete(channelId);
  assert.notEqual(mark(), renamed);
  report.finishedWork.marks = marks.size;
}

try {
  await Effect.runPromise(database.initialize());
  const service = new ChannelService(
    database,
    new MailboxStore(directory, join(directory, "shared"), database),
    new ChannelImages(join(directory, "channel-images")),
    {
      agents: () => agents,
      generate: () => Effect.die(new Error("No routing runs in this test.")),
      schedule: () => {},
      interrupt: () => Effect.void,
      busy: () => false,
      changed: () => {},
      loadedSnapshot: (threadId) => loaded.get(threadId),
      error: (error) => {
        throw error;
      },
    },
  );
  channels = service;
  const create = async (members: AgentSummary[]) => {
    const channelId = randomUUID();
    await runCauseEffect(
      service.command(
        {
          type: "save",
          operationId: randomUUID(),
          channelId,
          draft: {
            name: `Team ${channelId.slice(0, 8)}`,
            title: "",
            instructions: "",
            members: members.map((item) => ({ agentId: item.id })),
            leadAgentId: members[0]?.id ?? null,
          },
        },
        PERSON,
      ),
    );
    return channelId;
  };
  const send = (channelId: string, recipientAgentId: string) =>
    runCauseEffect(
      service.command(
        {
          type: "send",
          operationId: randomUUID(),
          channelId,
          text: `Work for ${recipientAgentId}.`,
          recipientAgentId,
          replyToMessageId: null,
          attachmentDraftIds: [],
        },
        PERSON,
      ),
    );
  const setLimit = (channelId: string, limit: number) =>
    runCauseEffect(
      service.command(
        parseChannelCommand({ type: "set-parallel-limit", channelId, operationId: randomUUID(), limit }),
        PERSON,
      ),
    );
  const activeCount = (channelId: string) => service.store.assignments(channelId).filter(active).length;
  const steady = async (channelId: string, expected: number, what: string) => {
    await settled(
      () => activeCount(channelId),
      (count) => count >= expected,
      what,
    );
    await new Promise((resolve) => setImmediate(resolve));
    return activeCount(channelId);
  };

  for (const limit of [0, 9, 1.5]) {
    assert.throws(() => parseChannelCommand({ type: "set-parallel-limit", channelId: "c", operationId: "o", limit }));
    report.refused.push(limit);
  }

  const wideId = await create(wide);
  assert.equal(service.store.get(wideId).parallelLimit, undefined);
  for (const member of wide) await send(wideId, member.id);
  report.defaultActive = await steady(wideId, CHANNEL_PARALLEL_LIMIT, "default limit work");
  assert.equal(report.defaultActive, CHANNEL_PARALLEL_LIMIT);
  const waits = service.taskWaits(wideId, service.store.tasks(wideId));
  report.waitReason = waits[0]?.reason ?? "";
  assert.equal(report.waitReason, "channel-full");

  const raised = await setLimit(wideId, 4);
  assert.equal(raised.parallelLimit, 4);
  assert.equal(service.store.get(wideId).parallelLimit, 4);
  report.raisedActive = await steady(wideId, 4, "raised limit work");
  assert.equal(report.raisedActive, 4);

  await setLimit(wideId, 1);
  report.loweredActive = activeCount(wideId);
  assert.equal(report.loweredActive, 4);

  const narrowId = await create(narrow);
  await setLimit(narrowId, 1);
  for (const member of narrow) await send(narrowId, member.id);
  report.limitedActive = await steady(narrowId, 1, "limit of one");
  assert.equal(report.limitedActive, 1);
  assert.deepEqual(
    service.taskWaits(narrowId, service.store.tasks(narrowId)).map((wait) => wait.reason),
    Array.from({ length: narrow.length - 1 }, () => "channel-full"),
  );

  await runCauseEffect(
    service.command(
      {
        type: "save",
        operationId: randomUUID(),
        channelId: narrowId,
        update: true,
        draft: {
          name: "Renamed",
          title: "",
          instructions: "",
          members: narrow.map((item) => ({ agentId: item.id })),
          leadAgentId: narrow[0]?.id ?? null,
        },
      },
      PERSON,
    ),
  );
  assert.equal(service.store.get(narrowId).parallelLimit, 1);
  await finishedWork(service, await create(solo), send);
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
