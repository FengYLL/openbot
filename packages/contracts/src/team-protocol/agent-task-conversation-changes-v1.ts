import { isIdentifier } from "../ipc-bounded-values";
import type { ConversationSnapshot } from "../ipc-conversations";
import { type DynamicRecord, isDynamicRecord } from "../runtime-values";

export const AGENT_TASK_CONVERSATION_CHANGES_CAPABILITY = "agent-task-conversation-changes-v1";

export interface AgentTaskConversationChange {
  baseRevision: number;
  length: number;
  removedIds: string[];
  indexes: number[];
}

export interface AgentTaskConversationChangeEvent {
  type: "agent-task-conversation-change";
  taskId: string;
  snapshot: ConversationSnapshot;
  change: AgentTaskConversationChange;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isAscendingBelow(indexes: readonly number[], length: number): boolean {
  return indexes.every((index, at) => index < length && (at === 0 || index > (indexes[at - 1] ?? 0)));
}

export function isAgentTaskConversationChange(value: unknown): value is AgentTaskConversationChange {
  return (
    isDynamicRecord(value) &&
    isCount(value.baseRevision) &&
    isCount(value.length) &&
    Array.isArray(value.removedIds) &&
    value.removedIds.every(isIdentifier) &&
    Array.isArray(value.indexes) &&
    value.indexes.every(isCount) &&
    isAscendingBelow(value.indexes, value.length)
  );
}

export function splitAgentTaskConversationChange(
  value: unknown,
): { conversation: DynamicRecord; change: AgentTaskConversationChange } | null {
  if (!isDynamicRecord(value) || value.type !== "agent-task-conversation-change") return null;
  const { change, ...conversation } = value;
  if (!isAgentTaskConversationChange(change)) throw new Error("Invalid agent task conversation change.");
  const { baseRevision, length, removedIds, indexes } = change;
  return {
    conversation: { ...conversation, type: "agent-task-conversation" },
    change: { baseRevision, length, removedIds: [...removedIds], indexes: [...indexes] },
  };
}

export function agentTaskConversationChangeEvent(
  conversation: { taskId: string; snapshot: ConversationSnapshot },
  change: AgentTaskConversationChange,
): AgentTaskConversationChangeEvent {
  const { taskId, snapshot } = conversation;
  const ids = new Set(snapshot.messages.map((message) => message.id));
  if (ids.size !== change.indexes.length || snapshot.messages.length !== change.indexes.length)
    throw new Error("Invalid agent task conversation change.");
  return { type: "agent-task-conversation-change", taskId, snapshot, change };
}
