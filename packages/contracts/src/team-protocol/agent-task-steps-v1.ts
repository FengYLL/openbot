import { INPUT_LIMITS } from "../input-limits";
import { isBoundedString, isIdentifier } from "../ipc-bounded-values";
import { CONVERSATION_TRACE_TEXT_LIMIT } from "../ipc-conversation-trace";
import { isDynamicRecord } from "../runtime-values";

export const AGENT_TASK_STEPS_CAPABILITY = "agent-task-steps-v1";

export interface AgentTaskStepEvent {
  type: "agent-task-step";
  taskId: string;
  agentId: string;
  threadId: string;
  turnId: string;
  step: number;
  detail: string;
  running?: boolean;
  error?: string;
}

export function isAgentTaskStepEvent(value: unknown): value is AgentTaskStepEvent {
  return (
    isDynamicRecord(value) &&
    value.type === "agent-task-step" &&
    isIdentifier(value.taskId) &&
    isIdentifier(value.agentId) &&
    isIdentifier(value.threadId) &&
    isIdentifier(value.turnId) &&
    typeof value.step === "number" &&
    Number.isSafeInteger(value.step) &&
    value.step >= 0 &&
    isBoundedString(value.detail, INPUT_LIMITS.agentTaskProgress) &&
    (value.running === undefined || typeof value.running === "boolean") &&
    (value.error === undefined || isBoundedString(value.error, CONVERSATION_TRACE_TEXT_LIMIT))
  );
}

export function agentTaskStepEvent(value: unknown): AgentTaskStepEvent | null {
  if (!isDynamicRecord(value) || value.type !== "agent-task-step") return null;
  if (!isAgentTaskStepEvent(value)) throw new Error("Invalid agent task step.");
  const { type, taskId, agentId, threadId, turnId, step, detail, running, error } = value;
  return {
    type,
    taskId,
    agentId,
    threadId,
    turnId,
    step,
    detail,
    ...(running ? { running } : {}),
    ...(error ? { error } : {}),
  };
}
