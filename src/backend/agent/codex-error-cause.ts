import type { DynamicRecord } from "@openbot/contracts/runtime-values";
import { type CauseCode, classifyFailure } from "@openbot/telemetry";

const MODEL_AT_CAPACITY = /\bmodel is at capacity\b/iu;

export function modelAtCapacity(error: DynamicRecord | null, details: string | null): boolean {
  return error?.codexErrorInfo === "serverOverloaded" || (details !== null && MODEL_AT_CAPACITY.test(details));
}

const REQUEST_TIMEOUT = /\b(?:request|idle)[ _]time-?out\b/iu;
const SERVER_FAILED = /\b(?:an error occurred while processing your request|response\.failed event received)\b/iu;
const STREAM_ERROR_PREFIX = /^stream disconnected before completion: /iu;
const CONNECTION_LOST =
  /\b(?:connection|websocket|network error|transport error|io error|os error|tls|dns|eof|broken pipe|error decoding response body|stream closed before)\b/iu;

function retryTextCause(text: string): CauseCode {
  if (REQUEST_TIMEOUT.test(text)) return "timeout";
  if (SERVER_FAILED.test(text)) return "provider_unavailable";
  return classifyFailure(text);
}

export function retryCause(error: DynamicRecord | null, text: string): CauseCode {
  const streamError = text.replace(STREAM_ERROR_PREFIX, "");
  const textCause = retryTextCause(streamError);
  if (textCause !== "unknown" && textCause !== "network") return textCause;
  const structured = classifyFailure({ codexErrorInfo: error?.codexErrorInfo });
  if (structured !== "unknown" && structured !== "network") return structured;
  if (streamError !== text) return textCause === "network" || CONNECTION_LOST.test(streamError) ? "network" : "unknown";
  return structured === "unknown" ? textCause : structured;
}
