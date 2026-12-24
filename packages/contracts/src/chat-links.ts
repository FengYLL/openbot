import { agentTemplateShareOrigin, OPENBOT_AGENT_TEMPLATE_ORIGIN } from "./agent-template-links";
import { parseWebAppUrl, WEB_APP_PATH } from "./web-app-url";

export const OPENBOT_CHAT_LINK_HOST = "chat";
export const WEB_APP_CHAT_SERVER_PARAM = "chat";
export const WEB_APP_CHAT_AGENT_PARAM = "chatAgent";
export const WEB_APP_CHAT_THREAD_PARAM = "chatThread";
const APP_THREAD_PARAM = "thread";

export interface ChatLink {
  serverId: string;
  agentId: string;
  threadId: string | null;
}

const LINK_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/u;

export function chatLinkFromParts(serverId: string, agentId: string, threadId: string | null): ChatLink | null {
  const ids = threadId === null ? [serverId, agentId] : [serverId, agentId, threadId];
  return ids.every((id) => LINK_ID_PATTERN.test(id)) ? { serverId, agentId, threadId } : null;
}

function assertChatLink(link: ChatLink): void {
  if (!chatLinkFromParts(link.serverId, link.agentId, link.threadId))
    throw new Error("The OpenBot chat link is invalid.");
}

export function chatLinkWebOrigin(apiOrigin: string): string {
  return agentTemplateShareOrigin(apiOrigin);
}

export function createWebAppChatUrl(link: ChatLink, origin: string = OPENBOT_AGENT_TEMPLATE_ORIGIN): string {
  assertChatLink(link);
  const params = new URLSearchParams({
    [WEB_APP_CHAT_SERVER_PARAM]: link.serverId,
    [WEB_APP_CHAT_AGENT_PARAM]: link.agentId,
  });
  if (link.threadId !== null) params.set(WEB_APP_CHAT_THREAD_PARAM, link.threadId);
  return `${origin}${WEB_APP_PATH}?${params.toString()}`;
}

export function createOpenBotChatUrl(link: ChatLink): string {
  assertChatLink(link);
  const query = link.threadId === null ? "" : `?${new URLSearchParams({ [APP_THREAD_PARAM]: link.threadId })}`;
  return `openbot://${OPENBOT_CHAT_LINK_HOST}/${link.serverId}/${link.agentId}${query}`;
}

export function chatLinkFromWebAppSearch(search: string): ChatLink | null {
  const params = new URLSearchParams(search);
  const serverId = params.get(WEB_APP_CHAT_SERVER_PARAM);
  const agentId = params.get(WEB_APP_CHAT_AGENT_PARAM);
  if (serverId === null || agentId === null) return null;
  return chatLinkFromParts(serverId, agentId, params.get(WEB_APP_CHAT_THREAD_PARAM));
}

export function withoutChatLinkParams(url: URL): URL {
  const next = new URL(url);
  next.searchParams.delete(WEB_APP_CHAT_SERVER_PARAM);
  next.searchParams.delete(WEB_APP_CHAT_AGENT_PARAM);
  next.searchParams.delete(WEB_APP_CHAT_THREAD_PARAM);
  return next;
}

export function parseWebAppChatUrl(value: string): ChatLink | null {
  const url = parseWebAppUrl(value);
  return url && chatLinkFromWebAppSearch(url.search);
}

export function parseOpenBotChatUrl(value: string): ChatLink | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "openbot:" || url.hostname !== OPENBOT_CHAT_LINK_HOST || url.hash !== "") return null;
  const [serverId, agentId, ...extra] = url.pathname.replace(/^\//u, "").split("/");
  if (serverId === undefined || agentId === undefined || extra.length > 0) return null;
  return chatLinkFromParts(serverId, agentId, url.searchParams.get(APP_THREAD_PARAM));
}

export function parseChatLinkUrl(value: string): ChatLink | null {
  return parseWebAppChatUrl(value) ?? parseOpenBotChatUrl(value);
}
