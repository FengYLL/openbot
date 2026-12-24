import type { ChatLink } from "@openbot/contracts/chat-links";
import { createSignal, untrack } from "solid-js";

type ChatLinkOpener = (link: ChatLink) => void;

interface PendingChatLink {
  link: ChatLink;
  at: number;
}

const REQUEST_LIFETIME_MS = 10 * 60_000;

let opener: ChatLinkOpener | null = null;
const [pendingLink, setPendingLink] = createSignal<PendingChatLink | null>(null);

export function openChatLink(link: ChatLink): boolean {
  if (!opener) return false;
  opener(link);
  return true;
}

export function setChatLinkOpener(next: ChatLinkOpener): () => void {
  opener = next;
  return () => {
    if (opener === next) opener = null;
  };
}

export function requestChatLink(link: ChatLink): void {
  setPendingLink({ link, at: Date.now() });
}

export function requestedChatLink(serverId: string | undefined): ChatLink | null {
  const pending = pendingLink();
  if (!pending || pending.link.serverId !== serverId) return null;
  return Date.now() - pending.at <= REQUEST_LIFETIME_MS ? pending.link : null;
}

export function cancelChatLinkRequest(): void {
  setPendingLink(null);
}

export function takeChatLinkRequest(link: ChatLink): void {
  if (untrack(pendingLink)?.link === link) setPendingLink(null);
}
