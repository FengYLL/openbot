import type { ConversationMessage } from "@openbot/contracts/ipc";

export interface WarmUpAgent {
  id: string;
  updatedAt: string | null;
}

interface SavedChats {
  get: (agentId: string) => { messages: readonly ConversationMessage[] } | undefined;
  has: (agentId: string) => boolean;
  isObserved: (agentId: string) => boolean;
  isUpToDate: (agentId: string) => boolean;
}

interface WarmUpLimits {
  agents: number;
  changed: number;
}

interface WarmUpPlan {
  unread: string[];
  other: string[];
}

function changedSinceSaved(saved: SavedChats, agent: WarmUpAgent, firstUnreadId: string | null): boolean {
  if (saved.isUpToDate(agent.id)) return false;
  const messages = saved.get(agent.id)?.messages ?? [];
  if (firstUnreadId && !messages.some((message) => message.id === firstUnreadId)) return true;
  const newest = messages.at(-1)?.createdAt;
  return agent.updatedAt !== null && (newest === undefined || agent.updatedAt > newest);
}

export function chatsToWarmUp(
  agents: readonly WarmUpAgent[],
  saved: SavedChats,
  firstUnreadIds: Readonly<Record<string, string | null>>,
  limits: WarmUpLimits,
): WarmUpPlan {
  const hidden = agents.filter((agent) => !saved.isObserved(agent.id));
  const unreadFirst = [
    ...hidden.filter((agent) => firstUnreadIds[agent.id]),
    ...hidden.filter((agent) => !firstUnreadIds[agent.id]),
  ];
  const plan: WarmUpPlan = { unread: [], other: [] };
  let changed = 0;
  for (const agent of unreadFirst) {
    if (plan.unread.length + plan.other.length >= limits.agents) break;
    const firstUnreadId = firstUnreadIds[agent.id] ?? null;
    if (saved.has(agent.id)) {
      if (changed >= limits.changed || !changedSinceSaved(saved, agent, firstUnreadId)) continue;
      changed += 1;
    }
    (firstUnreadId ? plan.unread : plan.other).push(agent.id);
  }
  return plan;
}
