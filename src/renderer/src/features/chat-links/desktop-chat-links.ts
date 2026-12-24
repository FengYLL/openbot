import { OPENBOT_AGENT_TEMPLATE_ORIGIN } from "@openbot/contracts/agent-template-links";
import { LOCAL_SERVER_ID } from "@openbot/contracts/ipc";
import type { ChatLinkCopy } from "@openbot/ui/features/chat-links/chat-link-copy";
import { useServers } from "../servers/servers-context";
import { chatLinkCopy } from "./chat-link-copy";

export function useDesktopChatLinks(): () => ChatLinkCopy {
  const { activeServerId, hostStatus } = useServers();
  return () => {
    const serverId = activeServerId();
    const globalId = serverId === LOCAL_SERVER_ID ? hostStatus().serverId : serverId;
    return globalId ? chatLinkCopy(globalId, OPENBOT_AGENT_TEMPLATE_ORIGIN) : chatLinkCopy(LOCAL_SERVER_ID, null);
  };
}
