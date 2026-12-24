import { useLayoutEffect, useRef } from "react";
import type { ChatListRow } from "../model/chat-list-view";
import { firstAddedRow, rowsReplaced } from "../model/chat-rows-update";

interface PlacementInput {
  conversationKey: string;
  rows: readonly ChatListRow[];
  requested: number;
  focusId: string | null;
  focusUnread: boolean;
  focusIndex: number;
  readerMoved: boolean;
  showsArrivals: boolean;
}

interface Placement {
  key: string;
  generation: number;
  index: number | null;
  focusId: string | null;
}

interface Drawn extends PlacementInput {
  placement: Placement;
  firstArrivalId: string | null;
}

function arrivalOf(drawn: Drawn, next: PlacementInput) {
  return next.showsArrivals && drawn.rows !== next.rows ? firstAddedRow(drawn.rows, next.rows) : null;
}

function arrivalShowsFocus(drawn: Drawn, next: PlacementInput): boolean {
  const arrivalId = drawn.firstArrivalId ?? arrivalOf(drawn, next)?.id;
  const lastRowBefore = arrivalId === undefined ? -1 : next.rows.findIndex((row) => row.id === arrivalId) - 1;
  return lastRowBefore >= 0 && next.focusIndex >= lastRowBefore;
}

function needsPlacement(drawn: Drawn, next: PlacementInput): boolean {
  if (drawn.conversationKey !== next.conversationKey || drawn.requested !== next.requested) return true;
  if (drawn.rows.length === 0) return next.rows.length > 0;
  if (rowsReplaced(drawn.rows, next.rows)) return true;
  if (next.focusId === null || next.focusId === drawn.placement.focusId) return false;
  if (!next.focusUnread) return true;
  return drawn.placement.focusId === null && !next.readerMoved && !arrivalShowsFocus(drawn, next);
}

function nextPlacement(drawn: Drawn | null, next: PlacementInput): Placement {
  if (drawn && !needsPlacement(drawn, next)) return drawn.placement;
  const generation = drawn ? drawn.placement.generation + 1 : 0;
  const focused = next.focusId !== null && next.focusId !== drawn?.placement.focusId;
  return {
    key: `${next.conversationKey}:${generation}`,
    generation,
    index: focused ? next.focusIndex : null,
    focusId: next.focusId,
  };
}

export function useListPlacement(input: PlacementInput) {
  const drawn = useRef<Drawn | null>(null);
  const placement = nextPlacement(drawn.current, input);
  const previous = drawn.current?.placement === placement ? drawn.current : null;
  const arrival = previous ? arrivalOf(previous, input) : null;
  useLayoutEffect(() => {
    drawn.current = { ...input, placement, firstArrivalId: previous?.firstArrivalId ?? arrival?.id ?? null };
  });
  return { placement, arrival };
}
