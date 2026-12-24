import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Effect, Exit, Scope } from "effect";
import { ConversationRuntime } from "../src/backend/agent/conversation-runtime";
import { MailboxSync } from "../src/backend/agent/mailbox-sync";
import { AgentStore } from "../src/backend/agent-store";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { MailboxStore } from "../src/backend/mailbox-store";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import { startTestScheduler } from "./routine-scheduler-fixture";

const OUT = resolve(import.meta.dirname, "../.openbot-build/clock-correction-order-e2e");
const HOUR_MS = 3_600_000;
const NativeDate = Date;
let clockOffsetMs = 0;

class MovableDate extends NativeDate {
  constructor(value: number | string | Date = MovableDate.now()) {
    super(value);
  }

  static override now(): number {
    return NativeDate.now() + clockOffsetMs;
  }
}
Object.defineProperty(globalThis, "Date", { configurable: true, writable: true, value: MovableDate });

async function clockTick(): Promise<void> {
  const now = Date.now();
  while (Date.now() <= now) await new Promise((done) => setImmediate(done));
}

async function openHost(root: string) {
  const database = new OpenBotDatabase(join(root, "state"));
  const store = new AgentStore(join(root, "state"), join(root, "home"), database);
  const mailbox = new MailboxStore(join(root, "state"), store.sharedRoot, database);
  const conversation = new ConversationRuntime(
    store,
    () => {},
    () => store.list(),
  );
  const { timer, scheduler: routines } = startTestScheduler({ store, mailbox, conversation });
  const scope = Scope.makeUnsafe();
  const sync = new MailboxSync({
    database,
    mailbox,
    conversation,
    routines,
    scope: () => scope,
    hooks: {
      emit: () => {},
      emitError: () => {},
      queueHold: () => null,
      channelRequests: () => [],
      threadRequestsChanged: () => {},
    },
  });
  await runCauseEffect(store.initialize());
  await runCauseEffect(mailbox.initialize());
  return {
    database,
    store,
    mailbox,
    conversation,
    sync,
    close: async () => {
      timer.dispose();
      conversation.dispose();
      await Effect.runPromise(Scope.close(scope, Exit.void));
      database.close();
    },
  };
}

class Chat {
  private constructor(
    readonly root: string,
    readonly agentId: string,
    readonly threadId: string,
    private host: Awaited<ReturnType<typeof openHost>>,
  ) {}

  static async open(): Promise<Chat> {
    const root = await mkdtemp(join(tmpdir(), "openbot-clock-correction-"));
    const host = await openHost(root);
    const agent = await runCauseEffect(
      host.store.createAgent({ name: "Clock", description: "Keeps order", avatarSeed: "clock", avatarHue: null }),
    );
    return new Chat(root, agent.id, host.store.ensureThreadIdNow(agent.id), host);
  }

  async close(): Promise<void> {
    await this.host.close();
    await rm(this.root, { recursive: true, force: true });
  }

  async restart(): Promise<void> {
    await this.host.close();
    this.host = await openHost(this.root);
  }

  async send(text: string): Promise<string> {
    const { mailbox, sync, conversation } = this.host;
    const receipt = await runCauseEffect(
      mailbox.enqueue({ sender: { kind: "user" }, recipientAgentIds: [this.agentId], text }),
    );
    const id = receipt.deliveries[0]?.id;
    assert.ok(id);
    conversation.ensureSnapshot(this.agentId, this.threadId);
    sync.emitQueue(this.agentId);
    await clockTick();
    return id;
  }

  async start(id: string, turnId: string): Promise<void> {
    await runCauseEffect(this.host.mailbox.markStarting(id));
    await runCauseEffect(this.host.mailbox.markRunning(id, turnId));
    this.host.sync.emitQueue(this.agentId);
  }

  async steer(id: string, turnId: string): Promise<void> {
    await runCauseEffect(this.host.mailbox.markSteering(id, turnId));
    this.host.sync.emitQueue(this.agentId);
    await clockTick();
  }

  async returnToQueue(id: string, turnId: string): Promise<void> {
    await runCauseEffect(this.host.mailbox.restoreUnsteered(id, turnId));
    this.host.sync.emitQueue(this.agentId);
  }

  async say(turnId: string, text: string): Promise<void> {
    const snapshot = this.host.conversation.ensureSnapshot(this.agentId, this.threadId);
    snapshot.messages.push({
      id: `${turnId}:${text}`,
      turnId,
      author: "assistant",
      text,
      createdAt: new Date().toISOString(),
      status: "completed",
      reactions: [],
      reaction: null,
    });
    this.host.conversation.emitConversation(snapshot, "e2e.answer", {});
    await clockTick();
  }

  async finish(...ids: string[]): Promise<void> {
    for (const id of ids) await runCauseEffect(this.host.mailbox.markTerminal(id, "completed"));
    this.host.sync.emitQueue(this.agentId);
    await clockTick();
  }

  async turn(name: string): Promise<void> {
    const id = await this.send(`${name} prompt`);
    await this.start(id, `turn-${name}`);
    await this.say(`turn-${name}`, `${name} answer`);
    await this.finish(id);
  }

  read(): { stored: string[]; live: string[]; times: Map<string, string> } {
    const agent = this.host.store.list().find((candidate) => candidate.id === this.agentId);
    assert.ok(agent);
    this.host.sync.reconcilePersistedMailboxMessages(agent);
    const { messages } = this.host.database.readLatestConversation(this.agentId, this.threadId);
    const live = this.host.conversation.ensureSnapshot(this.agentId, this.threadId).messages;
    return {
      stored: messages.map((message) => message.text),
      live: live.map((message) => message.text),
      times: new Map(messages.map((message) => [message.text, message.createdAt])),
    };
  }

  replayEvents(): void {
    this.host.database.rebuildThreadProjection(this.threadId);
  }

  expectOrder(expected: readonly string[], when: string): void {
    const { stored, live } = this.read();
    assert.deepEqual(stored, expected, `stored order ${when}`);
    assert.deepEqual(live, expected, `live order ${when}`);
  }
}

const turns = (...names: string[]) => names.flatMap((name) => [`${name} prompt`, `${name} answer`]);

async function chatAfterCorrection(chat: Chat): Promise<void> {
  clockOffsetMs = -HOUR_MS;
  await chat.turn("before");
  clockOffsetMs = 3 * HOUR_MS;
  await chat.turn("fast clock");
  clockOffsetMs = 0;
  await chat.turn("corrected");
}

const CASES: Record<string, (chat: Chat) => Promise<void>> = {
  "next message after the clock catches up": async (chat) => {
    await chatAfterCorrection(chat);
    clockOffsetMs = 4 * HOUR_MS;
    await chat.turn("later");
    chat.expectOrder(turns("before", "fast clock", "corrected", "later"), "after the next message");
  },
  "chat read after the clock catches up": async (chat) => {
    await chatAfterCorrection(chat);
    chat.expectOrder(turns("before", "fast clock", "corrected"), "before the clock catches up");
    clockOffsetMs = 4 * HOUR_MS;
    chat.expectOrder(turns("before", "fast clock", "corrected"), "after the clock catches up");
  },
  "restart after the clock catches up": async (chat) => {
    await chatAfterCorrection(chat);
    clockOffsetMs = 4 * HOUR_MS;
    await chat.restart();
    chat.expectOrder(turns("before", "fast clock", "corrected"), "after the restart");
    await chat.turn("later");
    chat.expectOrder(turns("before", "fast clock", "corrected", "later"), "after the next message");
  },
  "steered message, restart after the clock catches up": async (chat) => {
    await chatAfterCorrection(chat);
    const first = await chat.send("task");
    await chat.start(first, "turn-task");
    await chat.say("turn-task", "working");
    const steer = await chat.send("steer");
    await chat.steer(steer, "turn-task");
    await chat.start(steer, "turn-task");
    await chat.say("turn-task", "done");
    await chat.finish(first, steer);
    const expected = [...turns("before", "fast clock", "corrected"), "task", "working", "steer", "done"];
    chat.expectOrder(expected, "before the clock catches up");
    clockOffsetMs = 4 * HOUR_MS;
    await chat.restart();
    chat.expectOrder(expected, "after the restart");
  },
  "steered message returns to the queue, restart after the clock catches up": async (chat) => {
    await chatAfterCorrection(chat);
    const first = await chat.send("task");
    await chat.start(first, "turn-task");
    await chat.say("turn-task", "working");
    const steer = await chat.send("steer");
    await chat.steer(steer, "turn-task");
    await chat.returnToQueue(steer, "turn-task");
    await chat.say("turn-task", "done");
    await chat.finish(first);
    await chat.start(steer, "turn-steer");
    await chat.say("turn-steer", "steer answer");
    await chat.finish(steer);
    const expected = [
      ...turns("before", "fast clock", "corrected"),
      ...["task", "working", "done", "steer", "steer answer"],
    ];
    chat.expectOrder(expected, "before the clock catches up");
    clockOffsetMs = 4 * HOUR_MS;
    await chat.restart();
    chat.expectOrder(expected, "after the restart");
    chat.expectOrder(expected, "after the second read");
    chat.replayEvents();
    await chat.restart();
    chat.expectOrder(expected, "after a replay of the events");
  },
  "normal clock, steered message returns to the queue": async (chat) => {
    const first = await chat.send("task");
    await chat.start(first, "turn-task");
    const steer = await chat.send("steer");
    const queuedAt = chat.read().times.get("steer");
    await chat.say("turn-task", "working");
    await chat.steer(steer, "turn-task");
    const steeredAt = chat.read().times.get("steer");
    assert.ok(queuedAt && steeredAt && steeredAt > queuedAt, "a steered message moves to the time of the steer");
    await chat.returnToQueue(steer, "turn-task");
    assert.equal(chat.read().times.get("steer"), queuedAt, "a returned message gets its queued time again");
  },
  "normal clock keeps the real times": async (chat) => {
    const startedAt = new Date().toISOString();
    await chat.turn("first");
    await chat.turn("second");
    await chat.restart();
    chat.expectOrder(turns("first", "second"), "after the restart");
    const now = new Date().toISOString();
    for (const [text, time] of chat.read().times) assert.ok(time >= startedAt && time <= now, `${text} keeps its time`);
  },
};

const report: { cases: Array<{ name: string; passed: boolean; error?: string }>; passed: boolean } = {
  cases: [],
  passed: false,
};
try {
  for (const [name, run] of Object.entries(CASES)) {
    clockOffsetMs = 0;
    const chat = await Chat.open();
    try {
      await run(chat);
      report.cases.push({ name, passed: true });
    } catch (error) {
      report.cases.push({ name, passed: false, error: error instanceof Error ? error.message : String(error) });
    } finally {
      await chat.close();
    }
    const result = report.cases.at(-1);
    process.stdout.write(`${name}: ${result?.passed ? "passed" : `FAILED: ${result?.error}`}\n`);
  }
  report.passed = report.cases.every((result) => result.passed);
} finally {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
}
process.stdout.write(`passed: ${report.passed}, report: ${join(OUT, "report.json")}\n`);
if (!report.passed) process.exitCode = 1;
