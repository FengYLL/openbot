import { INPUT_LIMITS } from "../input-limits";
import { type DynamicRecord, isDynamicRecord, isString } from "../runtime-values";
import { decodeTeamProtocolV2Json } from "./webrtc-framing";

export const TEAMMATE_THREADS_CAPABILITY = "teammate-threads-v1";

const MAXIMUM_DEPTH = 12;

interface RecipientThread {
  taskId: string;
  title: string;
}

function eachOutgoingExchange(
  value: unknown,
  visit: (messageId: string, exchange: DynamicRecord) => void,
  depth = 0,
): void {
  if (depth > MAXIMUM_DEPTH) return;
  if (Array.isArray(value)) {
    for (const item of value) eachOutgoingExchange(item, visit, depth + 1);
    return;
  }
  if (!isDynamicRecord(value)) return;
  if (isString(value.id) && isDynamicRecord(value.exchange) && value.exchange.direction === "outgoing")
    visit(value.id, value.exchange);
  for (const child of Object.values(value)) eachOutgoingExchange(child, visit, depth + 1);
}

function recipientThread(value: unknown): RecipientThread | undefined {
  if (!isDynamicRecord(value) || !isString(value.taskId) || !isString(value.title)) return undefined;
  const { taskId, title } = value;
  if (!taskId || taskId.length > INPUT_LIMITS.identifier || title.length > INPUT_LIMITS.agentTaskTitle)
    return undefined;
  return { taskId, title };
}

function recipientThreads(source: unknown): ReadonlyMap<string, RecipientThread> {
  const threads = new Map<string, RecipientThread>();
  eachOutgoingExchange(source, (messageId, exchange) => {
    const thread = recipientThread(exchange.recipientThread);
    if (thread) threads.set(messageId, thread);
  });
  return threads;
}

function apply(target: unknown, threads: ReadonlyMap<string, RecipientThread>): void {
  eachOutgoingExchange(target, (messageId, exchange) => {
    const thread = threads.get(messageId);
    if (thread) Object.assign(exchange, { recipientThread: { ...thread } });
  });
}

export function addRecipientThreads(target: unknown, source: unknown): void {
  const threads = recipientThreads(source);
  if (threads.size > 0) apply(target, threads);
}

export function withRecipientThreads(encoded: string, source: unknown): string {
  const threads = recipientThreads(source);
  if (threads.size === 0) return encoded;
  const value = decodeTeamProtocolV2Json(JSON.parse(encoded));
  apply(value, threads);
  return JSON.stringify(value);
}
