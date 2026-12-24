import { stripVTControlCharacters } from "node:util";
import { sourceText } from "@openbot/i18n/source";
import { redactText } from "@openbot/logging";
import { signInReason } from "./provider-client-effects";

const LOGIN_NOT_SAVED = /couldn.t save your login/iu;
const FAILURE_LINE = /^(?:couldn.t log in|login failed):\s*(\S.*)$/imu;
const STACK_TRACE = /^\s+at\s\S/mu;
const WARNING_LINE = /^\s*(?:\((?:node|bun):\d+\)|\(use\s|warn(?:ing)?\b).*$/gimu;
const LINK = /\b(?:https?|wss?|file):\/\/\S+|\bwww\.\S+/giu;
const LINK_IN_PARENTHESES = /\s*\([^()\n]*(?:https?:\/\/|www\.)[^()\n]*\)/giu;
const SIGN_IN_VALUE =
  /\b(state|code_challenge|code_verifier|access_token|refresh_token|id_token)(?:\\*["'])?\s*(?:=|:|%3D|%3A)\s*(?:\\*["'])?[^\s&"',;)\\]+/giu;
const CODE_VALUE = /\b(code)(?:\s*=|%3D|\\*["']\s*:)\s*(?:\\*["'])?[^\s&"',;)\\]+/giu;
const LONG_RUN = /[\w-]{32,}(?:#[\w-]+)?/gu;

export function claudeSignInFailure(output: string, exitErrors: string | null): string | null {
  if (LOGIN_NOT_SAVED.test(output)) return sourceText("error.provider.claudeLoginNotSaved");
  const reason = exitErrors === null ? null : claudeFailureReason(exitErrors);
  return reason ? sourceText("error.provider.acpSignInFailedReason", { reason }) : null;
}

function claudeFailureReason(errors: string): string | null {
  const text = redactText(stripVTControlCharacters(errors).replace(/\r\n?/gu, "\n"));
  const line = FAILURE_LINE.exec(text)?.[1] ?? (STACK_TRACE.test(text) ? "" : text.replace(WARNING_LINE, ""));
  const cleaned = line
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(LINK_IN_PARENTHESES, "")
    .replace(LINK, "…")
    .replace(SIGN_IN_VALUE, "$1=[redacted]")
    .replace(CODE_VALUE, "$1=[redacted]")
    .replace(LONG_RUN, (run) => (isPlainName(run) ? run : "[redacted]"));
  return /\p{L}/u.test(cleaned.replaceAll("[redacted]", "")) ? signInReason(cleaned) : null;
}

function isPlainName(run: string): boolean {
  return /^(?:[a-z]+(?:[_-][a-z]+)+|[A-Z]+(?:[_-][A-Z]+)+)$/u.test(run);
}
