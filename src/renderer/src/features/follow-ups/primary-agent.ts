import type { FollowUpsEvent } from "@openbot/contracts/team-protocol/follow-ups-v1";
import type { AssistanceChange, AssistanceSnapshot } from "@openbot/contracts/team-protocol/proactive-assistance-v1";
import { primaryAgentChoice, primaryAgentUndo } from "@openbot/team-client/follow-ups";
import { toast } from "@openbot/ui";
import type { SidebarPrimaryAgent } from "@openbot/ui/features/sidebar/sidebar-types";
import { useText } from "@openbot/ui/text";
import { createEffect, createMemo, createSignal, onSettled, untrack } from "solid-js";

interface PrimaryAgentSource {
  serverId: () => string | undefined;
  assistance: (serverId: string, change?: AssistanceChange) => Promise<AssistanceSnapshot>;
  subscribe: (listener: (serverId: string, event?: FollowUpsEvent | "agents-changed") => void) => () => void;
  review: () => void;
}

export function createPrimaryAgent(source: PrimaryAgentSource) {
  const { t, errorMessage } = useText();
  const [current, setCurrent] = createSignal<{ serverId: string; agentId: string | null } | null>(null);
  let turn = 0;
  let saving = false;
  async function read(serverId: string) {
    const mine = ++turn;
    const snapshot = await source.assistance(serverId).catch(() => null);
    if (mine === turn) setCurrent(snapshot && { serverId, agentId: snapshot.settings.agentId });
  }
  let reading = false;
  let changed = false;
  async function refresh() {
    changed = true;
    if (reading) return;
    reading = true;
    while (changed) {
      changed = false;
      const serverId = untrack(source.serverId);
      if (serverId) await read(serverId);
    }
    reading = false;
  }
  createEffect(source.serverId, (serverId) => {
    if (serverId) void read(serverId);
    else {
      turn++;
      setCurrent(null);
    }
  });
  onSettled(() =>
    source.subscribe((serverId) => {
      if (serverId === untrack(source.serverId)) void refresh();
    }),
  );
  async function exclusively(work: () => Promise<void>) {
    if (saving) return;
    saving = true;
    try {
      await work();
    } catch (error) {
      toast.error(errorMessage(error, t("error.agent.followUpsChange")));
    } finally {
      saving = false;
    }
  }
  async function save(serverId: string, change: AssistanceChange) {
    const saved = await source.assistance(serverId, change);
    if (serverId !== untrack(source.serverId)) return;
    turn++;
    setCurrent({ serverId, agentId: saved.settings.agentId });
  }
  async function choose(serverId: string, agentId: string, agentName: string) {
    const before = await source.assistance(serverId);
    const choice = primaryAgentChoice(before, agentId);
    if (choice.kind === "review") source.review();
    if (choice.kind !== "change") return;
    await save(serverId, choice.change);
    const undo = async () => {
      const change = primaryAgentUndo(before, await source.assistance(serverId), agentId);
      if (change) await save(serverId, change);
    };
    toast.success(t("followUps.primarySaved", { agent: agentName }), {
      action: { label: t("followUps.undo"), onClick: () => void exclusively(undo) },
    });
  }
  return createMemo<SidebarPrimaryAgent | undefined>(() => {
    const value = current();
    if (!value || value.serverId !== source.serverId()) return undefined;
    return { agentId: value.agentId, choose: (id, name) => void exclusively(() => choose(value.serverId, id, name)) };
  });
}
