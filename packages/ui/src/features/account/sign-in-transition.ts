import type { CentralAuthState } from "@openbot/contracts/ipc";
import { createEffect, createMemo, createSignal } from "solid-js";
import { motionDuration, prefersReducedMotion } from "../../utils";

type SignInView = "connecting" | "unavailable" | "company" | "code" | "verified" | "email";

const LEAVE_DURATION_TOKEN = "--openbot-duration-normal";
const DEFAULT_LEAVE_DURATION_MS = 160;

export function createSignInTransition(state: () => CentralAuthState) {
  const view = createMemo(() => signInView(state()));
  const [arrivedView, setArrivedView] = createSignal<SignInView | null>(null);
  const copy = createMemo<{ view: SignInView; state: CentralAuthState }>((shown) => {
    const next = { view: view(), state: state() };
    const arrived = !shown || shown.view === next.view || arrivedView() === next.view || prefersReducedMotion();
    return arrived ? next : shown;
  });
  const leaving = (): "copy" | "all" | undefined => {
    if (copy().view === view()) return undefined;
    return copy().view === "code" && view() === "verified" ? "copy" : "all";
  };

  createEffect(
    () => (leaving() ? view() : null),
    (next) => {
      if (!next) return;
      const timer = window.setTimeout(
        () => setArrivedView(next),
        motionDuration(LEAVE_DURATION_TOKEN, DEFAULT_LEAVE_DURATION_MS),
      );
      return () => window.clearTimeout(timer);
    },
  );

  return {
    copyState: () => copy().state,
    formState: () => (leaving() === "all" ? copy().state : state()),
    leaving,
  };
}

export function signInView(state: CentralAuthState): SignInView {
  if (state.status === "loading") return "connecting";
  if (state.status === "error" && state.issue.code === "auth_api_unavailable") return "unavailable";
  if (state.status === "company_sign_in") return "company";
  if (state.status === "code_sent") return "code";
  return state.status === "signed_in" ? "verified" : "email";
}
