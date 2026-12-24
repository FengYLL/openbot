import {
  CHANNEL_ASSIGNMENT_LIMIT_CAPABILITY,
  CHANNEL_CHATS_CAPABILITY,
  CHANNEL_PARALLEL_LIMIT_CAPABILITY,
  CHANNEL_TASK_CANCEL_CAPABILITY,
  CHANNEL_TASK_RETRY_CAPABILITY,
} from "@openbot/contracts/ipc";
import { CHANNEL_BROWSER_CAPABILITY } from "@openbot/contracts/team-protocol/channel-browser-v1";
import { CHANNEL_COMPACT_START_CAPABILITY } from "@openbot/contracts/team-protocol/channel-compact-start-v1";
import { CHANNEL_FOLDERS_CAPABILITY } from "@openbot/contracts/team-protocol/channel-folders-v1";
import { CHANNEL_ISOLATION_CAPABILITY } from "@openbot/contracts/team-protocol/channel-isolation-v1";
import { CHANNEL_PICTURE_CAPABILITY } from "@openbot/contracts/team-protocol/channel-picture-v1";
import { CHANNEL_THREADS_CAPABILITY } from "@openbot/contracts/team-protocol/channel-threads-v1";
import { CHAT_HISTORY_CAPABILITY } from "@openbot/contracts/team-protocol/chat-history-v1";
import { MESSAGE_DELETE_CAPABILITY } from "@openbot/contracts/team-protocol/message-delete-v1";
import { CHANNELS_SYNC_COLLECTION } from "@openbot/contracts/team-protocol/sync-collections";
import {
  CHANNEL_MESSAGES_SYNC_LOG,
  CHANNEL_PAGE_META_SYNC_COLLECTION,
} from "@openbot/contracts/team-protocol/sync-logs";
import { parseSyncName } from "@openbot/contracts/team-protocol/sync-v1";
import { createContext, onSettled, type ParentProps, untrack, useContext } from "solid-js";
import { noteAgentRequest } from "../../agent-requests";
import { useAuth } from "../account/account-context";
import { useAgents } from "../agents/agents-context";
import { cancelChatLinkRequest } from "../chat-links/chat-link-requests";
import { useDirectMessages } from "../conversation/direct-messages-context";
import { saveRemoteFrameChannels } from "../servers/remote-workspace-frame";
import { serverRoleCanAdminister } from "../servers/server-capabilities";
import { useServers } from "../servers/servers-context";
import { useWindowPage } from "../window/window-page-context";
import { readChannelSelection, writeChannelSelection } from "./channel-selection";
import { type ChannelThreadTabs, createChannelThreadTabs } from "./channel-thread-tabs";
import { type ChannelsController, createChannelsController } from "./channels-controller";
import { type ChannelsPort, channelsPort } from "./channels-port";

const ChannelsContext = createContext<ChannelsController>(undefined, { name: "Channels" });

const ChannelThreadTabsContext = createContext<ChannelThreadTabs>(undefined, { name: "ChannelThreadTabs" });

export function useChannelThreadTabs(): ChannelThreadTabs {
  return useContext(ChannelThreadTabsContext);
}

export function useChannels(): ChannelsController {
  try {
    return useContext(ChannelsContext);
  } catch (cause) {
    throw new Error("Channels is unavailable outside its provider.", { cause });
  }
}

export function ChannelsControllerProvider(props: ParentProps<{ controller: ChannelsController }>) {
  return <ChannelsContext value={props.controller}>{props.children}</ChannelsContext>;
}

export function ChannelsProvider(props: ParentProps) {
  const { activeServer, activeServerId, activeServerSupportsCapability } = useServers();
  const { agentList, setAgentSetupOpen } = useAgents();
  const { clearDirectSelection, setDirectTyping } = useDirectMessages();
  const windowPage = useWindowPage();
  const { centralAuth } = useAuth();
  const selectionServerId = untrack(activeServerId);
  const remoteServer = () => {
    const server = activeServer();
    return server?.kind === "remote" ? server : undefined;
  };
  const accountKey = () => {
    const auth = centralAuth();
    return auth.status === "signed_in" ? auth.user.id : auth.status;
  };
  const port = (): ChannelsPort => {
    const base = channelsPort();
    return {
      ...base,
      agent: {
        ...base.agent,
        channelCommand: (command) => {
          if (command.type === "send") {
            const channelId = controller.parentOf(command.channelId) ?? command.channelId;
            const channel = controller.state.channels.find((entry) => entry.id === channelId);
            for (const member of channel?.members ?? []) noteAgentRequest(selectionServerId, member.agentId);
          }
          return base.agent.channelCommand(command, selectionServerId);
        },
        channelThreadCommand: (command) =>
          base.agent.channelThreadCommand?.(command, selectionServerId) ?? Promise.resolve(),
      },
    };
  };
  const controller = createChannelsController({
    port,
    agents: agentList,
    scopeKey: accountKey,
    readSelection: (account) =>
      account === "loading" || account === "error"
        ? null
        : (readChannelSelection()[account]?.[selectionServerId] ?? null),
    writeSelection: (channelId) => {
      const status = centralAuth().status;
      if (status === "signed_in" || status === "signed_out") {
        writeChannelSelection(accountKey(), selectionServerId, channelId);
      }
    },
    remote: () => remoteServer() !== undefined,
    supported: () => activeServerSupportsCapability(CHANNEL_CHATS_CAPABILITY),
    threadsSupported: () => activeServerSupportsCapability(CHANNEL_THREADS_CAPABILITY),
    deletionSupported: () => {
      const server = remoteServer();
      return !server || serverRoleCanAdminister(server);
    },
    taskCancelSupported: () => activeServerSupportsCapability(CHANNEL_TASK_CANCEL_CAPABILITY),
    taskRetrySupported: () => activeServerSupportsCapability(CHANNEL_TASK_RETRY_CAPABILITY),
    parallelLimitSupported: () => activeServerSupportsCapability(CHANNEL_PARALLEL_LIMIT_CAPABILITY),
    assignmentLimitSupported: () => activeServerSupportsCapability(CHANNEL_ASSIGNMENT_LIMIT_CAPABILITY),
    isolationSupported: () => activeServerSupportsCapability(CHANNEL_ISOLATION_CAPABILITY),
    browserSupported: () => activeServerSupportsCapability(CHANNEL_BROWSER_CAPABILITY),
    messageDeletionSupported: () => activeServerSupportsCapability(MESSAGE_DELETE_CAPABILITY),
    deletesAnyMessage: () => activeServer()?.kind === "local" || serverRoleCanAdminister(activeServer()),
    pictureSupported: () =>
      activeServer()?.kind === "local" || activeServerSupportsCapability(CHANNEL_PICTURE_CAPABILITY),
    contextActionsSupported: () =>
      activeServer() !== undefined && activeServerSupportsCapability(CHAT_HISTORY_CAPABILITY),
    compactStartConfirmed: () =>
      activeServer()?.kind === "local" || activeServerSupportsCapability(CHANNEL_COMPACT_START_CAPABILITY),
    foldersMode: () => {
      const server = activeServer();
      if (server?.kind === "local") return "local";
      return server?.kind === "remote" &&
        activeServerSupportsCapability(CHANNEL_FOLDERS_CAPABILITY) &&
        serverRoleCanAdminister(server)
        ? "remote"
        : null;
    },
    beforeOpen: () => {
      setAgentSetupOpen(false);
      setDirectTyping(false);
      clearDirectSelection();
      windowPage.showAgents();
    },
    onUserOpen: cancelChatLinkRequest,
    canMarkRead: () => document.hasFocus() && !windowPage.conversationCovered(),
    onList: (channels) => {
      const server = remoteServer();
      const auth = centralAuth();
      if (server && auth.status === "signed_in") saveRemoteFrameChannels(auth.user.id, server.id, channels);
    },
  });
  onSettled(() =>
    window.openbot.agent.onSyncChanged((change) => {
      if (change.serverId !== selectionServerId) return;
      if (change.name === CHANNELS_SYNC_COLLECTION.name) {
        void controller.refresh(undefined, false, true, false);
        return;
      }
      const synced = parseSyncName(change.name);
      if (
        synced?.param &&
        (synced.base === CHANNEL_MESSAGES_SYNC_LOG.name || synced.base === CHANNEL_PAGE_META_SYNC_COLLECTION.name)
      )
        void controller.changed(synced.param, false);
    }),
  );
  const threadTabs = createChannelThreadTabs(controller, selectionServerId);
  return (
    <ChannelThreadTabsContext value={threadTabs}>
      <ChannelsControllerProvider controller={controller}>{props.children}</ChannelsControllerProvider>
    </ChannelThreadTabsContext>
  );
}
