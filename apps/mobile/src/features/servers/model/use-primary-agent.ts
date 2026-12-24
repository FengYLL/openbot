import type { AssistanceChange } from "@openbot/contracts/team-protocol/proactive-assistance-v1";
import { primaryAgentChoice, primaryAgentUndo } from "@openbot/team-client/follow-ups";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { useToast } from "heroui-native";
import { useCallback, useRef } from "react";
import { AccessibilityInfo } from "react-native";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import {
  type MobileAgent,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { serverRowState } from "@/features/workspace/model/server-row-state";
import { haptics } from "@/shared/lib/haptics";
import { currentText } from "@/shared/lib/text";

export function usePrimaryAgentId(serverId: string) {
  const scope = useQueryScope();
  const { proactiveAssistance } = useMobileWorkspaceActions();
  const enabled = useMobileWorkspaceSelector(
    (current) => serverRowState(current, serverId, (checks) => checks.canUseAssistance(serverId)) === "enabled",
  );
  const { data } = useQuery({
    queryKey: queryKeys.assistance(scope, serverId),
    queryFn: () => proactiveAssistance(serverId),
    enabled,
    retry: false,
    staleTime: Infinity,
    select: ({ settings }) => settings.agentId,
  });
  return enabled ? data : undefined;
}

export function usePrimaryAgentAction({ id: agentId, serverId, name }: Pick<MobileAgent, "id" | "serverId" | "name">) {
  const scope = useQueryScope();
  const client = useQueryClient();
  const { proactiveAssistance } = useMobileWorkspaceActions();
  const current = usePrimaryAgentId(serverId);
  const { toast } = useToast();
  const saving = useRef(false);
  const exclusively = useCallback(async (work: () => Promise<void>) => {
    if (saving.current) return;
    saving.current = true;
    try {
      await work();
    } catch (error) {
      const text = currentText();
      showFailureAlert(
        error,
        "agent",
        text.t("followUps.makePrimary"),
        text.errorMessage(error, text.t("error.agent.followUpsChange")),
      );
    } finally {
      saving.current = false;
    }
  }, []);
  const save = useCallback(
    async (change: AssistanceChange) => {
      const queryKey = queryKeys.assistance(scope, serverId);
      const saved = await proactiveAssistance(serverId, change);
      await client.cancelQueries({ queryKey, exact: true });
      client.setQueryData(queryKey, saved);
      void client.invalidateQueries({ queryKey: queryKeys.followUps(scope, serverId), exact: true });
      void client.invalidateQueries({ queryKey: queryKeys.followUpControls(scope, serverId), exact: true });
      void haptics.notification();
    },
    [client, proactiveAssistance, scope, serverId],
  );
  const makePrimary = useCallback(async () => {
    const before = await proactiveAssistance(serverId);
    const choice = primaryAgentChoice(before, agentId);
    if (choice.kind === "review") router.push({ pathname: "/settings/proactivity-primary", params: { serverId } });
    if (choice.kind !== "change") return;
    await save(choice.change);
    const { t } = currentText();
    const label = t("followUps.primarySaved", { agent: name });
    const undo = async () => {
      const change = primaryAgentUndo(before, await proactiveAssistance(serverId), agentId);
      if (change) await save(change);
    };
    AccessibilityInfo.announceForAccessibility(label);
    toast.show({
      label,
      actionLabel: t("followUps.undo"),
      onActionPress: ({ hide }) => {
        hide();
        void exclusively(undo);
      },
    });
  }, [agentId, exclusively, name, proactiveAssistance, save, serverId, toast]);
  return {
    canMakePrimary: current !== undefined && current !== agentId,
    makePrimary: () => void exclusively(makePrimary),
  };
}
