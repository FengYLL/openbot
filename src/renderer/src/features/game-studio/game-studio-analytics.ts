import type {
  SaveGameAppResult,
  StudioHistoryResult,
  StudioShareInput,
  StudioShareResult,
} from "@openbot/contracts/game-studio";
import type { ServerSummary } from "@openbot/contracts/ipc";
import { type DesktopAnalyticsProperties, desktopAnalytics } from "../../analytics";

type StudioEvent = DesktopAnalyticsProperties<"game_studio_action">;
type StudioProblem = StudioEvent["problem"];

export async function trackedStudioAction<T>(
  action: StudioEvent["action"],
  serverKind: ServerSummary["kind"] | undefined,
  run: () => Promise<T>,
  problemOf: (value: T) => StudioProblem = () => undefined,
): Promise<T> {
  const analytics = desktopAnalytics.scope();
  const step = { action, server_kind: serverKind ?? ("unknown" as const) };
  try {
    const value = await run();
    const problem = problemOf(value);
    analytics.track(
      "game_studio_action",
      problem ? { ...step, result: "failed", problem } : { ...step, result: "succeeded" },
    );
    return value;
  } catch (error) {
    analytics.track("game_studio_action", { ...step, result: "failed", problem: "failed" });
    throw error;
  }
}

export function savedAppProblem(result: SaveGameAppResult): StudioProblem {
  if (result.kind === "saved") return undefined;
  return result.kind === "empty" ? "empty" : result.problem;
}

export function restoreProblem(result: StudioHistoryResult): StudioProblem {
  if (result.kind === "restored") return undefined;
  return result.kind === "busy" || result.kind === "changed" ? result.kind : "failed";
}

function shareProblem(result: StudioShareResult): StudioProblem {
  if (result.kind === "shared" || result.kind === "private") return undefined;
  if (result.kind === "unavailable") return "failed";
  return result.problem === "signIn" ? "sign_in" : result.problem;
}

export function trackedShare(
  input: StudioShareInput,
  serverKind: ServerSummary["kind"] | undefined,
  run: () => Promise<StudioShareResult>,
): Promise<StudioShareResult> {
  if (input.kind === "status") return run();
  return trackedStudioAction(input.kind === "share" ? "share" : "stop_share", serverKind, run, shareProblem);
}
