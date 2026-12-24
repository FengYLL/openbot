import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import type { AgentEvent, AgentWait, AgentWaitsSnapshot, RoutineRun } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { redactText } from "@openbot/logging";
import { z } from "zod";
import { type OpenBotToolResponse, openBotToolFailure, openBotToolResult } from "../agent/routine-tools";
import type { RunWaits } from "../agent-routine-store";
import type { MailboxStore } from "../mailbox-store";
import type { DynamicToolCallParams } from "../protocol";
import { AgentWaitError, AgentWaitLimitError, type AgentWaitStore } from "./agent-wait-store";

export const AWAIT_EVENT_TOOL = "await_event";
export const CLOSE_WAIT_TOOL = "close_wait";
export const LIST_WAITS_TOOL = "list_waits";

const NEAR_LIMIT_MARGIN = 3;

const waitOwnerSchema = z
  .string()
  .trim()
  .min(1)
  .max(INPUT_LIMITS.identifier)
  .describe("Stable id from list_agents. Omit it for your own waits.");

export const awaitEventToolSchema = z.strictObject({
  note: z.string().trim().min(1).max(INPUT_LIMITS.agentWaitNote),
  routineId: z.string().trim().min(1).max(INPUT_LIMITS.identifier).optional(),
});

export const closeWaitToolSchema = z.strictObject({
  waitId: z.string().trim().min(1).max(INPUT_LIMITS.identifier),
  agentId: waitOwnerSchema.optional(),
});

export const listWaitsToolSchema = z.strictObject({ agentId: waitOwnerSchema.optional() });

export interface AgentWaitsHooks {
  emit(event: AgentEvent): void;
  ownsRoutine(agentId: string, routineId: string): boolean;
  hasRoutine(agentId: string): boolean;
  requireKnownAgent(agentId: string): void;
  isSideThread(agentId: string, taskId: string): boolean;
}

export interface AgentWaitsOptions {
  store: AgentWaitStore;
  mailbox: MailboxStore;
  hooks: AgentWaitsHooks;
}

export interface AgentWaitCaller {
  agentId: string;
  inExecutionThread: boolean;
}

export interface EndedRunTarget {
  waitId: string;
  openedAfterRun: boolean;
}

export class AgentWaits {
  readonly #store: AgentWaitStore;
  readonly #mailbox: MailboxStore;
  readonly #hooks: AgentWaitsHooks;

  constructor(options: AgentWaitsOptions) {
    this.#store = options.store;
    this.#mailbox = options.mailbox;
    this.#hooks = options.hooks;
  }

  list(agentId: string): AgentWaitsSnapshot {
    return { agentId, waits: this.#store.list(agentId) };
  }

  openInChat(agentId: string, isChat: (taskId: string | null) => boolean): boolean {
    return this.#store.list(agentId).some((wait) => {
      const taskId = this.#requestChatOf(wait);
      return taskId !== undefined && isChat(taskId);
    });
  }

  servesDeliveries(agentId: string, deliveryIds: readonly string[]): boolean {
    return this.#store
      .list(agentId)
      .some((wait) =>
        [wait.requestMessageId, wait.wakeDeliveryId, ...this.#userRequestsOf(wait)].some(
          (id) => id !== null && deliveryIds.includes(id),
        ),
      );
  }

  forgottenInChat(agentId: string, taskId: string | null): AgentWait[] {
    const open = this.#store
      .list(agentId)
      .filter(
        (wait) =>
          wait.wakeDeliveryId !== null &&
          this.#mailbox.turnEnded(wait.wakeDeliveryId) &&
          (this.#requestChatOf(wait) ?? null) === taskId,
      );
    if (open.length === 0) return open;
    const sent = this.#mailbox.sentWaitReminders(agentId);
    return open.filter((wait) => !sent.has(waitReminderKey(wait)));
  }

  cancel(agentId: string, waitId: string): void {
    if (!this.#store.delete(agentId, waitId)) throw new AgentWaitError(sourceText("error.backend.agentWaitGone"));
    this.#changed(agentId);
  }

  sideThreadOfWait(agentId: string, waitId: string): string | null {
    const wait = this.#store.get(agentId, waitId);
    if (!wait || (wait.wakeDeliveryId && this.#isPending(wait.wakeDeliveryId))) return null;
    return this.#sideThreadOf(wait);
  }

  wakeForRun(
    run: { agentId: string; routineId: string },
    deliveryId: string,
    waitId: string | null,
    runTaskId: string | null,
  ): { inRequestChats: Map<string | null, string[]>; stillWaking: string[] } {
    const inRun: string[] = [];
    const stillWaking: string[] = [];
    const inRequestChats = new Map<string | null, string[]>();
    const named = waitId ? this.#store.get(run.agentId, waitId) : null;
    const candidates = waitId ? (named ? [named] : []) : this.#store.forRoutineRun(run.agentId, run.routineId);
    for (const wait of candidates) {
      if (wait.wakeDeliveryId && this.#isPending(wait.wakeDeliveryId)) {
        stillWaking.push(wait.id);
        continue;
      }
      const requestChat = this.#requestChatOf(wait);
      if (requestChat === undefined || requestChat === runTaskId) inRun.push(wait.id);
      else inRequestChats.set(requestChat, [...(inRequestChats.get(requestChat) ?? []), wait.id]);
    }
    this.markWoken(run.agentId, inRun, deliveryId);
    return { inRequestChats, stillWaking };
  }

  openedInTurn(agentId: string, turnId: string): AgentWait[] {
    const requests = new Set(this.#mailbox.findDeliveriesByTurn(agentId, turnId).map(({ delivery }) => delivery.id));
    return this.#store.list(agentId).filter((wait) => requests.has(wait.requestMessageId) && wait.wokenAt === null);
  }

  leftOpenAfterWake(agentId: string): AgentWait[] {
    return this.#store
      .list(agentId)
      .filter((wait) => wait.wakeDeliveryId !== null && !this.#isPending(wait.wakeDeliveryId));
  }

  forEndedRun(
    run: RoutineRun,
    runDeliveryId: string,
    runWaits: RunWaits,
    target: EndedRunTarget | null,
  ): Map<string | null, string[]> {
    const inRequestChats = new Map<string | null, string[]>();
    for (const wait of this.#store.list(run.agentId)) {
      if ((target && target.waitId !== wait.id) || runWaits.woken.includes(wait.id)) continue;
      if (!runWaits.missed.includes(wait.id) && !this.#awaitedRun(wait, run, runDeliveryId)) continue;
      if (wait.createdAt > run.updatedAt && !target?.openedAfterRun) continue;
      if (wait.wakeDeliveryId && this.#isPending(wait.wakeDeliveryId)) continue;
      const requestChat = this.#requestChatOf(wait);
      if (requestChat === undefined) continue;
      inRequestChats.set(requestChat, [...(inRequestChats.get(requestChat) ?? []), wait.id]);
    }
    return inRequestChats;
  }

  markWoken(agentId: string, waitIds: readonly string[], deliveryId: string): void {
    if (waitIds.length === 0) return;
    this.#store.markWoken(agentId, waitIds, deliveryId);
    this.#changed(agentId);
  }

  countByAgent(): Map<string, number> {
    return this.#store.countByAgent();
  }

  wokenBy(deliveryId: string): AgentWait[] {
    return this.#store.wokenBy(deliveryId);
  }

  handleTool(params: DynamicToolCallParams, caller: AgentWaitCaller): OpenBotToolResponse | null {
    try {
      if (params.tool === AWAIT_EVENT_TOOL) return this.#awaitEvent(params, caller);
      if (params.tool === CLOSE_WAIT_TOOL) return this.#closeWait(params, caller);
      if (params.tool === LIST_WAITS_TOOL) return this.#listWaits(params, caller);
      return null;
    } catch (error) {
      if (error instanceof AgentWaitError) return openBotToolFailure(error.message);
      throw error;
    }
  }

  #awaitEvent(params: DynamicToolCallParams, caller: AgentWaitCaller): OpenBotToolResponse {
    const parsed = awaitEventToolSchema.safeParse(params.arguments);
    if (!parsed.success) return openBotToolFailure(awaitEventArgumentsError(parsed.error));
    const { note, routineId } = parsed.data;
    if (caller.inExecutionThread) return openBotToolFailure(sourceText("error.backend.agentWaitOwnChatOnly"));
    const deliveries = this.#mailbox.findDeliveriesByTurn(caller.agentId, params.turnId);
    const continued = deliveries.flatMap((context) => this.#store.wokenBy(context.delivery.id));
    if (continued.length > 0)
      return openBotToolResult({
        waitIds: continued.map((wait) => wait.id),
        note: "This run continues these open waits. To wait again, leave them open and end your turn. Open a new wait only for a different request.",
      });
    const request =
      deliveries.findLast((context) => context.delivery.sender.kind === "user") ?? deliveries.at(0) ?? null;
    if (!request) return openBotToolFailure(sourceText("error.backend.agentWaitNoRequest"));
    if (routineId && !this.#hooks.ownsRoutine(caller.agentId, routineId))
      return openBotToolFailure(sourceText("error.backend.agentWaitRoutineGone"));
    if (!this.#hooks.hasRoutine(caller.agentId))
      return openBotToolFailure(sourceText("error.backend.agentWaitNoRoutine"));
    let wait: AgentWait;
    try {
      wait = this.#store.open({
        agentId: caller.agentId,
        requestMessageId: request.delivery.id,
        requestText: request.delivery.text,
        note,
        routineId: routineId ?? null,
      });
    } catch (error) {
      if (!(error instanceof AgentWaitLimitError)) throw error;
      return {
        success: false,
        contentItems: [
          {
            type: "inputText",
            text: JSON.stringify({
              error: error.message,
              waits: this.#store.list(caller.agentId).map(waitSummary),
            }),
          },
        ],
      };
    }
    this.#changed(caller.agentId);
    const openWaits = this.#store.count(caller.agentId);
    return openBotToolResult({
      waitId: wait.id,
      openWaits,
      limit: INPUT_LIMITS.agentWaits,
      ...(openWaits >= INPUT_LIMITS.agentWaits - NEAR_LIMIT_MARGIN
        ? {
            nearLimit: `You are close to the limit of open waits. Call openbot.${LIST_WAITS_TOOL} and close the waits whose request is done.`,
          }
        : {}),
      wakes: this.#wakesText(wait),
      scriptEvent: `A local script names the wait with "waitId": "${wait.id}" next to "payload" in the body of its routine run request.`,
      next: "Say in one short sentence what you wait for, then end your turn. The run that wakes the wait repeats the request and your note in the chat where you opened the wait. When the request is done, close the wait with openbot.close_wait before you write your final answer.",
    });
  }

  #closeWait(params: DynamicToolCallParams, caller: AgentWaitCaller): OpenBotToolResponse {
    const parsed = closeWaitToolSchema.safeParse(params.arguments);
    if (!parsed.success) return openBotToolFailure(z.prettifyError(parsed.error));
    const agentId = this.#waitOwner(parsed.data.agentId, caller);
    if (!this.#store.delete(agentId, parsed.data.waitId))
      return openBotToolFailure(sourceText("error.backend.agentWaitGone"));
    this.#changed(agentId);
    return openBotToolResult({ closed: parsed.data.waitId });
  }

  #listWaits(params: DynamicToolCallParams, caller: AgentWaitCaller): OpenBotToolResponse {
    const parsed = listWaitsToolSchema.safeParse(params.arguments ?? {});
    if (!parsed.success) return openBotToolFailure(z.prettifyError(parsed.error));
    const agentId = this.#waitOwner(parsed.data.agentId, caller);
    return openBotToolResult({
      agentId,
      limit: INPUT_LIMITS.agentWaits,
      waits: this.#store.list(agentId).map(waitSummary),
    });
  }

  #waitOwner(agentId: string | undefined, caller: AgentWaitCaller): string {
    if (agentId === undefined || agentId === caller.agentId) return caller.agentId;
    try {
      this.#hooks.requireKnownAgent(agentId);
    } catch (error) {
      throw new AgentWaitError(error instanceof Error ? error.message : String(error));
    }
    return agentId;
  }

  #requestChatOf(wait: AgentWait): string | null | undefined {
    if (!this.#mailbox.getDelivery(wait.requestMessageId)) return undefined;
    const taskId = this.#mailbox.taskIdForDelivery(wait.requestMessageId);
    if (taskId === null) return null;
    return this.#hooks.isSideThread(wait.agentId, taskId) ? taskId : undefined;
  }

  #userRequestsOf(wait: AgentWait): string[] {
    const request = this.#mailbox.getDelivery(wait.requestMessageId)?.delivery;
    if (request?.sender.kind !== "agent" || request.sender.agentId === wait.agentId) return [];
    return this.#mailbox.userRequestsOfReply(wait.agentId, request.messageId).map((context) => context.delivery.id);
  }

  #sideThreadOf(wait: AgentWait): string | null {
    const taskId = this.#mailbox.taskIdForDelivery(wait.requestMessageId);
    return taskId !== null && this.#hooks.isSideThread(wait.agentId, taskId) ? taskId : null;
  }

  #wakesText(wait: AgentWait): string {
    const routine = wait.routineId ? `routine ${wait.routineId}` : "any of your routines";
    const next = `The next run of ${routine} wakes this wait, or a script event that names it.`;
    if (this.#requestChatOf(wait) === undefined) return next;
    return `A run of ${routine} that is active now wakes this wait when it ends, unless a script started that run. ${next}`;
  }

  #awaitedRun(wait: AgentWait, run: RoutineRun, runDeliveryId: string): boolean {
    if (run.source === "script" || (wait.routineId !== null && wait.routineId !== run.routineId)) return false;
    if (wait.createdAt < run.createdAt || wait.requestMessageId === runDeliveryId) return false;
    const sender = wait.wakeDeliveryId ? this.#mailbox.getDelivery(wait.wakeDeliveryId)?.delivery.sender : undefined;
    return sender?.kind !== "routine" || sender.runId !== run.id;
  }

  #isPending(deliveryId: string): boolean {
    const status = this.#mailbox.getDelivery(deliveryId)?.delivery.status;
    return status === "queued" || status === "starting" || status === "running";
  }

  #changed(agentId: string): void {
    this.#hooks.emit({ type: "waits-changed", snapshot: this.list(agentId) });
  }
}

export function waitReminderKey(wait: AgentWait): string {
  return `${wait.id}:${wait.wakeDeliveryId}`;
}

function awaitEventArgumentsError(error: z.ZodError): string {
  const unknownFields = error.issues.flatMap((issue) => (issue.code === "unrecognized_keys" ? issue.keys : []));
  if (unknownFields.length > 0)
    return sourceText("error.backend.agentWaitUnknownFields", { fields: redactText(unknownFields.join(", ")) });
  if (error.issues.every(({ path }) => path[0] === "note")) return sourceText("error.backend.agentWaitNoteRequired");
  return `${z.prettifyError(error)}\nCorrect the arguments and retry.`;
}

function waitSummary(wait: AgentWait) {
  return {
    waitId: wait.id,
    note: wait.note,
    openedAt: wait.createdAt,
    routineId: wait.routineId,
    wokenAt: wait.wokenAt,
  };
}

export function wokenWaitsPromptText(waits: readonly AgentWait[]): string | null {
  if (waits.length === 0) return null;
  return [
    "--- open waits that this run wakes ---",
    `You opened these waits with openbot.${AWAIT_EVENT_TOOL}. Continue each request with what this run brings. When a request is done, or can no longer be done, first call openbot.${CLOSE_WAIT_TOOL} with its wait id, then write the full result for the user as your final answer. When work remains, continue it, or leave the wait open to wait for the next run again.`,
    ...waits.flatMap((wait) => [
      "",
      `Wait ID: ${wait.id}`,
      `Opened: ${wait.createdAt}`,
      `Your note: ${wait.note}`,
      "The request it continues:",
      wait.requestText,
    ]),
    "--- end of open waits ---",
  ].join("\n");
}
