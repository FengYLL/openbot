import { CHAT_VISUAL_ITEM_TYPE_PREFIX } from "@openbot/contracts/chat-visual";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  AGENT_WELCOME_ITEM_TYPE,
  type AgentSummary,
  type AskSideQuestionInput,
  CHANNEL_RESUME_ITEM_TYPE,
  CONVERSATION_PLAN_ITEM_TYPE,
  CONVERSATION_SUBAGENTS_ITEM_TYPE,
  type ConversationMessage,
  type ConversationTraceStep,
  type HostSharedInstructions,
  ROUTINE_QUIET_ANSWER_ITEM_TYPE,
} from "@openbot/contracts/ipc";
import { instructionsFileSection, sharedInstructionsSection, tagSafe } from "./developer-instructions";
import { openBotSideQuestionPersonality } from "./openbot-personality";
import type { PromptInstructionsFile } from "./workspace-instructions";

export interface SideQuestionRuntimeState {
  readonly turnRunning: boolean | "unknown";
  readonly turnStartedAt: string | "unknown" | null;
}

export const UNKNOWN_SIDE_QUESTION_RUNTIME: SideQuestionRuntimeState = {
  turnRunning: "unknown",
  turnStartedAt: "unknown",
};

export function sideQuestionRuntimeState(
  activeTurnId: string | null | undefined,
  startedAt: number | null,
): SideQuestionRuntimeState {
  if (activeTurnId === undefined) return UNKNOWN_SIDE_QUESTION_RUNTIME;
  if (activeTurnId === null) return { turnRunning: false, turnStartedAt: null };
  return {
    turnRunning: true,
    turnStartedAt: startedAt === null ? "unknown" : new Date(startedAt).toISOString(),
  };
}

export interface SideQuestionLiveStep {
  readonly toolName?: string;
  readonly command?: string;
  readonly progress?: string;
  readonly status: "running" | "done" | "failed";
  readonly startedAt: string;
  readonly endedAt: string | null;
}

export interface SideQuestionLiveTurn {
  readonly commentary: readonly string[];
  readonly steps: readonly SideQuestionLiveStep[];
}

export function sideQuestionLiveTurn(
  messages: readonly ConversationMessage[],
  turnId: string | null,
  steps: readonly ConversationTraceStep[],
): SideQuestionLiveTurn | null {
  if (turnId === null) return null;
  const commentary = messages
    .filter((message) => message.turnId === turnId && message.itemType === "commentary")
    .map((message) => message.text.trim().slice(0, LIVE_TURN_TEXT_LIMIT))
    .filter((text) => text !== "")
    .slice(-LIVE_TURN_COMMENTARY_LIMIT);
  const liveSteps = steps
    .filter((step) => step.kind === "tool")
    .slice(-LIVE_TURN_STEP_LIMIT)
    .map((step): SideQuestionLiveStep => {
      const progress = step.text?.trim().slice(0, LIVE_TURN_TEXT_LIMIT);
      return {
        ...(step.toolName ? { toolName: step.toolName.slice(0, LIVE_TURN_FIELD_LIMIT) } : {}),
        ...(step.command ? { command: step.command.slice(0, LIVE_TURN_FIELD_LIMIT) } : {}),
        ...(progress ? { progress } : {}),
        status: step.failed ? "failed" : step.endedAt !== null ? "done" : "running",
        startedAt: step.startedAt,
        endedAt: step.endedAt,
      };
    });
  if (commentary.length === 0 && liveSteps.length === 0) return null;
  return { commentary, steps: liveSteps };
}

export const SIDE_QUESTION_CHAT_MESSAGES = 60;
const LIVE_TURN_COMMENTARY_LIMIT = 5;
const LIVE_TURN_STEP_LIMIT = 12;
const LIVE_TURN_TEXT_LIMIT = 600;
const LIVE_TURN_FIELD_LIMIT = 200;
const MESSAGE_CHARACTERS = INPUT_LIMITS.sideQuestionEarlierText;
const CHAT_CHARACTERS = 60_000;
const EARLIER_CHARACTERS = 60_000;

export function promptJson(value: unknown): string {
  return tagSafe(JSON.stringify(value));
}

function chatMessage(message: ConversationMessage): boolean {
  return (
    (message.author === "user" || message.author === "assistant" || message.author === "agent") &&
    message.text.trim().length > 0 &&
    message.itemType !== "commentary" &&
    message.itemType !== "question_prompt" &&
    message.itemType !== "agent_attachment" &&
    message.itemType !== AGENT_WELCOME_ITEM_TYPE &&
    message.itemType !== CHANNEL_RESUME_ITEM_TYPE &&
    !message.itemType?.startsWith(CHAT_VISUAL_ITEM_TYPE_PREFIX) &&
    message.itemType !== CONVERSATION_PLAN_ITEM_TYPE &&
    message.itemType !== CONVERSATION_SUBAGENTS_ITEM_TYPE &&
    message.itemType !== ROUTINE_QUIET_ANSWER_ITEM_TYPE
  );
}

export function chatTranscript(
  agent: Pick<AgentSummary, "name">,
  messages: readonly ConversationMessage[],
  { budget = CHAT_CHARACTERS, routineSender }: { budget?: number; routineSender?: string } = {},
) {
  const entries: { from: string; text: string }[] = [];
  let characters = 0;
  for (const message of [...messages].filter(chatMessage).reverse()) {
    const text = message.text.slice(0, MESSAGE_CHARACTERS);
    if (characters + text.length > budget) break;
    characters += text.length;
    const from =
      message.author === "user"
        ? routineSender && (message.source === "routine" || message.itemType === "routine")
          ? routineSender
          : (message.senderMember?.name ?? "User")
        : message.senderAgentId
          ? "Another agent"
          : agent.name;
    entries.push({ from, text });
  }
  return entries.reverse();
}

function earlierTurns(input: AskSideQuestionInput) {
  const turns: AskSideQuestionInput["earlier"] = [];
  let characters = 0;
  for (const turn of [...input.earlier].reverse()) {
    const question = turn.question.slice(0, MESSAGE_CHARACTERS);
    const answer = turn.answer.slice(0, MESSAGE_CHARACTERS);
    if (characters + question.length + answer.length > EARLIER_CHARACTERS) break;
    characters += question.length + answer.length;
    turns.push({ question, answer });
  }
  return turns.reverse();
}

export function sideQuestionPrompt(
  agent: AgentSummary,
  messages: readonly ConversationMessage[],
  input: AskSideQuestionInput,
  instructionsFile?: PromptInstructionsFile | null,
  sharedInstructions?: HostSharedInstructions,
  runtime: SideQuestionRuntimeState = UNKNOWN_SIDE_QUESTION_RUNTIME,
  liveTurn: SideQuestionLiveTurn | null = null,
): string {
  const earlier = earlierTurns(input);
  return [
    openBotSideQuestionPersonality(agent.name, agent.title),
    "<agent_profile>",
    promptJson({
      name: agent.name,
      title: agent.title.trim() || "General assistant",
      description: agent.description.trim() || "No additional description configured.",
    }),
    "</agent_profile>",
    "Runtime state of your agent when this side question was sent to you. turnRunning true means a turn is still in progress and turnStartedAt is when it started; turnRunning false means no turn is running and turnStartedAt is null. If a value is unknown, say that you cannot determine it. Do not guess progress, steps, or results.",
    "<runtime_state>",
    promptJson(runtime),
    "</runtime_state>",
    ...(liveTurn
      ? [
          "Live state of the turn that is still running for your agent: latest commentary and tool steps. It can be incomplete. Use it only to answer what the agent is doing now.",
          "<live_turn>",
          promptJson(liveTurn),
          "</live_turn>",
        ]
      : []),
    ...instructionsFileSection(instructionsFile),
    ...sharedInstructionsSection(sharedInstructions, instructionsFile?.fileName ?? "AGENTS.md"),
    "<chat>",
    promptJson(chatTranscript(agent, messages)),
    "</chat>",
    ...(earlier.length > 0 ? ["<earlier_side_questions>", promptJson(earlier), "</earlier_side_questions>"] : []),
    "<side_question>",
    promptJson(input.question),
    "</side_question>",
  ].join("\n");
}
