import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { TOAST_DURATION, toast } from "@openbot/ui";
import { currentText } from "@openbot/ui/text";
import { createEffect, createStore, onCleanup, snapshot } from "solid-js";
import type { ChannelsController } from "./channels-controller";

const STORAGE_KEY = "openbot:channel-thread-tabs:v1";
const STORED_CHANNELS = 100;

interface ChannelTabs {
  open: string[];
  side: string[];
}

type StoredTabs = Record<string, Record<string, ChannelTabs>>;

const NO_TABS: ChannelTabs = { open: [], side: [] };

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter(isString) : [];
}

function readStored(): StoredTabs {
  const stored: StoredTabs = {};
  try {
    const value = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}");
    if (!isDynamicRecord(value)) return stored;
    for (const [serverId, channels] of Object.entries(value)) {
      if (!isDynamicRecord(channels)) continue;
      stored[serverId] = Object.fromEntries(
        Object.entries(channels).flatMap(([channelId, tabs]) =>
          isDynamicRecord(tabs) ? [[channelId, { open: strings(tabs.open), side: strings(tabs.side) }]] : [],
        ),
      );
    }
  } catch {
    return {};
  }
  return stored;
}

function writeStored(serverId: string, channels: Record<string, ChannelTabs>): void {
  const kept = Object.entries(channels)
    .filter(([, tabs]) => tabs.open.length + tabs.side.length > 0)
    .slice(-STORED_CHANNELS);
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...readStored(), [serverId]: Object.fromEntries(kept) }));
  } catch {
    return;
  }
}

export function createChannelThreadTabs(channels: ChannelsController, serverId: string) {
  const [state, setState] = createStore<{ tabs: Record<string, ChannelTabs>; hidden: string[] }>({
    tabs: readStored()[serverId] ?? {},
    hidden: [],
  });
  const pendingDeletes = new Map<string, () => Promise<void>>();
  const tabsOf = (channelId: string): ChannelTabs => state.tabs[channelId] ?? NO_TABS;
  function update(channelId: string, change: (tabs: ChannelTabs) => ChannelTabs): void {
    const current = snapshot(state.tabs[channelId] ?? NO_TABS);
    const next = change({ open: [...current.open], side: [...current.side] });
    setState((draft) => {
      draft.tabs[channelId] = next;
    });
    writeStored(serverId, { ...snapshot(state.tabs), [channelId]: next });
  }
  const without = (ids: readonly string[], id: string) => ids.filter((entry) => entry !== id);
  const parentOf = (threadId: string) => channels.parentOf(threadId);

  createEffect(
    () => {
      const threadId = channels.state.selectedId;
      const channelId = parentOf(threadId ?? "");
      if (!threadId || !channelId || channels.isDraft(threadId)) return null;
      return tabsOf(channelId).open.includes(threadId) ? null : { channelId, threadId };
    },
    (missing) => {
      if (!missing) return;
      const { channelId, threadId } = missing;
      update(channelId, (tabs) => ({ open: [...tabs.open, threadId], side: without(tabs.side, threadId) }));
    },
  );

  function closeMany(channelId: string, closes: (id: string) => boolean): void {
    const active = channels.state.selectedId;
    const draft = channels.draftIn(channelId);
    const closesActive = active !== null && active !== channelId && closes(active);
    if (draft && closes(draft.id)) channels.dropDraft(channelId);
    if (closesActive && active !== draft?.id) void channels.open(channelId);
    update(channelId, (tabs) => ({ ...tabs, open: tabs.open.filter((id) => !closes(id)) }));
  }
  function forget(channelId: string, threadId: string): void {
    if (channels.state.selectedId === threadId) void channels.open(channelId);
    update(channelId, (tabs) => ({ open: without(tabs.open, threadId), side: without(tabs.side, threadId) }));
  }
  function setHidden(threadId: string, hidden: boolean): void {
    setState((draft) => {
      draft.hidden = hidden ? [...without(draft.hidden, threadId), threadId] : without(draft.hidden, threadId);
    });
  }
  const command = (type: "archive" | "restore" | "delete", threadId: string) =>
    channels.commandThread({ type, operationId: crypto.randomUUID(), threadId });

  function remove(channelId: string, threadId: string): void {
    const thread = channels.state.threads.find((entry) => entry.id === threadId);
    if (!thread || pendingDeletes.has(threadId)) return;
    const { open, side } = tabsOf(channelId);
    const openIndex = open.indexOf(threadId);
    const sideIndex = side.indexOf(threadId);
    const wasShown = channels.state.selectedId === threadId;
    setHidden(threadId, true);
    forget(channelId, threadId);
    const undo = () => {
      if (!settle()) return;
      setHidden(threadId, false);
      update(channelId, (tabs) => ({
        open: openIndex < 0 ? tabs.open : without(tabs.open, threadId).toSpliced(openIndex, 0, threadId),
        side: sideIndex < 0 ? tabs.side : without(tabs.side, threadId).toSpliced(sideIndex, 0, threadId),
      }));
      if (wasShown && channels.state.selectedId === channelId) void channels.open(threadId);
    };
    const toastId = `channel-thread-delete-${threadId}`;
    let settled = false;
    const settle = () => {
      if (settled) return false;
      settled = true;
      pendingDeletes.delete(threadId);
      queueMicrotask(() => toast.dismiss(toastId));
      return true;
    };
    const commit = async () => {
      if (!settle()) return;
      await command("delete", threadId);
      setHidden(threadId, false);
    };
    pendingDeletes.set(threadId, commit);
    const { t } = currentText();
    toast(t("conversation.threads.deleteUndo.title", { title: thread.title }), {
      id: toastId,
      duration: TOAST_DURATION,
      action: {
        label: t("conversation.threads.deleteUndo.action"),
        onClick: undo,
      },
      onAutoClose: () => void commit(),
      onDismiss: () => void commit(),
    });
  }
  const finishDeletes = async () => {
    await Promise.all([...pendingDeletes.values()].map((commit) => commit()));
  };
  onCleanup(() => void finishDeletes());
  const existing = (channelId: string, ids: readonly string[], moved: string) => {
    const known = new Set(channels.threadsOf(channelId).map((thread) => thread.id));
    return ids.filter((id) => id !== moved && known.has(id));
  };

  return {
    openIds: (channelId: string): readonly string[] => tabsOf(channelId).open,
    sideIds: (channelId: string): readonly string[] => tabsOf(channelId).side,
    hidden: (threadId: string) => state.hidden.includes(threadId),
    close: (channelId: string, id: string) => closeMany(channelId, (entry) => entry === id),
    closeOthers: (channelId: string, id: string) => closeMany(channelId, (entry) => entry !== id),
    closeToTheLeft: (channelId: string, id: string) => {
      const index = tabsOf(channelId).open.indexOf(id);
      const left = new Set(index < 0 ? tabsOf(channelId).open : tabsOf(channelId).open.slice(0, index));
      closeMany(channelId, (entry) => left.has(entry));
    },
    closeToTheRight: (channelId: string, id: string) => {
      const ids = tabsOf(channelId).open;
      const right = new Set(ids.slice(ids.indexOf(id) + 1));
      closeMany(channelId, (entry) => right.has(entry) || entry === channels.draftIn(channelId)?.id);
    },
    move: (channelId: string, id: string, index: number) =>
      update(channelId, (tabs) => {
        const open = existing(channelId, tabs.open, id);
        open.splice(index, 0, id);
        return { ...tabs, open };
      }),
    toSide: (channelId: string, id: string) => {
      if (channels.state.selectedId === id) void channels.open(channelId);
      update(channelId, (tabs) => ({ open: without(tabs.open, id), side: [...without(tabs.side, id), id] }));
    },
    toChat: (channelId: string, id: string) => {
      update(channelId, (tabs) => ({ ...tabs, side: without(tabs.side, id) }));
      void channels.open(id);
    },
    closeSide: (channelId: string, id: string) =>
      update(channelId, (tabs) => ({ ...tabs, side: without(tabs.side, id) })),
    moveSide: (channelId: string, id: string, index: number) =>
      update(channelId, (tabs) => {
        const side = existing(channelId, tabs.side, id);
        side.splice(index, 0, id);
        return { ...tabs, side };
      }),
    archive: async (channelId: string, id: string) => {
      if (await command("archive", id)) forget(channelId, id);
    },
    restore: async (id: string) => {
      if (await command("restore", id)) await channels.open(id);
    },
    rename: (id: string, title: string) =>
      void channels.commandThread({ type: "rename", operationId: crypto.randomUUID(), threadId: id, title }),
    remove,
    finishDeletes,
  };
}

export type ChannelThreadTabs = ReturnType<typeof createChannelThreadTabs>;
