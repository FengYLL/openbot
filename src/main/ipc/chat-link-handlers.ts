import { type ChatLink, chatLinkFromParts } from "@openbot/contracts/chat-links";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";

interface ChatLinkIpcDependencies {
  takePending: () => ChatLink | null;
  openInMainWindow: (link: ChatLink) => void;
}

function parseChatLink(value: unknown): ChatLink {
  const link =
    isDynamicRecord(value) &&
    typeof value.serverId === "string" &&
    typeof value.agentId === "string" &&
    (value.threadId === null || typeof value.threadId === "string")
      ? chatLinkFromParts(value.serverId, value.agentId, value.threadId)
      : null;
  if (!link) throw new Error("Invalid chat link.");
  return link;
}

export function chatLinkIpcHandlers({
  takePending,
  openInMainWindow,
}: ChatLinkIpcDependencies): Pick<IpcGroupHandlers, "chatLinks"> {
  return {
    chatLinks: {
      takePending: handler(takePending),
      openInMainWindow: payloadHandler(parseChatLink, openInMainWindow),
    },
  };
}
