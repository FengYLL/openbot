import { ROUTINE_QUIET_ANSWER_ITEM_TYPE, routineQuietStepsItemId } from "@openbot/contracts/ipc";
import type {
  AgentMessage,
  ChatActionMarkerModel,
  RoutineRunMarkerModel,
  RoutineRunMarkerTransition,
} from "@openbot/ui/data";
import { startsDay } from "./agent-message-timeline";

type RoutineRunMarker = RoutineRunMarkerModel;

interface IndexedTransition extends RoutineRunMarkerTransition {
  index: number;
  message: AgentMessage;
  marker: RoutineRunMarker;
}

function waitWakeIds(messages: readonly AgentMessage[]): ReadonlySet<string> {
  const shownRuns = new Set<string>();
  const wakes = new Set<string>();
  for (const message of messages) {
    const marker = routineRunMarker(message);
    if (!marker) continue;
    if (marker.card || message.itemType !== "routine") shownRuns.add(marker.runId);
    else if (shownRuns.has(marker.runId)) wakes.add(message.id);
  }
  return wakes;
}

function mainChatWakeIds(messages: readonly AgentMessage[]): ReadonlySet<string> {
  const wakes = new Set(waitWakeIds(messages));
  const sent = new Set<string>();
  for (const message of messages) {
    const marker = routineRunMarker(message);
    if (!marker || marker.card || message.itemType !== "routine") continue;
    const delivery = JSON.stringify([marker.runId, message.body]);
    if (sent.has(delivery)) wakes.add(message.id);
    sent.add(delivery);
  }
  return wakes;
}

export function withoutWaitWakes(messages: readonly AgentMessage[]): AgentMessage[] {
  const wakes = waitWakeIds(messages);
  return messages.filter((message) => !wakes.has(message.id));
}

export function summarizeRoutineRunMessages(messages: readonly AgentMessage[]): AgentMessage[] {
  const transitionsByRun = new Map<string, IndexedTransition[]>();
  const wakes = mainChatWakeIds(messages);

  messages.forEach((message, index) => {
    const marker = routineRunMarker(message);
    if (!marker || wakes.has(message.id)) return;
    const transitions = transitionsByRun.get(marker.runId) ?? [];
    transitions.push({ index, status: marker.status, timestamp: marker.timestamp, message, marker });
    transitionsByRun.set(marker.runId, transitions);
  });

  return messages.flatMap((message, index) => {
    const marker = routineRunMarker(message);
    if (!marker) return [message];
    if (wakes.has(message.id)) return [];
    const transitions = transitionsByRun.get(marker.runId) ?? [];
    const latest = transitions.at(-1);
    if (!latest || transitions.length === 1) return [message];
    if (transitions[0]?.index === index) {
      const { createdAt: _latestCreatedAt, ...latestRow } = latest.message;
      return [
        {
          ...latestRow,
          id: message.id,
          time: message.time,
          ...(message.createdAt === undefined ? {} : { createdAt: message.createdAt }),
          actionMarker: {
            ...latest.marker,
            previousTransitions: transitions.slice(0, -1).map(({ status, timestamp }) => ({ status, timestamp })),
          },
        },
      ];
    }

    return [];
  });
}

function routineRunMarker(message: AgentMessage): RoutineRunMarker | null {
  return message.actionMarker?.kind === "routine-run" ? message.actionMarker : null;
}

function collapsibleRun(row: AgentMessage): RoutineRunMarker | null {
  const run = routineRunMarker(row);
  if (!run || run.expanded || run.card || run.status !== "succeeded") return null;
  return run;
}

export function groupRoutineRunMarkers(
  messages: readonly AgentMessage[],
  firstUnreadMessageId?: string | null,
): AgentMessage[] {
  const timeline: AgentMessage[] = [];
  let index = 0;
  while (index < messages.length) {
    const row = messages[index++];
    if (!row) continue;
    const run = collapsibleRun(row);
    if (!run) {
      timeline.push(row);
      continue;
    }
    const runs = [{ id: row.id, marker: run }];
    let tail = row;
    let latest = run;
    for (let next = messages[index]; next && next.id !== firstUnreadMessageId; next = messages[index]) {
      const match = collapsibleRun(next);
      if (!match || match.routineId !== run.routineId || startsDay(tail, next)) break;
      runs.push({ id: next.id, marker: match });
      tail = next;
      latest = match;
      index++;
    }
    if (runs.length === 1) timeline.push(row);
    else {
      const { routineId, routineName, timestamp } = latest;
      const actionMarker: RoutineRunGroupMarker = {
        kind: "routine-run-group",
        runs,
        routineId,
        routineName,
        timestamp,
      };
      timeline.push({ ...row, actionMarker });
    }
  }
  return timeline;
}

type RoutineRunGroupMarker = Extract<ChatActionMarkerModel, { kind: "routine-run-group" }>;

export type RoutineRunOpenState = ReadonlyMap<string, boolean>;

export function routineRunToggleKey(marker: RoutineRunMarker | RoutineRunGroupMarker): string {
  return marker.kind === "routine-run" ? marker.runId : `group:${marker.runs[0]?.marker.runId ?? ""}`;
}

export function routineRunTurnMessages(
  stored: readonly AgentMessage[],
  drawn: readonly AgentMessage[],
): Map<string, AgentMessage[]> {
  const runByTurn = new Map<string, string>();
  const sharedTurns = new Set<string>();
  const wakes = mainChatWakeIds(stored);
  for (const message of stored) {
    if (!message.turnId || wakes.has(message.id)) continue;
    if (message.routine) {
      const runId = runByTurn.get(message.turnId);
      if (runId !== undefined && runId !== message.routine.runId) sharedTurns.add(message.turnId);
      runByTurn.set(message.turnId, message.routine.runId);
    } else if (message.author === "you" || fromTeammate(message)) {
      sharedTurns.add(message.turnId);
    }
  }
  for (const turnId of sharedTurns) runByTurn.delete(turnId);
  const turns = new Map<string, AgentMessage[]>();
  if (runByTurn.size === 0) return turns;
  for (const message of drawn) {
    if (!message.turnId || message.routine || message.author === "you") continue;
    const runId = runByTurn.get(message.turnId);
    if (!runId) continue;
    const messages = turns.get(runId) ?? [];
    messages.push(message);
    turns.set(runId, messages);
  }
  return turns;
}

function fromTeammate(message: AgentMessage): boolean {
  return message.senderAgentId !== undefined && message.exchange?.direction !== "outgoing";
}

export function placeRoutineRunTurns(
  rows: readonly AgentMessage[],
  turns: ReadonlyMap<string, readonly AgentMessage[]>,
  openRuns: RoutineRunOpenState,
): AgentMessage[] {
  const placed = new Set<string>();
  for (const row of rows) {
    const marker = routineRunMarker(row);
    for (const message of (marker && turns.get(marker.runId)) ?? []) placed.add(message.id);
  }
  return rows.flatMap((row) => {
    if (placed.has(row.id)) return [];
    const marker = routineRunMarker(row);
    const messages = marker ? turns.get(marker.runId) : undefined;
    if (!marker || !messages?.length) return [row];
    const expanded = openRuns.get(routineRunToggleKey(marker)) ?? routineRunOpenByDefault(marker, messages);
    return [{ ...row, actionMarker: { ...marker, expanded } }, ...(expanded ? messages : [])];
  });
}

function routineRunOpenByDefault(marker: RoutineRunMarker, messages: readonly AgentMessage[]): boolean {
  if (marker.status === "queued" || marker.status === "running" || marker.status === "needs-attention") return true;
  return messages.some((message) => message.itemType !== ROUTINE_QUIET_ANSWER_ITEM_TYPE && !quietRunStepsRow(message));
}

export function quietRunStepsRow(message: AgentMessage): boolean {
  return (
    message.kind === "thinking" &&
    message.turnId !== undefined &&
    message.itemIds?.includes(routineQuietStepsItemId(message.turnId)) === true
  );
}

export function expandRoutineRunGroups(
  rows: readonly AgentMessage[],
  runRows: readonly AgentMessage[],
  turns: ReadonlyMap<string, readonly AgentMessage[]>,
  openRuns: RoutineRunOpenState,
): AgentMessage[] {
  const runRowById = new Map(runRows.map((row) => [row.id, row]));
  return rows.flatMap((row) => {
    const group = row.actionMarker?.kind === "routine-run-group" ? row.actionMarker : null;
    if (!group) return [row];
    const expanded = openRuns.get(routineRunToggleKey(group)) ?? false;
    const groupRow = { ...row, actionMarker: { ...group, expanded } };
    if (!expanded) return [groupRow];
    return [
      groupRow,
      ...group.runs.flatMap(({ id, marker }) => {
        const runRow = runRowById.get(id);
        if (!runRow) return [];
        const { expanded: _expanded, ...runMarker } = marker;
        return [
          { ...runRow, id: routineRunGroupEntryId(id), animate: false, actionMarker: runMarker },
          ...(turns.get(marker.runId) ?? []),
        ];
      }),
    ];
  });
}

function routineRunGroupEntryId(messageId: string): string {
  return `${messageId}:routine-run-group-entry`;
}
