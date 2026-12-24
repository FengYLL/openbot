import { currentText } from "@openbot/ui/text";
import { createMemo, mapArray } from "solid-js";
import { actionToast } from "../../action-toast";
import type { SideThread } from "../conversation/conversation-types";
import { type ChannelConversationEnvironment, createChannelConversation } from "./channel-conversation";
import type { ChannelThreadTabs } from "./channel-thread-tabs";
import { besideChannelThread } from "./channel-threads";
import { type ChannelsController, createBesideChannels } from "./channels-controller";

export function createChannelSideThreads(
  channels: ChannelsController,
  tabs: ChannelThreadTabs,
  channelId: string,
  environment: Omit<ChannelConversationEnvironment, "channelId" | "parentId" | "channels">,
): (threadId: string) => SideThread | undefined {
  const known = createMemo(() =>
    tabs.sideIds(channelId).filter((id) => channels.state.threads.some((thread) => thread.id === id)),
  );
  const views = mapArray(known, (threadId) => {
    const beside = createBesideChannels(channels, threadId);
    return {
      threadId,
      view: createChannelConversation({ ...environment, channelId: threadId, parentId: channelId, channels: beside }),
      onRead: () => {
        if (channels.environment.canMarkRead()) beside.markPageRead();
      },
    };
  });
  return (threadId) => {
    const thread = channels.state.threads.find((entry) => entry.id === threadId);
    const beside = views().find((entry) => entry.threadId === threadId);
    const parent = channels.state.channels.find((channel) => channel.id === channelId);
    if (!thread || !beside || !parent) return undefined;
    return besideChannelThread(thread, parent.name, beside.view, beside.onRead, (error) =>
      actionToast.error(currentText().errorMessage(error, currentText().t("conversation.threads.error.send")), {
        report: { operation: "turn", source: "action", cause_code: "unknown" },
      }),
    );
  };
}
