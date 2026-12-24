import type { AgentApproval, AgentTask, ChannelSideThread, ChannelSummary } from "@openbot/contracts/ipc";
import {
  DRAFT_THREAD_ID,
  MAIN_THREAD_ID,
  type ThreadHeaderProps,
  type ThreadItem,
  type ThreadStatus,
} from "@openbot/ui/features/conversation/threads/thread-types";
import type { SidebarAgentThreads } from "@openbot/ui/features/sidebar/sidebar-types";
import { currentText } from "@openbot/ui/text";
import { type ThreadWaits, taskWaitsFor } from "../agent-threads/conversation-threads";
import type { ConversationThreads, SideThread } from "../conversation/conversation-types";
import type { ChannelConversation } from "./channel-conversation";
import type { ChannelThreadTabs } from "./channel-thread-tabs";
import type { ChannelsController } from "./channels-controller";

export interface ChannelThreadsInput {
  channels: ChannelsController;
  tabs: ChannelThreadTabs;
  waits: () => ThreadWaits;
}

function threadStatus(thread: ChannelSideThread, waits: ThreadWaits): ThreadStatus {
  for (const context of thread.threads) {
    const reason = taskWaitsFor(context, waits);
    if (reason) return { kind: "waiting", reason };
  }
  if (thread.activeTasks > 0) return { kind: "working" };
  return thread.openTasks > 0 ? { kind: "queued" } : { kind: "idle" };
}

function shownThreads(input: ChannelThreadsInput, channelId: string): ChannelSideThread[] {
  return input.channels
    .threadsOf(channelId)
    .filter((thread) => !input.tabs.hidden(thread.id))
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

function threadItem(thread: ChannelSideThread, waits: ThreadWaits): ThreadItem {
  return {
    id: thread.id,
    kind: thread.archived ? "archived" : "side",
    title: thread.title,
    updatedAt: thread.updatedAt,
    status: thread.archived ? { kind: "idle" } : threadStatus(thread, waits),
    unread: thread.archived ? 0 : thread.unreadCount,
  };
}

function threadItems(threads: readonly ChannelSideThread[], waits: ThreadWaits): ThreadItem[] {
  return threads.map((thread) => threadItem(thread, waits));
}

export function waitingChannelThread(input: ChannelThreadsInput, channelId: string): string | undefined {
  const waits = input.waits();
  return shownThreads(input, channelId).find(
    (thread) => !thread.archived && threadStatus(thread, waits).kind === "waiting",
  )?.id;
}

export function withThreadActivity<Channel extends ChannelSummary>(
  channels: readonly Channel[],
  threads: readonly ChannelSideThread[],
): Channel[] {
  const byParent = new Map<string, ChannelSideThread[]>();
  for (const thread of threads) {
    if (thread.archived) continue;
    byParent.set(thread.parentChannelId, [...(byParent.get(thread.parentChannelId) ?? []), thread]);
  }
  return channels.map((channel) => {
    const own = byParent.get(channel.id);
    if (!own) return channel;
    return {
      ...channel,
      unreadCount: own.reduce((total, thread) => total + thread.unreadCount, channel.unreadCount),
      activeTasks: own.reduce((total, thread) => total + thread.activeTasks, channel.activeTasks),
      threads: [...(channel.threads ?? []), ...own.flatMap((thread) => thread.threads)],
    };
  });
}

export function withThreadRequests<Channel extends ChannelSummary>(
  channels: readonly Channel[],
  threads: readonly ChannelSideThread[],
): Channel[] {
  return withThreadActivity(channels, threads).map((channel, index) => {
    const own = channels[index];
    return own && own !== channel ? { ...channel, unreadCount: own.unreadCount } : channel;
  });
}

export function sidebarChannelThreads(
  input: ChannelThreadsInput & { activeChannelId: () => string | null },
): SidebarAgentThreads | undefined {
  const { channels, tabs } = input;
  if (!channels.threadsSupported()) return undefined;
  return {
    threads: (channelId) =>
      threadItems(
        shownThreads(input, channelId).filter((thread) => !thread.archived),
        input.waits(),
      ),
    openId: (channelId) => {
      const { selectedId } = channels.state;
      if (input.activeChannelId() !== channelId || selectedId === channelId || channels.isDraft(selectedId))
        return undefined;
      return selectedId ?? undefined;
    },
    withoutChatLinks: true,
    load: () => undefined,
    onOpen: (_channelId, threadId) => void channels.open(threadId),
    onNew: (channelId) => channels.startThread(channelId),
    onArchive: (channelId, threadId) => void tabs.archive(channelId, threadId),
    onDelete: channels.deletionSupported() ? (channelId, threadId) => tabs.remove(channelId, threadId) : undefined,
  };
}

export function channelConversationThreads(
  input: ChannelThreadsInput & {
    channelId: string;
    archived: boolean;
    sideThread: (threadId: string) => SideThread | undefined;
  },
): ConversationThreads | undefined {
  const { channels, tabs, channelId } = input;
  if (!channels.threadsSupported()) return undefined;
  const waits = input.waits();
  const all = shownThreads(input, channelId);
  const items = threadItems(
    all.filter((thread) => !thread.archived),
    waits,
  );
  const known = new Map(all.map((thread) => [thread.id, threadItem(thread, waits)] as const));
  const draft = channels.draftIn(channelId);
  const selectedId = channels.state.selectedId;
  const tabIds = tabs.openIds(channelId);
  const shownIds =
    selectedId && selectedId !== channelId && selectedId !== draft?.id && !tabIds.includes(selectedId)
      ? [...tabIds, selectedId]
      : tabIds;
  const draftItem: ThreadItem[] = draft
    ? [
        {
          id: DRAFT_THREAD_ID,
          kind: "draft",
          title: currentText().t("conversation.threads.new"),
          updatedAt: "",
          status: { kind: "idle" },
        },
      ]
    : [];
  const ownId = (id: string) => (id === DRAFT_THREAD_ID ? (draft?.id ?? id) : id);
  const open = (id: string) => void channels.open(id === MAIN_THREAD_ID ? channelId : ownId(id));
  const remove = channels.deletionSupported() ? (id: string) => tabs.remove(channelId, id) : undefined;
  const activeId =
    selectedId === channelId || selectedId === null
      ? MAIN_THREAD_ID
      : selectedId === draft?.id
        ? DRAFT_THREAD_ID
        : selectedId;
  const header: ThreadHeaderProps = {
    threads: items,
    tabs: [...shownIds.flatMap((id) => known.get(id) ?? []), ...draftItem],
    archived: threadItems(
      all.filter((thread) => thread.archived),
      waits,
    ),
    activeId,
    canStartNew: !input.archived,
    onOpen: open,
    onNew: () => channels.startThread(channelId),
    onClose: (id) => tabs.close(channelId, ownId(id)),
    onCloseOthers: (id) => tabs.closeOthers(channelId, ownId(id)),
    onCloseToTheLeft: (id) => tabs.closeToTheLeft(channelId, ownId(id)),
    onCloseToTheRight: (id) => tabs.closeToTheRight(channelId, ownId(id)),
    onMove: (id, index) => {
      if (id !== DRAFT_THREAD_ID) tabs.move(channelId, id, index);
    },
    onArchive: input.archived ? undefined : (id) => void tabs.archive(channelId, id),
    onRestore: (id) => void (input.archived ? channels.open(id) : tabs.restore(id)),
    onRename: input.archived ? undefined : tabs.rename,
    onDelete: remove,
  };
  return {
    readOnly: input.archived,
    header,
    side: {
      tabs: tabs.sideIds(channelId).flatMap((id) => known.get(id) ?? []),
      thread: input.sideThread,
      onToSide: (id) => tabs.toSide(channelId, id),
      onToChat: (id) => tabs.toChat(channelId, id),
      onClose: (id) => tabs.closeSide(channelId, id),
      onMove: (id, index) => tabs.moveSide(channelId, id, index),
    },
    open: undefined,
    tasks: [],
    limit: 1,
    running: items.filter((item) => item.status.kind === "working").length,
    conversation: undefined,
    olderMessages: undefined,
    newerMessages: undefined,
    approval: undefined,
    acceptsFiles: true,
    acceptsReplies: true,
    onSend: () => Promise.resolve(false),
    onStop: () => undefined,
    onRead: undefined,
    onRespondApproval: () => Promise.resolve(false),
    contextState: undefined,
    branchSource: () => undefined,
    routineThread: () => undefined,
    onOpenRoutineThread: () => Promise.resolve(false),
    onOpenRoutineRun: () => Promise.resolve(false),
    focusMessage: null,
    onOpenMessage: () => Promise.resolve(false),
  };
}

export function besideChannelThread(
  thread: ChannelSideThread,
  channelName: string,
  view: ChannelConversation,
  onRead: () => void,
  onSendFailed: (error: string) => void,
): SideThread | undefined {
  const agent = view.source.workers()[0]?.agent ?? view.source.voiceAgent() ?? view.mentionAgents()[0];
  if (!agent) return undefined;
  const activeTurnId = view.activeTurnId();
  const task: AgentTask = {
    id: thread.id,
    agentId: agent.id,
    threadId: thread.id,
    origin: "user",
    title: thread.title,
    state: activeTurnId ? "running" : "idle",
    outcome: null,
    hold: null,
    activeTurnId,
    progress: null,
    error: null,
    queuedMessages: [],
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
    closedAt: null,
  };
  const approval: AgentApproval | undefined = view.approval();
  return {
    task,
    agent,
    channel: { name: channelName, rows: view.messages(), ownMessage: view.source.ownMessage },
    conversation: view.loaded()
      ? { agentId: agent.id, threadId: thread.id, activeTurnId, revision: 0, messages: [] }
      : undefined,
    olderMessages: view.hasOlder() ? { loading: false, onLoad: view.onLoadOlder } : undefined,
    newerMessages: undefined,
    focusMessage: undefined,
    approval,
    onSend: async (text, attachmentDraftIds, replyToMessageId) => {
      const result = await view.onSendMessage(text, attachmentDraftIds, replyToMessageId ?? null);
      if (!("error" in result)) return true;
      onSendFailed(result.error);
      return false;
    },
    onStop: view.onStop,
    onRead,
    onRespondApproval: (decision) => view.onRespondToApproval(decision),
    contextState: undefined,
  };
}
