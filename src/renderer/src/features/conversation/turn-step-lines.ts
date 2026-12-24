import type { AgentMessage } from "@openbot/ui/data";

export type TurnStepLines = Readonly<
  Record<string, readonly { id: string; text: string; at: number; error?: string | undefined }[]>
>;

const TURN_LIMIT = 200;
const LINE_LIMIT = 200;

export function appendTurnStepLine(
  lines: TurnStepLines,
  turnId: string,
  text: string,
  error?: string,
  at = Date.now(),
  step?: number,
): TurnStepLines {
  const turn = lines[turnId] ?? [];
  const last = turn.at(-1);
  if (!text.trim() || (last?.text === text && last.error === error)) return lines;
  const sequence = step ?? (last ? Number(last.id.slice(last.id.lastIndexOf(":") + 1)) + 1 : 0);
  if (step !== undefined && turn.some((line) => line.id === `${turnId}:${step}`)) return lines;
  const next: Record<string, TurnStepLines[string]> = { ...lines };
  delete next[turnId];
  next[turnId] = [...turn, { id: `${turnId}:${sequence}`, text, at, ...(error ? { error } : {}) }].slice(-LINE_LIMIT);
  const turns = Object.keys(next);
  for (const old of turns.slice(0, Math.max(0, turns.length - TURN_LIMIT))) delete next[old];
  return next;
}

export function linesUntilTrace(
  lines: TurnStepLines | undefined,
  messages: readonly Pick<AgentMessage, "turnId" | "trace">[],
  activeTurnId: string | null | undefined,
): TurnStepLines | undefined {
  if (!lines) return undefined;
  const traced = new Set(
    messages.flatMap(({ turnId, trace }) => (trace && turnId && turnId !== activeTurnId ? [turnId] : [])),
  );
  return Object.fromEntries(Object.entries(lines).filter(([turnId]) => !traced.has(turnId)));
}
