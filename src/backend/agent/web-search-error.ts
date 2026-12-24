import { sourceText } from "@openbot/i18n/source";
import { type CauseCode, classifyFailure } from "@openbot/telemetry";
import { AgentProcessExitError, ProviderStoppedError } from "../agent-client";
import { CODEX_CLEAN_EXIT } from "../app-server-client";
import { modelAtCapacity, retryCause } from "./codex-error-cause";
import { isSpentBalanceDiagnostic } from "./provider-diagnostics";
import { providerLabel } from "./thread-items";

const TRANSIENT_FAILURES = new Set([
  sourceText("error.agent.profileTimedOut"),
  sourceText("error.agent.profileDisconnected"),
  sourceText("error.agent.profileEndpointsChanged"),
  sourceText("error.provider.codexUnresponsive"),
  CODEX_CLEAN_EXIT,
]);

const HTTP_FORBIDDEN = /\b403\b/u;

const lostProcess = (failure: Error | null) =>
  failure instanceof AgentProcessExitError || failure instanceof ProviderStoppedError;

function searchFailureCause(failure: Error | null, providerSaid: string | null): CauseCode {
  if (modelAtCapacity(null, providerSaid)) return "provider_unavailable";
  const cause = providerSaid === null ? "unknown" : retryCause(null, providerSaid);
  return cause === "unknown" ? classifyFailure(failure) : cause;
}

export function webSearchError(cause: unknown): string {
  const failure = cause instanceof Error ? cause : null;
  const providerSaid = failure?.cause instanceof Error ? failure.cause.message : null;
  const provider = providerLabel("codex");
  if (failure && TRANSIENT_FAILURES.has(failure.message)) return sourceText("error.agent.webSearchFailed");
  switch (searchFailureCause(failure, providerSaid)) {
    case "authentication":
      return sourceText("error.provider.signInExpired", { provider });
    case "permission":
      if (providerSaid === null || !HTTP_FORBIDDEN.test(providerSaid)) break;
      return sourceText("error.agent.webSearchRefused", { provider });
    case "usage_limit":
      if (providerSaid === null || !isSpentBalanceDiagnostic(providerSaid))
        return sourceText("error.provider.usageLimitReached");
      return sourceText("error.agent.webSearchAccount", { provider });
    case "model_not_found":
    case "billing":
      return sourceText("error.agent.webSearchAccount", { provider });
    case "rate_limit":
    case "provider_unavailable":
    case "provider_internal_error":
      return sourceText("error.agent.webSearchProviderBusy", { provider });
    case "network":
      return sourceText("error.agent.webSearchOffline", { provider });
    case "timeout":
    case "stalled":
    case "provider_exited":
      return sourceText("error.agent.webSearchFailed");
  }
  return lostProcess(failure)
    ? sourceText("error.agent.webSearchFailed")
    : sourceText("error.agent.webSearchUnavailable", { provider });
}
