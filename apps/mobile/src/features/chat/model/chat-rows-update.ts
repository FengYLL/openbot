import type { ChatListRow } from "./chat-list-view";
import { chatRowHolding, lastRowMarkerId } from "./chat-messages";

export function rowsReplaced(before: readonly ChatListRow[], after: readonly ChatListRow[]): boolean {
  const last = before.at(-1);
  if (!last || after.length === 0 || after.some((row) => row.id === last.id)) return false;
  const kept = new Set(before.map((row) => row.id));
  return !after.some((row) => kept.has(row.id));
}

interface AddedRow {
  id: string;
  afterOwnMessage: boolean;
}

function indexOfRow(rows: readonly ChatListRow[], row: ChatListRow): number {
  const index = rows.findLastIndex(({ id }) => id === row.id);
  return index < 0 ? chatRowHolding(rows, lastRowMarkerId(row)) : index;
}

export function firstAddedRow(before: readonly ChatListRow[], after: readonly ChatListRow[]): AddedRow | null {
  const last = before.at(-1);
  if (!last || after.at(-1)?.id === last.id) return null;
  const previousIndex = indexOfRow(after, last);
  const added = previousIndex < 0 ? undefined : after[previousIndex + 1];
  return added ? { id: added.id, afterOwnMessage: last.kind === "message" && last.author === "user" } : null;
}
