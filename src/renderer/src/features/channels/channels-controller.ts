import {
  type AvatarImageInput,
  type Channel,
  type ChannelCommand,
  type ChannelPage,
  type ChannelRetryRule,
  type ChannelSideThread,
  type ChannelSummary,
  type ChannelThreadCommand,
  channelAssignmentLimit,
  channelParallelLimit,
  channelThreadTitle,
  closedChannelTaskSequences,
  earlierChannelMessages,
  mergeChannelTasks,
} from "@openbot/contracts/ipc";
import type { AppTextKey } from "@openbot/i18n";
import { plainTaskTitle } from "@openbot/team-client/agent-tasks";
import type { AgentProfile } from "@openbot/ui/data";
import { currentText } from "@openbot/ui/text";
import { createEffect, createStore, flush, onCleanup, onSettled, reconcile, snapshot, untrack } from "solid-js";
import { actionToast } from "../../action-toast";
import { type DesktopAnalyticsProperties, desktopAnalytics } from "../../analytics";

function takeOlderWindow(target: ChannelPage, source: ChannelPage): void {
  target.olderCursor = source.olderCursor;
  if (source.olderCount === undefined) delete target.olderCount;
  else target.olderCount = source.olderCount;
  if (source.oldestAt === undefined) delete target.oldestAt;
  else target.oldestAt = source.oldestAt;
}

import { channelDraftId, forgetChannelDraftId } from "./channel-draft-ids";
import type { ChannelFoldersMode } from "./channel-folders-port";
import type { ChannelsPort } from "./channels-port";

interface ChannelsState {
  channels: ChannelSummary[];
  threads: ChannelSideThread[];
  drafts: ChannelThreadDraft[];
  listed: boolean;
  selectedId: string | null;
  page: ChannelPage | null;
  loading: boolean;
  pending: boolean;
  error: string | null;
  errorReference: string | null;
  editing: "create" | "settings" | null;
  archived: boolean;
  collapsed: boolean;
}

export interface ChannelsEnvironment {
  port: () => ChannelsPort;
  agents: () => AgentProfile[];
  scopeKey: () => string;
  readSelection: (scope: string) => string | null;
  writeSelection: (channelId: string | null) => void;
  remote: () => boolean;
  supported: () => boolean;
  threadsSupported: () => boolean;
  deletionSupported: () => boolean;
  messageDeletionSupported: () => boolean;
  deletesAnyMessage: () => boolean;
  taskCancelSupported: () => boolean;
  taskRetrySupported: () => boolean;
  parallelLimitSupported: () => boolean;
  assignmentLimitSupported: () => boolean;
  isolationSupported: () => boolean;
  browserSupported: () => boolean;
  pictureSupported: () => boolean;
  contextActionsSupported: () => boolean;
  compactStartConfirmed: () => boolean;
  foldersMode: () => ChannelFoldersMode | null;
  beforeOpen: () => void;
  onUserOpen?: () => void;
  canMarkRead: () => boolean;
  onList?: ((channels: ChannelSummary[], scope: string, threads: ChannelSideThread[]) => void) | undefined;
}

interface ChannelThreadDraft {
  id: string;
  parentChannelId: string;
}

export type ChannelsController = ReturnType<typeof createChannelsController>;

export function createBesideChannels(main: ChannelsController, threadId: string): ChannelsController {
  const controller = createChannelsController({
    ...main.environment,
    readSelection: () => threadId,
    writeSelection: () => undefined,
    beforeOpen: () => undefined,
    remote: () => false,
    canMarkRead: () => false,
    onList: undefined,
  });
  onCleanup(
    main.onChange((channelId) => {
      void (channelId === null ? controller.resync() : controller.changed(channelId));
    }),
  );
  return controller;
}

function failure(error: unknown, fallback: AppTextKey): Pick<ChannelsState, "error" | "errorReference"> {
  const details = currentText().errorDetails(error, currentText().t(fallback));
  return { error: details.message, errorReference: details.reference };
}

type ChannelAction = DesktopAnalyticsProperties<"channel_action">["action"];

function channelAction(input: ChannelCommand, creating: boolean, page: ChannelPage | null): ChannelAction | null {
  if (input.type === "archive") return "archived";
  if (input.type !== "save") return null;
  if (creating) return "created";
  if (page?.channel.id !== input.channelId) return null;
  const members = new Set(page.channel.members.map((member) => member.agentId));
  return input.draft.members.some((member) => !members.has(member.agentId)) ? "member_added" : null;
}

function summaryWith(summary: ChannelSummary, channel: Channel): ChannelSummary {
  const { unreadCount, activeTasks, openTasks, lastMessage, threads } = summary;
  return {
    ...channel,
    unreadCount,
    activeTasks,
    lastMessage,
    ...(openTasks === undefined ? {} : { openTasks }),
    ...(threads === undefined ? {} : { threads }),
  };
}

type CommandRead = "none" | "page" | "all";

function commandRead(input: ChannelCommand, creating: boolean, listed: boolean, selected: boolean): CommandRead {
  if (creating || !listed) return "all";
  if (input.type === "save" || input.type === "archive" || input.type === "restore" || input.type === "read")
    return "none";
  return selected ? "page" : "none";
}

const KEPT_PAGES = 6;
const CHANGE_READ_GAP_MS = 250;
const SENT_MESSAGE_WAIT_MS = 5000;

function initialChannelView(selectedId: string | null) {
  return { selectedId, page: null, editing: null, loading: selectedId !== null };
}

export function createChannelsController(env: ChannelsEnvironment) {
  const [state, setState] = createStore<ChannelsState>({
    channels: [],
    threads: [],
    drafts: [],
    listed: false,
    ...initialChannelView(null),
    pending: false,
    error: null,
    errorReference: null,
    archived: false,
    collapsed: false,
  });
  let disposed = false;
  let pendingCommands = 0;
  let refreshId = 0;
  let failedCommand: ChannelCommand | null = null;
  const readThrough = new Map<string, number>();
  let visitRead: string | null = null;
  const keptPages = new Map<string, ChannelPage>();
  let replaceLoadedPage = false;
  let pendingPages = new Set<string>();
  const changeListeners = new Set<(channelId: string | null) => void>();
  function controllerChanges(listener: (channelId: string | null) => void): () => void {
    changeListeners.add(listener);
    return () => {
      changeListeners.delete(listener);
    };
  }
  function announce(channelId: string | null): void {
    for (const listener of changeListeners) listener(channelId);
  }
  function keepPage(page: ChannelPage | null): void {
    if (!page) return;
    keptPages.delete(page.channel.id);
    keptPages.set(page.channel.id, snapshot(page));
    for (const id of keptPages.keys()) {
      if (keptPages.size <= KEPT_PAGES) break;
      keptPages.delete(id);
    }
  }

  const supported = env.supported;
  const threadsSupported = () =>
    supported() &&
    env.threadsSupported() &&
    env.port().agent.listChannelThreads !== undefined &&
    env.port().agent.channelThreadCommand !== undefined;
  const draftOf = (channelId: string | null) => state.drafts.find((draft) => draft.id === channelId);
  const draftIn = (parentChannelId: string) => state.drafts.find((draft) => draft.parentChannelId === parentChannelId);
  function parentOf(channelId: string | null): string | null {
    if (channelId === null) return null;
    const draft = draftOf(channelId);
    if (draft) return draft.parentChannelId;
    return state.threads.find((thread) => thread.id === channelId)?.parentChannelId ?? null;
  }
  async function readThreads(): Promise<{ threads: ChannelSideThread[] | null; error?: unknown }> {
    try {
      return { threads: (await env.port().agent.listChannelThreads?.()) ?? null };
    } catch (error) {
      return { threads: null, error };
    }
  }
  let reading: Promise<void> | null = null;
  let readAgain = false;
  let readAgainPage = false;
  let readAgainList = false;
  let readAgainThreads = false;
  let readToken = 0;
  let laterRead: Promise<void> | null = null;
  let settleLaterRead: (() => void) | null = null;
  let readStartedAt = 0;
  let endWaitingGap: (() => void) | null = null;
  function refresh(
    selectedOverride?: string | null,
    withPage = true,
    withList = true,
    withThreads = withList,
  ): Promise<void> {
    if (reading && selectedOverride === undefined) {
      readAgain = true;
      readAgainPage ||= withPage;
      readAgainList ||= withList;
      readAgainThreads ||= withThreads;
      return reading;
    }
    const token = ++readToken;
    readStartedAt = Date.now();
    const run = read(selectedOverride, withPage, withList, withThreads).finally(() => {
      if (token !== readToken) return;
      reading = null;
      const settle = settleLaterRead;
      laterRead = null;
      settleLaterRead = null;
      if (readAgain && !disposed) {
        const page = readAgainPage;
        const list = readAgainList;
        const threads = readAgainThreads;
        readAgain = false;
        readAgainPage = false;
        readAgainList = false;
        readAgainThreads = false;
        const gap = settle ? 0 : CHANGE_READ_GAP_MS - (Date.now() - readStartedAt);
        if (gap <= 0) void refresh(undefined, page, list, threads).finally(() => settle?.());
        else readAfterGap(gap, page, list, threads);
      } else settle?.();
    });
    reading = run;
    return run;
  }
  function readAfterGap(gap: number, page: boolean, list: boolean, threads: boolean): void {
    const held = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, gap);
      endWaitingGap = () => {
        clearTimeout(timer);
        resolve();
      };
    }).then(() => {
      endWaitingGap = null;
      if (reading !== held) return;
      reading = null;
      if (disposed) return;
      const withPage = page || readAgainPage;
      const withList = list || readAgainList;
      const withThreads = threads || readAgainThreads;
      readAgain = false;
      readAgainPage = false;
      readAgainList = false;
      readAgainThreads = false;
      return refresh(undefined, withPage, withList, withThreads);
    });
    reading = held;
  }
  function refreshAfter(withList = true): Promise<void> {
    if (!reading) return refresh(undefined, true, withList);
    readAgain = true;
    readAgainPage = true;
    readAgainList ||= withList;
    readAgainThreads ||= withList;
    laterRead ??= new Promise<void>((resolve) => {
      settleLaterRead = resolve;
    });
    endWaitingGap?.();
    return laterRead;
  }
  function clearUnread(channelId: string): void {
    setState((state) => {
      const listed =
        state.channels.find((channel) => channel.id === channelId) ??
        state.threads.find((thread) => thread.id === channelId);
      if (listed && listed.unreadCount > 0) listed.unreadCount = 0;
    });
  }
  function applyChannel(channel: Channel): boolean {
    let listed = false;
    setState((state) => {
      const current = state.channels.find((item) => item.id === channel.id);
      listed = current !== undefined;
      if (current && channel.revision >= current.revision)
        reconcile(
          snapshot(state.channels).map((item) => (item.id === channel.id ? summaryWith(item, channel) : item)),
          "id",
        )(state.channels);
      const thread = state.threads.find((item) => item.id === channel.id);
      if (thread) {
        listed = true;
        thread.title = channel.name;
        thread.archived = channel.archived;
      }
      const page = state.page;
      if (page?.channel.id === channel.id && channel.revision >= page.channel.revision) page.channel = channel;
    });
    return listed;
  }
  async function markRead(channelId: string, throughSequence: number, id: number, account: string): Promise<void> {
    try {
      await env.port().agent.channelCommand({
        type: "read",
        channelId,
        throughSequence,
        operationId: crypto.randomUUID(),
      });
      if (!disposed && account === env.scopeKey()) clearUnread(channelId);
    } catch (error) {
      if (readThrough.get(channelId) === throughSequence) readThrough.delete(channelId);
      if (!disposed && account === env.scopeKey() && id === refreshId)
        setState((state) => {
          Object.assign(state, {
            ...failure(error, "channel.error.load"),
            loading: false,
          });
        });
    }
  }
  function markPageRead(page = state.page, id = refreshId): void {
    if (!page) return;
    const channelId = page.channel.id;
    if (page.throughSequence <= (readThrough.get(channelId) ?? 0)) return;
    readThrough.set(channelId, page.throughSequence);
    void markRead(channelId, page.throughSequence, id, env.scopeKey());
  }
  function takeThreads(view: ChannelsState, threads: ChannelSideThread[]): void {
    reconcile(threads, "id")(view.threads);
    const listed = new Set(threads.map((thread) => thread.id));
    for (const draft of view.drafts) if (listed.has(draft.id)) forgetChannelDraftId(draft.parentChannelId);
    if (view.drafts.some((draft) => listed.has(draft.id)))
      view.drafts = view.drafts.filter((draft) => !listed.has(draft.id));
  }
  function startPageLoad(view: ChannelsState, loading: boolean): void {
    view.loading = loading;
    if (failedCommand) return;
    view.error = null;
    view.errorReference = null;
  }

  async function read(selectedOverride?: string | null, withPage = true, withList = true, withThreads = withList) {
    if (!supported()) return;
    const id = ++refreshId;
    const account = env.scopeKey();
    const selected = selectedOverride === undefined ? state.selectedId : selectedOverride;
    if (withPage && selected && selected !== state.page?.channel.id) {
      setState((view) => startPageLoad(view, true));
    }
    try {
      const drafted = draftOf(selected) !== undefined;
      const parentId = parentOf(selected);
      const knownId = parentId ?? selected;
      const known = selected !== null && state.listed && state.channels.some((channel) => channel.id === knownId);
      const listing = withList || !known ? env.port().agent.listChannels() : null;
      const threadListing = threadsSupported() && (withThreads || !known) ? readThreads() : null;
      const pageRead =
        selected !== null && withPage && !drafted ? env.port().agent.readChannel({ channelId: selected }) : null;
      if (listing || threadListing) void pageRead?.catch(() => undefined);
      const channels = listing ? await listing : null;
      const { threads, error: threadsError } = threadListing ? await threadListing : { threads: null };
      const inList = (id: string | null | undefined) =>
        (channels ?? state.channels).some((channel) => channel.id === id);
      if (threadsError !== undefined && selected !== null && parentId === null && !inList(selected)) throw threadsError;
      const selectedThread = (threads ?? state.threads).find((thread) => thread.id === selected);
      const selectedExists =
        selected !== null && (inList(selected) || inList(drafted ? parentId : selectedThread?.parentChannelId));
      const page = selectedExists && pageRead ? await pageRead : null;
      if (disposed || account !== env.scopeKey() || id !== refreshId) return;
      if (channels || threads)
        env.onList?.(channels ?? snapshot(state.channels), account, threads ?? snapshot(state.threads));
      if (selected !== state.selectedId) {
        if (channels || threads)
          setState((state) => {
            if (threads) takeThreads(state, threads);
            if (!channels) return;
            reconcile(channels, "id")(state.channels);
            state.listed = true;
          });
        return;
      }
      let closed: number[] = [];
      const readNow = selected !== null && selected === visitRead && env.canMarkRead();
      const listed =
        channels && readNow
          ? channels.map((channel) =>
              channel.id === selected && channel.unreadCount > 0 ? { ...channel, unreadCount: 0 } : channel,
            )
          : channels;
      setState((state) => {
        if (listed) {
          reconcile(listed, "id")(state.channels);
          state.listed = true;
        } else if (readNow) {
          const current = state.channels.find((channel) => channel.id === selected);
          if (current && current.unreadCount > 0) current.unreadCount = 0;
        }
        if (threads) takeThreads(state, threads);
        if (readNow) {
          const thread = state.threads.find((item) => item.id === selected);
          if (thread && thread.unreadCount > 0) thread.unreadCount = 0;
        }
        if (selected && !selectedExists) {
          state.selectedId = null;
          state.editing = null;
          readThrough.delete(selected);
          keptPages.delete(selected);
          if (failedCommand?.channelId === selected) failedCommand = null;
        }
        if (page && state.page?.channel.id === page.channel.id) {
          const kept =
            replaceLoadedPage && state.page.channel.revision !== page.channel.revision
              ? []
              : earlierChannelMessages(state.page, page);
          const held = snapshot(state.page.tasks);
          const tasks = mergeChannelTasks(page.tasks, held, kept);
          closed = closedChannelTaskSequences(page.tasks, held, kept);
          reconcile(kept.length ? [...kept, ...page.messages] : page.messages, "id")(state.page.messages);
          reconcile(tasks, "id")(state.page.tasks);
          Object.assign(state.page, { channel: page.channel, throughSequence: page.throughSequence });
          if (page.waits === undefined) delete state.page.waits;
          else state.page.waits = page.waits;
          if (page.startingTaskIds === undefined) delete state.page.startingTaskIds;
          else state.page.startingTaskIds = page.startingTaskIds;
          if (!kept.length) takeOlderWindow(state.page, page);
        } else if (!selectedExists || (withPage && !drafted)) state.page = page;
        if (withPage || !selectedExists) state.loading = false;
        if (!failedCommand && withPage) state.error = null;
      });
      if (page) replaceLoadedPage = false;
      if (selected && closed.length) void loadClosedTasks(selected, closed, account);
      if (selected && !selectedExists) {
        env.writeSelection(null);
        if (parentId && inList(parentId)) void open(parentId);
      }
      if (selected && page && env.canMarkRead()) visitRead = selected;
      if (selected && page && env.canMarkRead()) markPageRead(page, id);
    } catch (error) {
      if (!disposed && account === env.scopeKey() && id === refreshId)
        setState((state) => {
          Object.assign(state, {
            ...failure(error, "channel.error.load"),
            loading: false,
          });
        });
    }
  }
  async function open(channelId: string) {
    if (!supported()) return;
    env.onUserOpen?.();
    env.beforeOpen();
    const draft = draftOf(channelId);
    env.writeSelection(draft ? draft.parentChannelId : channelId);
    keepPage(state.page);
    visitRead = null;
    const kept = keptPages.get(channelId) ?? (draft ? draftPage(draft) : null);
    keptPages.delete(channelId);
    replaceLoadedPage = kept !== null;
    flush(() =>
      setState((state) => {
        Object.assign(state, { selectedId: channelId, page: kept, editing: null });
        startPageLoad(state, !kept);
      }),
    );
    await refresh(channelId);
  }
  async function createDraftThread(draft: ChannelThreadDraft, text: string): Promise<void> {
    const title = channelThreadTitle(plainTaskTitle(text)) || currentText().t("conversation.threads.new");
    const { id: threadId, parentChannelId } = draft;
    await env.port().agent.channelThreadCommand?.({
      type: "create",
      operationId: crypto.randomUUID(),
      threadId,
      channelId: parentChannelId,
      title,
    });
    forgetChannelDraftId(parentChannelId);
    const now = new Date().toISOString();
    flush(() =>
      setState((state) => {
        state.drafts = state.drafts.filter((draft) => draft.id !== threadId);
        if (state.threads.some((thread) => thread.id === threadId)) return;
        state.threads.push({
          id: threadId,
          parentChannelId,
          title,
          archived: false,
          createdAt: now,
          updatedAt: now,
          unreadCount: 0,
          activeTasks: 0,
          openTasks: 0,
          lastMessage: null,
          threads: [],
        });
      }),
    );
    if (state.selectedId === threadId) env.writeSelection(threadId);
  }
  function draftPage(draft: ChannelThreadDraft): ChannelPage | null {
    const parent = state.channels.find((channel) => channel.id === draft.parentChannelId);
    if (!parent) return null;
    const channel: Channel = {
      ...snapshot(parent),
      id: draft.id,
      name: currentText().t("conversation.threads.new"),
      parentChannelId: draft.parentChannelId,
    };
    return { channel, messages: [], tasks: [], olderCursor: null, throughSequence: 0 };
  }
  function startThread(parentChannelId: string): void {
    const parent = state.channels.find((channel) => channel.id === parentChannelId);
    if (!threadsSupported() || !parent || parent.archived) return;
    const started = draftIn(parentChannelId);
    if (started) {
      if (state.selectedId !== started.id) void open(started.id);
      return;
    }
    if (state.threads.some((thread) => thread.id === channelDraftId(parentChannelId)))
      forgetChannelDraftId(parentChannelId);
    const draft = { id: channelDraftId(parentChannelId), parentChannelId };
    const page = draftPage(draft);
    env.beforeOpen();
    env.writeSelection(parentChannelId);
    keepPage(state.page);
    visitRead = null;
    flush(() =>
      setState((state) => {
        state.drafts.push(draft);
        Object.assign(state, { selectedId: draft.id, page, editing: null });
        startPageLoad(state, false);
      }),
    );
  }
  function dropDraft(parentChannelId: string): void {
    const draft = draftIn(parentChannelId);
    if (!draft) return;
    keptPages.delete(draft.id);
    const shown = state.selectedId === draft.id;
    if (shown) void open(draft.parentChannelId);
    keptPages.delete(draft.id);
    setState((state) => {
      state.drafts = state.drafts.filter((entry) => entry.id !== draft.id);
    });
  }
  function commandThread(input: ChannelThreadCommand): Promise<boolean> {
    return perform(async () => {
      await env.port().agent.channelThreadCommand?.(input);
    });
  }
  async function perform(action: () => Promise<void>): Promise<boolean> {
    const account = env.scopeKey();
    try {
      await action();
      if (!disposed && account === env.scopeKey()) await refreshAfter();
      return !disposed && account === env.scopeKey();
    } catch (error) {
      if (!disposed && account === env.scopeKey())
        setState((state) => {
          Object.assign(state, failure(error, "channel.error.action"));
        });
      return false;
    }
  }
  async function command(input: ChannelCommand, onAccepted?: (accepted: ChannelCommand) => void): Promise<boolean> {
    const account = env.scopeKey();
    const creating = input.type === "save" && state.editing === "create";
    const selectedBefore = state.selectedId;
    const action = channelAction(input, creating, state.page);
    let accepted = false;
    if (
      state.pending &&
      input.type !== "stop" &&
      input.type !== "archive" &&
      input.type !== "restore" &&
      input.type !== "save"
    )
      return false;
    pendingCommands += 1;
    const attempt =
      failedCommand &&
      JSON.stringify({ ...failedCommand, operationId: null }) === JSON.stringify({ ...input, operationId: null })
        ? failedCommand
        : input;
    flush(() =>
      setState((state) => {
        Object.assign(state, { pending: true, error: null });
      }),
    );
    try {
      const channel = await env.port().agent.channelCommand(attempt);
      accepted = true;
      if (action) desktopAnalytics.track("channel_action", { action, result: "succeeded" });
      if (disposed || account !== env.scopeKey()) {
        onAccepted?.(attempt);
        return false;
      }
      failedCommand = null;
      if (creating && state.selectedId === selectedBefore) {
        env.beforeOpen();
        env.writeSelection(input.channelId);
        flush(() =>
          setState((state) => {
            state.selectedId = input.channelId;
            if (state.editing === "create") state.editing = null;
          }),
        );
      }
      const listed = applyChannel(channel);
      if (attempt.type === "read") clearUnread(attempt.channelId);
      const after = commandRead(attempt, creating, listed, attempt.channelId === state.selectedId);
      if (after !== "none") await refreshAfter(after === "all");
      onAccepted?.(attempt);
      return true;
    } catch (error) {
      if (action && !accepted) desktopAnalytics.track("channel_action", { action, result: "failed" });
      if (!disposed && account === env.scopeKey()) {
        failedCommand = attempt;
        setState((state) => {
          Object.assign(state, failure(error, "channel.error.update"));
        });
      }
      return false;
    } finally {
      if (!disposed && account === env.scopeKey())
        setState((state) => {
          pendingCommands -= 1;
          state.pending = pendingCommands > 0;
        });
    }
  }
  async function send(input: Extract<ChannelCommand, { type: "send" }>): Promise<ChannelPage> {
    const account = env.scopeKey();
    const port = env.port();
    const before = state.page?.channel.id === input.channelId ? state.page.throughSequence : null;
    const draft = draftOf(input.channelId);
    if (draft) await createDraftThread(draft, input.text);
    if (account !== env.scopeKey()) throw new Error(currentText().t("channel.error.action"));
    const channel = await port.agent.channelCommand(input);
    if (disposed || account !== env.scopeKey()) return port.agent.readChannel({ channelId: input.channelId });
    const listed = applyChannel(channel);
    if (!listed) await refreshAfter();
    else if (state.selectedId === input.channelId) await refreshAfter(false);
    const page = state.page;
    return page?.channel.id === input.channelId && (before === null || page.throughSequence > before)
      ? page
      : port.agent.readChannel({ channelId: input.channelId });
  }
  function laterSentMessage(channelId: string, find: (page: ChannelPage) => string | null): Promise<string | null> {
    const account = env.scopeKey();
    const port = env.port();
    return new Promise((resolve) => {
      let done = false;
      let checking = false;
      let checkAgain = false;
      const finish = (messageId: string | null) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        changeListeners.delete(onChanged);
        resolve(messageId);
      };
      const check = () => {
        if (done) return;
        if (disposed || account !== env.scopeKey()) {
          finish(null);
          return;
        }
        if (checking) {
          checkAgain = true;
          return;
        }
        checking = true;
        checkAgain = false;
        void port.agent
          .readChannel({ channelId })
          .then(find, () => null)
          .then((messageId) => {
            checking = false;
            if (messageId) finish(messageId);
            else if (checkAgain) check();
          });
      };
      const onChanged = (changed: string | null) => {
        if (changed === null || changed === channelId) check();
      };
      const timer = setTimeout(() => finish(null), SENT_MESSAGE_WAIT_MS);
      changeListeners.add(onChanged);
      check();
    });
  }
  async function loadClosedTasks(channelId: string, sequences: readonly number[], account: string) {
    let covered = Number.POSITIVE_INFINITY;
    for (const sequence of sequences) {
      if (sequence >= covered) continue;
      const fetched = await env
        .port()
        .agent.readChannel({ channelId, beforeSequence: sequence + 1 })
        .catch(() => null);
      if (!fetched || disposed || account !== env.scopeKey() || state.page?.channel.id !== channelId) return;
      covered = fetched.messages[0]?.sequence ?? sequence;
      setState((state) => {
        const page = state.page;
        if (!page || page.channel.id !== channelId) return;
        reconcile(mergeChannelTasks(snapshot(page.tasks), fetched.tasks, snapshot(page.messages)), "id")(page.tasks);
      });
    }
  }
  async function loadOlder() {
    const channelId = state.selectedId;
    const beforeSequence = state.page?.olderCursor;
    const account = env.scopeKey();
    if (!channelId || !beforeSequence) return;
    try {
      const older = await env.port().agent.readChannel({ channelId, beforeSequence });
      if (!disposed && account === env.scopeKey() && state.selectedId === channelId)
        setState((state) => {
          const page = state.page;
          if (!page || page.olderCursor !== beforeSequence) return;
          const ids = new Set(page.messages.map((item) => item.id));
          const added = older.messages.filter((item) => !ids.has(item.id));
          const tasks = mergeChannelTasks(snapshot(page.tasks), older.tasks, added);
          reconcile([...added, ...page.messages], "id")(page.messages);
          reconcile(tasks, "id")(page.tasks);
          takeOlderWindow(page, older);
        });
    } catch (error) {
      if (!disposed && account === env.scopeKey() && state.selectedId === channelId)
        setState((state) => {
          Object.assign(state, failure(error, "channel.error.loadOlder"));
        });
    }
  }
  createEffect(
    () => ({ scope: env.scopeKey(), supported: supported() }),
    (next, previous) => {
      const reset = next.scope !== previous?.scope;
      if (reset) {
        const selected = next.supported ? env.readSelection(next.scope) : null;
        refreshId += 1;
        readThrough.clear();
        keptPages.clear();
        replaceLoadedPage = false;
        pendingPages = new Set();
        visitRead = null;
        failedCommand = null;
        pendingCommands = 0;
        setState((state) => {
          Object.assign(state, {
            channels: [],
            threads: [],
            drafts: [],
            listed: false,
            ...initialChannelView(selected),
            pending: false,
            error: null,
            errorReference: null,
          });
        });
      }
      if (!next.supported || (!reset && previous?.supported)) return;
      const request = refreshId;
      queueMicrotask(() => {
        if (disposed || request !== refreshId || next.scope !== env.scopeKey() || !supported()) return;
        const saved = !reset && state.selectedId === null ? env.readSelection(next.scope) : null;
        if (saved !== null) {
          env.beforeOpen();
          setState((state) => {
            Object.assign(state, { selectedId: saved, page: null, editing: null, loading: true });
          });
        }
        void refresh(reset ? state.selectedId : (saved ?? undefined));
      });
    },
  );

  function canStorePage(channelId: string): boolean {
    return untrack(() => state.selectedId) !== channelId && !keptPages.has(channelId);
  }

  async function fetchIdlePage(channelId: string, scope: string): Promise<void> {
    const pending = pendingPages;
    if (pending.has(channelId) || !canStorePage(channelId)) return;
    pending.add(channelId);
    try {
      const page = await env.port().agent.readChannel({ channelId });
      if (pending !== pendingPages || disposed || env.scopeKey() !== scope) return;
      if (keptPages.size < KEPT_PAGES && canStorePage(channelId)) keepPage(page);
    } catch {
      return;
    } finally {
      pending.delete(channelId);
    }
  }

  createEffect(
    () => {
      const scope = env.scopeKey();
      if (!env.remote() || !supported() || !state.listed) return null;
      const ids = state.channels.flatMap((channel) => (channel.archived ? [] : [channel.id]));
      return { scope, ids };
    },
    (plan) => {
      if (!plan || typeof window.requestIdleCallback !== "function") return;
      const capacity = () => KEPT_PAGES - keptPages.size - pendingPages.size;
      if (capacity() <= 0) return;
      const { scope, ids } = plan;
      const queue = ids.filter((id) => canStorePage(id) && !pendingPages.has(id)).slice(0, capacity());
      let cursor = 0;
      let scheduled: number | null = null;
      let cancelled = false;
      function advance(): void {
        const id = queue[cursor++];
        if (!id || disposed || cancelled) return;
        scheduled = window.requestIdleCallback(() => {
          scheduled = null;
          if (cancelled || disposed || scope !== env.scopeKey() || capacity() <= 0) return;
          void fetchIdlePage(id, scope).then(advance);
        });
      }
      advance();
      return () => {
        cancelled = true;
        if (scheduled !== null) window.cancelIdleCallback(scheduled);
      };
    },
  );
  onSettled(() => {
    const focus = () => {
      void refresh();
    };
    window.addEventListener("focus", focus);
    return () => {
      disposed = true;
      window.removeEventListener("focus", focus);
    };
  });
  function markAllRead(): Promise<boolean> {
    const unread = [...state.channels, ...state.threads.filter((thread) => !thread.archived)]
      .filter((channel) => channel.unreadCount > 0)
      .map((channel) => channel.id);
    const account = env.scopeKey();
    return perform(async () => {
      const results = await Promise.allSettled(
        unread.map(async (channelId) => {
          const page = await env.port().agent.readChannel({ channelId });
          if (disposed || account !== env.scopeKey()) return;
          await env.port().agent.channelCommand({
            type: "read",
            channelId,
            throughSequence: page.throughSequence,
            operationId: crypto.randomUUID(),
          });
        }),
      );
      const failure = results.find((result) => result.status === "rejected");
      if (failure) {
        await refreshAfter();
        throw failure.reason;
      }
    });
  }
  const messageDeletionSupported = () =>
    supported() && env.messageDeletionSupported() && env.port().agent.deleteChannelMessage !== undefined;
  async function deleteMessage(channelId: string, messageId: string): Promise<void> {
    const remove = env.port().agent.deleteChannelMessage;
    if (!remove || !messageDeletionSupported()) throw new Error(currentText().t("error.team.messageDeleteUnsupported"));
    const account = env.scopeKey();
    await remove({ channelId, messageId });
    if (disposed || account !== env.scopeKey()) return;
    setState((state) => {
      if (state.page?.channel.id !== channelId) return;
      state.page.messages = state.page.messages.filter((message) => message.id !== messageId);
    });
  }
  return {
    state,
    port: env.port,
    hasUnread: () =>
      state.channels.some((channel) => channel.unreadCount > 0) ||
      state.threads.some((thread) => !thread.archived && thread.unreadCount > 0),
    threadsSupported,
    parentOf,
    openChannelId: () => parentOf(state.selectedId) ?? state.selectedId,
    settingsPage: (): ChannelPage | null => {
      const page = state.page;
      const parentId = parentOf(page?.channel.id ?? null);
      if (!page || parentId === null) return page;
      const parent = state.channels.find((channel) => channel.id === parentId);
      return parent ? { ...page, channel: parent } : null;
    },
    threadsOf: (channelId: string) => state.threads.filter((thread) => thread.parentChannelId === channelId),
    draftIn,
    isDraft: (channelId: string | null) => draftOf(channelId) !== undefined,
    startThread,
    dropDraft,
    commandThread,
    markPageRead: () => markPageRead(),
    environment: env,
    markAllRead,
    agents: env.agents,
    supported,
    deletionSupported: () => supported() && env.deletionSupported(),
    taskCancelSupported: () => supported() && env.taskCancelSupported(),
    taskRetrySupported: () => supported() && env.taskRetrySupported(),
    retrySettings: (channel: Channel) =>
      supported() && env.taskRetrySupported() && !channel.archived
        ? {
            rule: channel.retryRule ?? ("wait" as const),
            hasLead: Boolean(channel.leadAgentId),
            onRule: (rule: ChannelRetryRule) =>
              command({ type: "set-retry", channelId: channel.id, operationId: crypto.randomUUID(), rule }),
          }
        : undefined,
    parallelLimitSettings: (channel: Channel) =>
      supported() && env.parallelLimitSupported() && !channel.archived
        ? {
            limit: channelParallelLimit(channel),
            onLimit: (limit: number) =>
              command({ type: "set-parallel-limit", channelId: channel.id, operationId: crypto.randomUUID(), limit }),
          }
        : undefined,
    assignmentLimitSettings: (channel: Channel) =>
      supported() && env.assignmentLimitSupported() && !channel.archived
        ? {
            limit: channelAssignmentLimit(channel),
            onLimit: (limit: number) =>
              command({ type: "set-assignment-limit", channelId: channel.id, operationId: crypto.randomUUID(), limit }),
          }
        : undefined,
    isolationSupported: () => supported() && env.isolationSupported(),
    browserSupported: () => supported() && env.browserSupported(),
    messageDeletionSupported,
    deletesAnyMessage: env.deletesAnyMessage,
    deleteMessage,
    pictureSupported: () => supported() && env.pictureSupported() && env.port().agent.setChannelImage !== undefined,
    foldersMode: () => (supported() && env.port().agent.listChannelFolders !== undefined ? env.foldersMode() : null),
    setImage: (channelId: string, image: AvatarImageInput | null) =>
      perform(async () => {
        const setChannelImage = env.port().agent.setChannelImage;
        if (!setChannelImage) throw new Error(currentText().t("channel.error.update"));
        await setChannelImage({ channelId, image });
      }),
    contextActionsSupported: () =>
      supported() &&
      env.contextActionsSupported() &&
      env.port().agent.clearChannelContext !== undefined &&
      env.port().agent.compactChannelContext !== undefined,
    clearContext: async (channelId: string) => {
      const clearChannelContext = env.port().agent.clearChannelContext;
      if (!clearChannelContext) throw new Error(currentText().t("channel.error.action"));
      await clearChannelContext(channelId);
      await refreshAfter();
    },
    historyDeletionSupported: () =>
      supported() &&
      env.contextActionsSupported() &&
      env.deletesAnyMessage() &&
      env.port().agent.deleteChannelHistory !== undefined,
    deleteHistory: async (channelId: string) => {
      const deleteChannelHistory = env.port().agent.deleteChannelHistory;
      if (!deleteChannelHistory) throw new Error(currentText().t("channel.error.action"));
      await deleteChannelHistory(channelId);
      keptPages.delete(channelId);
      await refreshAfter();
    },
    compactContext: async (channelId: string) => {
      const compactChannelContext = env.port().agent.compactChannelContext;
      if (!compactChannelContext) throw new Error(currentText().t("channel.error.action"));
      await compactChannelContext(channelId);
    },
    compactStartConfirmed: () => env.compactStartConfirmed(),
    compactAvailable: async (channelId: string) => {
      const channelCompactAvailability = env.port().agent.channelCompactAvailability;
      return channelCompactAvailability ? (await channelCompactAvailability(channelId)).available : true;
    },
    refresh,
    retry: async (onAccepted?: (accepted: ChannelCommand) => void) => {
      const previous = failedCommand;
      if (previous) return (await command(previous, onAccepted)) ? previous : null;
      await refresh();
      return null;
    },
    open,
    editChannel: async (channelId: string) => {
      if (!supported()) return;
      if (state.selectedId !== channelId) await open(channelId);
      if (state.page?.channel.id !== channelId || state.page.channel.archived) return;
      setState((state) => {
        state.editing = "settings";
      });
    },
    remove: async (channelId: string) => {
      if (await command({ type: "archive", channelId, operationId: crypto.randomUUID() })) return;
      const message = state.error ?? currentText().t("channel.error.delete");
      if (failedCommand?.type === "archive" && failedCommand.channelId === channelId) {
        failedCommand = null;
        setState((state) => {
          Object.assign(state, { error: null, errorReference: null });
        });
      }
      throw new Error(message);
    },
    restore: async (channelId: string) => {
      if (await command({ type: "restore", channelId, operationId: crypto.randomUUID() })) return;
      if (failedCommand?.type !== "restore" || failedCommand.channelId !== channelId) return;
      const message = state.error ?? currentText().t("channel.error.update");
      failedCommand = null;
      setState((state) => {
        Object.assign(state, { error: null, errorReference: null });
      });
      actionToast.error(message, { report: { operation: "other", source: "action", cause_code: "unknown" } });
    },
    changed: (channelId: string, withList = true) => {
      announce(channelId);
      const listed = state.channels.some((channel) => channel.id === channelId);
      const thread = !listed && parentOf(channelId) !== null;
      const shown = channelId === state.selectedId || channelId === parentOf(state.selectedId);
      return refresh(undefined, shown, withList && !thread, !listed);
    },
    resync: () => {
      announce(null);
      return refresh();
    },
    onChange: controllerChanges,
    command,
    send,
    laterSentMessage,
    perform,
    loadOlder,
    close: () => {
      env.writeSelection(null);
      const current = state.page;
      if (current && state.selectedId === current.channel.id) keepPage(current);
      setState((state) => {
        Object.assign(state, initialChannelView(null));
      });
    },
    edit: () =>
      setState((state) => {
        if (!state.page?.channel.archived) Object.assign(state, { editing: "settings" });
      }),
    closeEditor: () =>
      setState((state) => {
        state.editing = null;
      }),
    create: () => {
      if (!supported()) return;
      setState((state) => {
        state.editing = "create";
        state.error = null;
      });
    },
    toggleArchived: () =>
      setState((state) => {
        Object.assign(state, { archived: !state.archived });
      }),
    toggleCollapsed: () =>
      setState((state) => {
        Object.assign(state, { collapsed: !state.collapsed });
      }),
  };
}
