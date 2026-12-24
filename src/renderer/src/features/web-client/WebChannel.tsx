import type { JSX } from "@solidjs/web";
import { createMemo, Show, untrack } from "solid-js";
import type { ThreadWaits } from "../agent-threads/conversation-threads";
import type { ChannelConversationEnvironment } from "../channels/channel-conversation";
import { createChannelSideThreads } from "../channels/channel-side-threads";
import type { ChannelThreadTabs } from "../channels/channel-thread-tabs";
import { channelConversationThreads } from "../channels/channel-threads";
import type { ChannelsController } from "../channels/channels-controller";
import type { ConversationThreads } from "../conversation/conversation-types";

interface WebChannelProps {
  channels: ChannelsController;
  tabs: ChannelThreadTabs | undefined;
  waits: () => ThreadWaits;
  environment: Omit<ChannelConversationEnvironment, "channelId">;
  children: (channelId: string, threads: () => ConversationThreads | undefined) => JSX.Element;
}

export function WebChannel(props: WebChannelProps) {
  return (
    <Show when={props.channels.openChannelId()} keyed>
      {(parentId) => (
        <Show when={props.tabs} keyed fallback={<OpenConversation {...props} threads={() => undefined} />}>
          {(tabs) => <ChannelWithThreads {...props} parentId={parentId} openTabs={tabs} />}
        </Show>
      )}
    </Show>
  );
}

function ChannelWithThreads(props: WebChannelProps & { parentId: string; openTabs: ChannelThreadTabs }) {
  const { channels, openTabs, parentId, environment } = untrack(() => ({
    channels: props.channels,
    openTabs: props.openTabs,
    parentId: props.parentId,
    environment: props.environment,
  }));
  const sideThread = createChannelSideThreads(channels, openTabs, parentId, environment);
  const threads = createMemo(() =>
    channelConversationThreads({
      channels,
      tabs: openTabs,
      waits: () => props.waits(),
      channelId: parentId,
      archived: channels.state.channels.find((channel) => channel.id === parentId)?.archived === true,
      sideThread,
    }),
  );
  return <OpenConversation {...props} threads={threads} />;
}

function OpenConversation(props: WebChannelProps & { threads: () => ConversationThreads | undefined }) {
  return (
    <Show when={props.channels.state.selectedId} keyed>
      {(channelId) => props.children(channelId, () => props.threads())}
    </Show>
  );
}
