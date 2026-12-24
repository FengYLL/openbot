import { AGENT_RUNTIME_TEXT_LIMIT } from "@openbot/contracts/ipc";
import {
  markdownImageNames,
  markdownPreviewSource,
  markdownPreviewText,
} from "@openbot/contracts/markdown-preview-text";
import { cleanAgentMessageText } from "@openbot/team-client/agent-message-text";

const PREVIEW_LIMIT = 180;
const PREVIEW_SOURCE_LIMIT = 16 * PREVIEW_LIMIT;

const MARK = /^[#>+-]|[\\`*_<\]~$@&]/gu;
const LINK_OR_LIST_START = /^\d+(?=[.)])|(?:https?|ftp)(?=:\/\/)|www(?=\.)/giu;

export function previewText(text: string): string {
  if (text.length <= PREVIEW_LIMIT) return text;
  const source = markdownPreviewSource(cleanAgentMessageText(text), PREVIEW_SOURCE_LIMIT);
  const plain = markdownPreviewText(source) || markdownImageNames(source).join(", ");
  return plain ? withLiteralMarks(shortened(plain)) : uncleanedPreviewText(text);
}

export function isPreviewOf(saved: string, text: string): boolean {
  return saved === previewText(text) || saved === uncleanedPreviewText(text);
}

function uncleanedPreviewText(text: string): string {
  return text.slice(0, PREVIEW_LIMIT);
}

function shortened(plain: string): string {
  const last = plain.charCodeAt(PREVIEW_LIMIT - 1);
  const splitsCharacter = last >= 0xd800 && last <= 0xdbff;
  const endsWithSpace = plain[PREVIEW_LIMIT - 1] === " ";
  return plain.slice(0, splitsCharacter || endsWithSpace ? PREVIEW_LIMIT + 1 : PREVIEW_LIMIT);
}

function withLiteralMarks(plain: string): string {
  if (markdownPreviewText(plain) === plain) return plain;
  const characters = Array.from(plain);
  let escaped = escapeMarks(plain);
  while (escaped.length > AGENT_RUNTIME_TEXT_LIMIT) {
    characters.pop();
    escaped = escapeMarks(characters.join("").trimEnd());
  }
  return escaped;
}

function escapeMarks(plain: string): string {
  return plain.replace(MARK, "\\$&").replace(LINK_OR_LIST_START, "$&\\");
}
