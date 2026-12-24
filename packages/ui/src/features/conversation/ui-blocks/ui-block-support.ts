import {
  type UiBlockResponse,
  type UiBlockSpec,
  type UiBlockState,
  validateUiBlockResponse,
} from "@openbot/contracts/ui-blocks";
import type { UiBlockCardProps } from "./UiBlockCard";

export function textColumns(text: string): number {
  return Array.from(text).reduce((columns, character) => columns + (character >= "\u2e80" ? 2 : 1), 0);
}

export interface UiBlockProps<Spec extends UiBlockSpec>
  extends Pick<UiBlockCardProps, "busy" | "error" | "elementRef" | "class" | "onSkip"> {
  spec: Spec;
  disabled?: boolean | undefined;
  state?: UiBlockState | undefined;
  onRespond(response: UiBlockResponse): void;
}

export const PENDING_UI_BLOCK_STATE: UiBlockState = Object.freeze({ status: "pending" });

export function uiBlockState({ state }: Pick<UiBlockProps<UiBlockSpec>, "state">) {
  return state ?? PENDING_UI_BLOCK_STATE;
}

export function sendUiBlockResponse(
  spec: UiBlockSpec,
  candidate: UiBlockResponse,
  accept: UiBlockProps<UiBlockSpec>["onRespond"],
) {
  const answer = validateUiBlockResponse(spec, candidate);
  if (answer) accept(answer);
  return Boolean(answer);
}

export function createBlockInteraction(props: UiBlockProps<UiBlockSpec>) {
  const state = () => uiBlockState(props);
  const frozen = () => state().status !== "pending";
  const locked = () => Boolean(props.busy || props.disabled || frozen());
  function respond(answer: UiBlockResponse, accept = props.onRespond) {
    return !locked() && sendUiBlockResponse(props.spec, answer, accept);
  }
  const card = {
    get status() {
      return state().status;
    },
    get busy() {
      return props.busy;
    },
    get waiting() {
      return !props.disabled;
    },
    get onSkip() {
      return props.disabled ? undefined : props.onSkip;
    },
    get error() {
      return props.error;
    },
    get elementRef() {
      return props.elementRef;
    },
    get title() {
      return props.spec.title;
    },
    get outcome() {
      return state().outcome;
    },
  };
  return { card, state, frozen, locked, respond };
}

const LAST_SHORTCUT = 9;
const UI_BLOCK_EARLY_POINTER_MS = 500;

export function ignoreEarlyPointerAnswers(element: HTMLElement, pending: () => boolean): void {
  const shownAt = performance.now();
  const early = (event: Event): boolean => pending() && event.timeStamp - shownAt < UI_BLOCK_EARLY_POINTER_MS;
  const ignore = (event: Event): void => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  element.addEventListener(
    "pointerdown",
    (event) => {
      if (early(event)) ignore(event);
    },
    { capture: true },
  );
  element.addEventListener(
    "click",
    (event) => {
      if (event.detail > 0 && early(event)) ignore(event);
    },
    { capture: true },
  );
}

export function lastOptionShortcut(count: number) {
  return Math.min(LAST_SHORTCUT, count);
}

export function optionIndexForKey(key: string) {
  if (/^[1-9]$/u.test(key)) return Number(key) - 1;
  if (/^[a-z]$/iu.test(key)) return key.toLowerCase().charCodeAt(0) - "a".charCodeAt(0);
  return -1;
}
