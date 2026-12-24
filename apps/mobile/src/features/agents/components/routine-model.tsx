import { type AgentModelOption, DEFAULT_PROVIDER_ACCOUNT_ID, type RoutineModelChoice } from "@openbot/contracts/ipc";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { Typography } from "heroui-native";
import { useState } from "react";
import { View } from "react-native";
import { useCSSVariable, useUniwind } from "uniwind";
import { useAgentModelPicker } from "@/features/agents/model/agent-model-picker";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import { SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SettingsPicker } from "@/features/settings/components/settings-controls";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { RetryLine } from "@/shared/components/states/state-views";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";
import { Check } from "@/shared/ui/icons";
import { EFFORT_LABELS } from "./agent-runtime-fields";

export function RoutineModelSection({
  agentId,
  serverId,
  routineId,
  disabled,
}: {
  agentId: string;
  serverId: string;
  routineId: string;
  disabled: boolean;
}) {
  const { t, errorMessage } = useText();
  const workspace = useMobileWorkspaceActions();
  const client = useQueryClient();
  const queryScope = useQueryScope();
  const { theme } = useUniwind();
  const accent = String(useCSSVariable("--openbot-accent"));
  const openPicker = useAgentModelPicker((state) => state.open);
  const [pending, setPending] = useState(false);
  const agent = useMobileWorkspaceSelector((current) =>
    current.agents.find((candidate) => candidate.id === agentId && candidate.serverId === serverId),
  );
  const queryKey = queryKeys.agentRoutineModels(queryScope, serverId, agentId);
  const saved = useQuery({
    retry: false,
    queryKey,
    queryFn: () => workspace.loadRoutineModels(agentId, serverId),
  });
  const models = useQuery({
    retry: false,
    queryKey: queryKeys.agentModels(queryScope, serverId),
    queryFn: () => workspace.loadAgentModels(serverId),
  });

  if (saved.isError || models.isError)
    return (
      <View className="px-4">
        <RetryLine
          message={t("mobile.agent.runtime.modelsFailed")}
          retrying={saved.isFetching || models.isFetching}
          onRetry={() => {
            if (saved.isError) void saved.refetch();
            if (models.isError) void models.refetch();
          }}
        />
      </View>
    );
  if (!saved.data || !models.data || !agent?.model || !agent.reasoningEffort) return null;
  const { provider: agentProvider, model: agentModel, reasoningEffort: agentEffort } = agent;
  const own = saved.data.find((entry) => entry.routineId === routineId)?.model ?? null;
  const optionOf = (provider: string | undefined, id: string) =>
    models.data.find((option) => option.provider === provider && option.id === id);
  const ownOption = own ? optionOf(own.provider, own.model) : undefined;
  const ownEffort = own?.reasoningEffort ?? agentEffort;
  const locked = disabled || pending;

  function save(model: RoutineModelChoice | null) {
    void haptics.selection();
    setPending(true);
    workspace
      .setRoutineModel({ agentId, routineId, model }, serverId)
      .then(() => client.invalidateQueries({ queryKey }))
      .catch((cause: unknown) => {
        const title = t("mobile.agent.record.changeFailedTitle");
        showFailureAlert(cause, "routine", title, errorMessage(cause, title));
      })
      .finally(() => setPending(false));
  }

  function choose(option: AgentModelOption) {
    const { supportedReasoningEfforts: efforts, defaultReasoningEffort } = option;
    save({
      provider: option.provider,
      model: option.id,
      ...(own?.provider === option.provider
        ? { providerAccountId: own.providerAccountId ?? DEFAULT_PROVIDER_ACCOUNT_ID }
        : {}),
      reasoningEffort: efforts.includes(ownEffort) ? ownEffort : defaultReasoningEffort,
    });
  }

  function pick() {
    openPicker({
      serverId,
      provider: own?.provider ?? agentProvider ?? "codex",
      model: own?.model,
      accountModels: [],
      shows: () => true,
      anyProvider: true,
      choose,
    });
    router.push({ pathname: "/agent-info/[agentId]/model-picker", params: { agentId, serverId } });
  }

  return (
    <SettingsSection title={t("mobile.agent.runtime.model")}>
      <SettingsRow
        checked={own === null}
        disclosure={false}
        disabled={locked}
        trailing={own === null ? <Check size={18} color={accent} /> : null}
        onPress={() => {
          if (own) save(null);
        }}
      >
        <Typography.Paragraph>
          {t("mobile.agent.record.model.agent", {
            model: optionOf(agentProvider, agentModel)?.name ?? agentModel,
            effort: t(EFFORT_LABELS[agentEffort]),
          })}
        </Typography.Paragraph>
      </SettingsRow>
      <SettingsRow
        checked={own !== null}
        disabled={locked}
        supportingText={own ? (ownOption?.name ?? own.model) : undefined}
        onPress={pick}
      >
        <Typography.Paragraph>{t("mobile.agent.record.model.own")}</Typography.Paragraph>
      </SettingsRow>
      {own && ownOption && ownOption.supportedReasoningEfforts.length > 1 ? (
        <SettingsRow
          trailing={
            <SettingsPicker<string>
              value={ownEffort}
              options={ownOption.supportedReasoningEfforts.map((effort) => ({
                value: effort,
                label: t(EFFORT_LABELS[effort]),
              }))}
              enabled={!locked}
              dark={theme === "dark"}
              label={t("mobile.agent.runtime.reasoning")}
              onChange={(effort) => {
                const next = ownOption.supportedReasoningEfforts.find((option) => option === effort);
                if (next && next !== ownEffort)
                  save({
                    ...own,
                    providerAccountId: own.providerAccountId ?? DEFAULT_PROVIDER_ACCOUNT_ID,
                    reasoningEffort: next,
                  });
              }}
            />
          }
        >
          <Typography.Paragraph>{t("mobile.agent.runtime.reasoning")}</Typography.Paragraph>
        </SettingsRow>
      ) : null}
    </SettingsSection>
  );
}
