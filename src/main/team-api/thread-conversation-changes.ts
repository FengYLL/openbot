import { createHash } from "node:crypto";
import type { AgentEvent, ConversationMessage, ConversationSnapshot } from "@openbot/contracts/ipc";
import type { AgentTaskConversationChangeEvent } from "@openbot/contracts/team-protocol/agent-task-conversation-changes-v1";

type ThreadConversationEvent = Extract<AgentEvent, { type: "agent-task-conversation" }>;

interface SentThread {
  agentId: string;
  threadId: string | null;
  revision: number;
  ids: readonly string[];
  digests: readonly string[];
}

interface MessageDigest {
  value: string;
  hasImage: boolean;
}

export interface ThreadConversationUpdate {
  change: AgentTaskConversationChangeEvent | null;
  sent: () => void;
}

const SENT_THREAD_LIMIT = 16;
const messageDigests = new WeakMap<ConversationMessage, MessageDigest>();

function messageDigest(message: ConversationMessage): MessageDigest {
  const known = messageDigests.get(message);
  if (known) return known;
  const encoded = JSON.stringify(message);
  const digest = {
    value: createHash("sha256").update(encoded).digest("base64"),
    hasImage: encoded.includes('"kind":"image"'),
  };
  messageDigests.set(message, digest);
  return digest;
}

function withCurrentImageFacts(
  messages: readonly ConversationMessage[],
  addImageFacts: ((messages: readonly ConversationMessage[]) => void) | null,
): readonly ConversationMessage[] {
  if (!addImageFacts || !messages.some((message) => messageDigest(message).hasImage)) return messages;
  const enriched = messages.map((message) => (messageDigest(message).hasImage ? structuredClone(message) : message));
  addImageFacts(enriched);
  return enriched;
}

function changeSince(
  base: SentThread,
  taskId: string,
  snapshot: ConversationSnapshot,
  messages: readonly ConversationMessage[],
  next: SentThread,
): AgentTaskConversationChangeEvent | null {
  if (base.agentId !== next.agentId || base.threadId !== next.threadId || next.revision < base.revision) return null;
  const positions = new Map(base.ids.map((id, position) => [id, position]));
  const kept = new Set<string>();
  const indexes: number[] = [];
  let last = -1;
  for (const [index, id] of next.ids.entries()) {
    const position = positions.get(id);
    if (position !== undefined) {
      if (position <= last) return null;
      last = position;
      kept.add(id);
    }
    if (position === undefined || base.digests[position] !== next.digests[index]) indexes.push(index);
  }
  const removedIds = base.ids.filter((id) => !kept.has(id));
  if (indexes.length === next.ids.length) return null;
  if (next.revision === base.revision && (indexes.length > 0 || removedIds.length > 0)) return null;
  return {
    type: "agent-task-conversation-change",
    taskId,
    snapshot: { ...snapshot, messages: indexes.flatMap((index) => messages[index] ?? []) },
    change: { baseRevision: base.revision, length: next.ids.length, removedIds, indexes },
  };
}

export class ThreadConversationChanges {
  readonly #sent = new Map<string, SentThread>();

  update(
    { taskId, snapshot }: ThreadConversationEvent,
    addImageFacts: ((messages: readonly ConversationMessage[]) => void) | null,
  ): ThreadConversationUpdate {
    const messages = withCurrentImageFacts(snapshot.messages, addImageFacts);
    const ids = messages.map((message) => message.id);
    if (new Set(ids).size !== ids.length) return { change: null, sent: () => this.#sent.delete(taskId) };
    const next: SentThread = {
      agentId: snapshot.agentId,
      threadId: snapshot.threadId,
      revision: snapshot.revision,
      ids,
      digests: messages.map((message) => messageDigest(message).value),
    };
    const base = this.#sent.get(taskId);
    const change = base ? changeSince(base, taskId, snapshot, messages, next) : null;
    const isRepeatedRevision = !change && base?.revision === next.revision;
    return { change, sent: () => (isRepeatedRevision ? this.#sent.delete(taskId) : this.#hold(taskId, next)) };
  }

  clear(): void {
    this.#sent.clear();
  }

  #hold(taskId: string, thread: SentThread): void {
    this.#sent.delete(taskId);
    this.#sent.set(taskId, thread);
    if (this.#sent.size <= SENT_THREAD_LIMIT) return;
    const [oldest] = this.#sent.keys();
    if (oldest !== undefined) this.#sent.delete(oldest);
  }
}
