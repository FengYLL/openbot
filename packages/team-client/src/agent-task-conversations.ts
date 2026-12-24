import type { ConversationMessage, ConversationSnapshot } from "@openbot/contracts/ipc";
import type {
  AgentTaskConversationChange,
  AgentTaskConversationChangeEvent,
} from "@openbot/contracts/team-protocol/agent-task-conversation-changes-v1";
import type { AgentTasksEvent } from "@openbot/contracts/team-protocol/agent-tasks-v1";
import { Duration, Effect, Exit } from "effect";

type ThreadConversationEvent = Extract<AgentTasksEvent, { type: "agent-task-conversation" }>;
type ThreadDeltaEvent = Extract<AgentTasksEvent, { type: "agent-task-conversation-delta" }>;
type ThreadEvent = ThreadConversationEvent | ThreadDeltaEvent | AgentTaskConversationChangeEvent;

interface HeldMessage {
  id: string;
  encoded: string;
}

interface HeldThread {
  agentId: string;
  threadId: string | null;
  revision: number;
  messages: readonly HeldMessage[];
}

export interface AgentTaskConversationRead {
  readonly agentId: string;
  readonly taskId: string;
  revision: number;
  deltas: ThreadDeltaEvent[];
}

export interface ReceivedThreadEvent<T> {
  event: T | ThreadConversationEvent | ThreadDeltaEvent | null;
  read: AgentTaskConversationRead | null;
}

const HELD_THREAD_LIMIT = 32;
const READ_RETRY_DELAYS_MS = [1_000, 2_000, 4_000] as const;

function isThreadEvent(event: { type: string }): event is ThreadEvent {
  return (
    event.type === "agent-task-conversation" ||
    event.type === "agent-task-conversation-delta" ||
    event.type === "agent-task-conversation-change"
  );
}

function heldMessage(message: ConversationMessage): HeldMessage {
  return { id: message.id, encoded: JSON.stringify(message) };
}

function heldThread(snapshot: ConversationSnapshot, messages: readonly HeldMessage[]): HeldThread {
  return { agentId: snapshot.agentId, threadId: snapshot.threadId, revision: snapshot.revision, messages };
}

function changedMessages(
  base: HeldThread | undefined,
  snapshot: ConversationSnapshot,
  change: AgentTaskConversationChange,
): HeldMessage[] | null {
  if (
    !base ||
    base.revision !== change.baseRevision ||
    base.agentId !== snapshot.agentId ||
    base.threadId !== snapshot.threadId
  )
    return null;
  const replaced = new Set(change.removedIds);
  for (const message of snapshot.messages) replaced.add(message.id);
  const messages = base.messages.filter((message) => !replaced.has(message.id));
  if (messages.length + snapshot.messages.length !== change.length) return null;
  for (const [at, message] of snapshot.messages.entries()) {
    const index = change.indexes[at];
    if (index === undefined || index > messages.length) return null;
    messages.splice(index, 0, heldMessage(message));
  }
  return messages;
}

export class AgentTaskConversations {
  readonly #threads = new Map<string, HeldThread>();
  readonly #reads = new Map<string, AgentTaskConversationRead>();
  readonly #failedReads = new Map<string, AgentTaskConversationRead>();

  receive<T extends { type: string }>(event: T | ThreadEvent): ReceivedThreadEvent<T> {
    if (!isThreadEvent(event)) return { event, read: null };
    if (event.type === "agent-task-conversation-delta") {
      const failed = this.#failedReads.get(event.taskId);
      const started = failed ? this.#requireRead(event.taskId, failed) : null;
      const read = this.#reads.get(event.taskId);
      if (!read) return { event, read: null };
      read.deltas.push(event);
      return { event: null, read: started };
    }
    const { taskId, snapshot } = event;
    if (event.type === "agent-task-conversation") {
      this.#reads.delete(taskId);
      this.#hold(taskId, heldThread(snapshot, snapshot.messages.map(heldMessage)));
      return { event, read: null };
    }
    const messages = changedMessages(this.#threads.get(taskId), snapshot, event.change);
    if (!messages) {
      this.#threads.delete(taskId);
      return { event: null, read: this.#requireRead(taskId, snapshot) };
    }
    this.#reads.delete(taskId);
    this.#hold(taskId, heldThread(snapshot, messages));
    return {
      event: {
        type: "agent-task-conversation",
        taskId,
        snapshot: { ...snapshot, messages: messages.map((message) => JSON.parse(message.encoded)) },
      },
      read: null,
    };
  }

  readonly recover = Effect.fn("AgentTaskConversations.recover")(function* <E, R, E2, R2>(
    this: AgentTaskConversations,
    read: AgentTaskConversationRead,
    request: Effect.Effect<ConversationSnapshot, E, R>,
    emit: (event: ThreadConversationEvent | ThreadDeltaEvent) => Effect.Effect<void, E2, R2>,
  ) {
    let retries = 0;
    while (this.#reads.get(read.taskId) === read) {
      const revision = read.revision;
      const result = yield* Effect.exit(request);
      if (this.#reads.get(read.taskId) !== read) return;
      if (Exit.isSuccess(result) && result.value.revision >= read.revision) {
        const snapshot = result.value;
        this.#reads.delete(read.taskId);
        yield* emit({ type: "agent-task-conversation", taskId: read.taskId, snapshot });
        for (const delta of read.deltas) if (delta.revision > snapshot.revision) yield* emit(delta);
        return;
      }
      if (read.revision !== revision) {
        retries = 0;
        continue;
      }
      const delay = READ_RETRY_DELAYS_MS[retries];
      if (delay === undefined) {
        this.#reads.delete(read.taskId);
        this.#failedReads.set(read.taskId, read);
        for (const delta of read.deltas) yield* emit(delta);
        return;
      }
      retries += 1;
      yield* Effect.sleep(Duration.millis(delay));
    }
  });

  reset(): void {
    this.#threads.clear();
    this.#failedReads.clear();
  }

  clear(): void {
    this.#threads.clear();
    this.#reads.clear();
    this.#failedReads.clear();
  }

  #requireRead(
    taskId: string,
    { agentId, revision }: Pick<ConversationSnapshot, "agentId" | "revision">,
  ): AgentTaskConversationRead | null {
    this.#failedReads.delete(taskId);
    const pending = this.#reads.get(taskId);
    if (pending?.agentId === agentId) {
      pending.revision = Math.max(pending.revision, revision);
      return null;
    }
    const read = { agentId, taskId, revision, deltas: [] };
    this.#reads.set(taskId, read);
    return read;
  }

  #hold(taskId: string, thread: HeldThread): void {
    this.#failedReads.delete(taskId);
    this.#threads.delete(taskId);
    this.#threads.set(taskId, thread);
    if (this.#threads.size <= HELD_THREAD_LIMIT) return;
    const [oldest] = this.#threads.keys();
    if (oldest !== undefined) this.#threads.delete(oldest);
  }
}
