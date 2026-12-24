import { randomUUID } from "node:crypto";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import type { AgentPromptQuestion, QueueDelivery } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { z } from "zod";
import { type MailboxStore, TEAMMATE_QUESTION_KEY_PREFIX } from "../mailbox-store";
import type { DynamicToolCallParams, RequestId } from "../protocol";
import type { AttentionRegistry, TeammateQuestion } from "./attention-registry";
import type { ConversationRuntime } from "./conversation-runtime";
import type { MailboxSync } from "./mailbox-sync";
import { openBotToolFailure, openBotToolResult } from "./routine-tools";
import { toolStep, toToolOperationFailed } from "./tool-operation";

export const ANSWER_TEAMMATE_QUESTION_TOOL = "answer_teammate_question";

export const answerTeammateQuestionToolSchema = z.strictObject({
  messageId: z.string().trim().min(1).max(INPUT_LIMITS.identifier),
  answers: z.array(z.string().trim().min(1).max(INPUT_LIMITS.promptAnswerText)).min(1),
});

const PERSON_ANSWER_LIMIT = 300;
const PERSON_ANSWERS_PER_REQUEST = 5;

const QUESTION_CLOSED =
  "This question does not wait for your answer any more: a person answered it, it closed, or the teammate went on without an answer. Do not answer it again. If the teammate still needs the information, send it with openbot.send_message.";

interface QuestionWake {
  requestId: RequestId;
  requestMessageId: string;
  askerAgentId: string;
  requesterAgentId: string;
  deliveryIds: readonly string[];
}

interface PersonAnswer {
  requestMessageId: string;
  answers: readonly string[];
}

export interface TeammateQuestionRelayHooks {
  taskForThread(threadId: string): string | null;
  taskOpen(taskId: string): boolean;
  steerAgentMessage(recipientAgentId: string, deliveryId: string): Effect.Effect<void>;
  scheduleDrain(agentId: string): void;
  agentName(agentId: string): string | undefined;
  redact(text: string): string;
}

export interface TeammateQuestionRelayOptions {
  attention: AttentionRegistry;
  mailbox: MailboxStore;
  mailboxSync: MailboxSync;
  conversation: ConversationRuntime;
  hooks: TeammateQuestionRelayHooks;
}

export class TeammateQuestionRelay {
  readonly #attention: AttentionRegistry;
  readonly #mailbox: MailboxStore;
  readonly #mailboxSync: MailboxSync;
  readonly #conversation: ConversationRuntime;
  readonly #hooks: TeammateQuestionRelayHooks;
  readonly #wakes = new Map<string, QuestionWake>();
  readonly #personAnswers = new Map<string, PersonAnswer>();
  readonly #enqueueing = new Set<{ requesterAgentId: string }>();

  constructor(options: TeammateQuestionRelayOptions) {
    this.#attention = options.attention;
    this.#mailbox = options.mailbox;
    this.#mailboxSync = options.mailboxSync;
    this.#conversation = options.conversation;
    this.#hooks = options.hooks;
  }

  readonly opened = Effect.fn("TeammateQuestionRelay.opened")(function* (
    this: TeammateQuestionRelay,
    requestId: RequestId,
  ) {
    const question = this.#attention.teammateQuestion(requestId);
    if (!question) return;
    const wokenAgentIds = new Set<string>();
    for (const requestMessageId of this.#waitingRequests(question)) {
      const requesterAgentId = this.#mailbox.requestSenderAgentId(requestMessageId);
      if (!requesterAgentId || wokenAgentIds.has(requesterAgentId)) continue;
      wokenAgentIds.add(requesterAgentId);
      yield* this.#wake(requestId, question, requestMessageId, requesterAgentId);
    }
  }, Effect.uninterruptible);

  answeredByPerson(requestId: RequestId, answers: Readonly<Record<string, readonly string[]>>): void {
    const answer = this.#hooks.redact(Object.values(answers).flat().join(", ")).replace(/\s+/gu, " ").trim();
    if (!answer) return;
    for (const wake of this.#wakes.values()) {
      if (wake.requestId !== requestId || this.#waitsForFirstTurn(wake.deliveryIds)) continue;
      const key = teammatePairKey(wake.askerAgentId, wake.requesterAgentId);
      const earlier = this.#personAnswers.get(key);
      this.#personAnswers.set(key, {
        requestMessageId: wake.requestMessageId,
        answers: [
          ...(earlier?.requestMessageId === wake.requestMessageId ? earlier.answers : []),
          answer.slice(0, PERSON_ANSWER_LIMIT),
        ].slice(-PERSON_ANSWERS_PER_REQUEST),
      });
    }
  }

  personAnswers(delivery: QueueDelivery): readonly string[] {
    if (delivery.sender.kind !== "agent") return [];
    const known = this.#personAnswers.get(teammatePairKey(delivery.sender.agentId, delivery.recipientAgentId));
    return known && known.requestMessageId === delivery.replyToMessageId ? known.answers : [];
  }

  closed(requestId: RequestId): void {
    for (const [messageId, wake] of this.#wakes) {
      if (wake.requestId !== requestId) continue;
      this.#wakes.delete(messageId);
      this.#cancelWithoutTurn(wake.requesterAgentId, wake.deliveryIds);
    }
  }

  detached(requestId: RequestId): void {
    for (const [messageId, wake] of this.#wakes) {
      if (wake.requestId !== requestId || !this.#waitsForFirstTurn(wake.deliveryIds)) continue;
      this.#wakes.delete(messageId);
      this.#cancelWithoutTurn(wake.requesterAgentId, wake.deliveryIds);
    }
  }

  dropIfClosed(deliveryId: string): boolean {
    if (!this.#mailbox.isTeammateQuestion(deliveryId) || !this.#mailbox.waitsForFirstTurn(deliveryId)) return false;
    const context = this.#mailbox.getDelivery(deliveryId);
    if (!context) return false;
    const { messageId, recipientAgentId } = context.delivery;
    const wake = this.#wakes.get(messageId);
    if (wake ? this.#attention.teammateQuestion(wake.requestId) : this.#mayBeUnregistered(recipientAgentId))
      return false;
    this.#wakes.delete(messageId);
    return this.#cancelWithoutTurn(recipientAgentId, [deliveryId]);
  }

  cancelFromEarlierRun(): void {
    for (const { agentId, deliveryId } of this.#mailbox.teammateQuestionsWithoutTurn())
      this.#mailbox.cancelNow(agentId, deliveryId);
  }

  readonly answer = Effect.fn("TeammateQuestionRelay.answer")(function* (
    this: TeammateQuestionRelay,
    params: DynamicToolCallParams,
    callerAgentId: string,
    mayReach: (agentId: string) => boolean,
  ) {
    const { messageId, answers } = yield* toolStep(() => answerTeammateQuestionToolSchema.parse(params.arguments));
    const wake = this.#wakes.get(messageId);
    const question = wake && this.#attention.teammateQuestion(wake.requestId);
    if (!wake || !question || wake.requesterAgentId !== callerAgentId || !mayReach(wake.askerAgentId))
      return openBotToolFailure(QUESTION_CLOSED);
    if (answers.length !== question.questions.length)
      return openBotToolFailure(
        `The teammate asked ${question.questions.length} question(s). Give exactly one string in answers for each question, in the same order.`,
      );
    const callerName = this.#hooks.agentName(callerAgentId) ?? callerAgentId;
    yield* this.#attention
      .respondToPrompt(
        {
          requestId: wake.requestId,
          answers: Object.fromEntries(
            question.questions.map((asked, index) => [
              asked.id,
              answerValues(asked, this.#hooks.redact(answers[index] ?? "")),
            ]),
          ),
        },
        { privileged: false, teammate: callerName },
      )
      .pipe(toToolOperationFailed);
    return openBotToolResult({
      answered: true,
      agentId: question.agentId,
      note: "The teammate continues its work now, and its result comes to you later.",
    });
  }, Effect.uninterruptible);

  #waitingRequests({ agentId, turnId, publicThreadId }: TeammateQuestion): string[] {
    const deliveries = this.#mailbox.findDeliveriesByTurn(agentId, turnId);
    if (deliveries.some(({ delivery }) => delivery.sender.kind === "user")) return [];
    const requestIds = this.#mailbox.openRequestIdsWithFollowUps(agentId, turnId);
    if (requestIds.length > 0) return requestIds;
    const taskId = this.#hooks.taskForThread(publicThreadId);
    return taskId === null ? [] : this.#mailbox.openRequestsHeldByTask(agentId, taskId);
  }

  readonly #wake = Effect.fn("TeammateQuestionRelay.wake")(function* (
    this: TeammateQuestionRelay,
    requestId: RequestId,
    question: TeammateQuestion,
    requestMessageId: string,
    requesterAgentId: string,
  ) {
    const answerTaskId = this.#mailbox.answerTaskId(question.agentId, requestMessageId, [requesterAgentId]);
    const taskId = answerTaskId && this.#hooks.taskOpen(answerTaskId) ? answerTaskId : undefined;
    const senderTaskId = this.#mailbox.teammateThreadOfRequest(question.agentId, requestMessageId);
    const enqueueing = { requesterAgentId };
    this.#enqueueing.add(enqueueing);
    const receipt = yield* this.#mailbox
      .enqueue({
        sender: { kind: "agent", agentId: question.agentId },
        requesterIds: this.#mailbox.requesterIds(requestMessageId),
        recipientAgentIds: [requesterAgentId],
        text: this.#hooks.redact(questionText(question.questions)).slice(0, INPUT_LIMITS.messageText),
        replyToMessageId: null,
        ...(taskId ? { taskId } : {}),
        ...(senderTaskId ? { senderTaskId } : {}),
        expectsReply: false,
        idempotencyKey: `${TEAMMATE_QUESTION_KEY_PREFIX}${question.turnId}:${randomUUID()}`,
      })
      .pipe(
        toToolOperationFailed,
        Effect.tap(({ messageId, deliveries }) =>
          Effect.sync(() => {
            this.#wakes.set(messageId, {
              requestId,
              requestMessageId,
              askerAgentId: question.agentId,
              requesterAgentId,
              deliveryIds: deliveries.map((delivery) => delivery.id),
            });
          }),
        ),
        Effect.ensuring(Effect.sync(() => this.#enqueueing.delete(enqueueing))),
      );
    const deliveryIds = receipt.deliveries.map((delivery) => delivery.id);
    const askerSnapshot = this.#conversation.snapshotToUpdate(question.agentId);
    if (askerSnapshot) {
      this.#mailboxSync.syncMailboxMessages(askerSnapshot);
      this.#conversation.emitConversation(askerSnapshot);
    }
    if (!this.#attention.teammateQuestion(requestId)) {
      this.#wakes.delete(receipt.messageId);
      this.#cancelWithoutTurn(requesterAgentId, deliveryIds);
      return;
    }
    for (const deliveryId of deliveryIds) yield* this.#hooks.steerAgentMessage(requesterAgentId, deliveryId);
    this.#mailboxSync.emitQueue(requesterAgentId);
    this.#hooks.scheduleDrain(requesterAgentId);
  });

  #mayBeUnregistered(requesterAgentId: string): boolean {
    return [...this.#enqueueing].some((enqueueing) => enqueueing.requesterAgentId === requesterAgentId);
  }

  #waitsForFirstTurn(deliveryIds: readonly string[]): boolean {
    return deliveryIds.some((deliveryId) => this.#mailbox.waitsForFirstTurn(deliveryId));
  }

  #cancelWithoutTurn(agentId: string, deliveryIds: readonly string[]): boolean {
    const unstarted = deliveryIds.filter((deliveryId) => this.#mailbox.waitsForFirstTurn(deliveryId));
    if (unstarted.length === 0) return false;
    for (const deliveryId of unstarted) this.#mailbox.cancelNow(agentId, deliveryId);
    this.#mailboxSync.emitQueue(agentId);
    return true;
  }
}

function teammatePairKey(askerAgentId: string, requesterAgentId: string): string {
  return `${askerAgentId}\n${requesterAgentId}`;
}

function questionText(questions: readonly AgentPromptQuestion[]): string {
  return questions
    .map((asked, index) =>
      [
        `${questions.length > 1 ? `${index + 1}. ` : ""}${asked.question}`,
        ...(asked.detail ? [asked.detail] : []),
        ...(asked.options ?? []).map(({ label, description }) =>
          description && description !== label ? `- ${label}: ${description}` : `- ${label}`,
        ),
      ].join("\n"),
    )
    .join("\n\n");
}

function answerValues(asked: AgentPromptQuestion, answer: string): string[] {
  if (!asked.multiSelect) return [answer];
  return answer
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, INPUT_LIMITS.promptAnswersPerQuestion);
}
