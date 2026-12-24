import {
  type ChatLink,
  chatLinkFromParts,
  chatLinkFromWebAppSearch,
  withoutChatLinkParams,
} from "@openbot/contracts/chat-links";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";

const STORAGE_KEY = "openbot.web.chat-link";
const LINK_LIFE_MS = 10 * 60_000;

function decodeSavedChatLink(value: unknown): ChatLink | null {
  if (!isDynamicRecord(value) || typeof value.until !== "number" || value.until <= Date.now()) return null;
  const { serverId, agentId, threadId } = value;
  if (!isString(serverId) || !isString(agentId) || (threadId !== null && !isString(threadId))) return null;
  return chatLinkFromParts(serverId, agentId, threadId);
}

function takeSavedChatLink(): ChatLink | null {
  try {
    const saved = window.sessionStorage.getItem(STORAGE_KEY);
    if (!saved) return null;
    window.sessionStorage.removeItem(STORAGE_KEY);
    return decodeSavedChatLink(JSON.parse(saved));
  } catch {
    return null;
  }
}

export function takeChatLink(): ChatLink | null {
  const saved = takeSavedChatLink();
  const url = new URL(window.location.href);
  const link = chatLinkFromWebAppSearch(url.search);
  const cleared = withoutChatLinkParams(url);
  if (cleared.href !== url.href) window.history.replaceState(window.history.state, "", cleared);
  return link ?? saved;
}

export function saveChatLinkForSignIn(link: ChatLink): void {
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ ...link, until: Date.now() + LINK_LIFE_MS }));
  } catch {}
}
