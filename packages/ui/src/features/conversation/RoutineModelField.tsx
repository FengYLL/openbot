import type {
  AgentModelId,
  AgentProviderId,
  AgentReasoningEffort,
  AgentStatus,
  ClientAgentModelOption,
  CustomAgentSummary,
  CustomProviderSummary,
  ProviderRuntimeStatus,
  RoutineModelChoice,
} from "@openbot/contracts/ipc";
import { DEFAULT_PROVIDER_ACCOUNT_ID } from "@openbot/contracts/ipc";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@openbot/ui";
import { Show } from "solid-js";
import { ProviderModelPicker, reasoningLabel } from "../../components/ProviderModelPicker";
import { findModelOption } from "../../components/provider-accounts";
import { useText } from "../../text";

export interface RoutineModelPicker {
  agent: RoutineModelChoice & { reasoningEffort: AgentReasoningEffort };
  agentStatus: AgentStatus;
  modelOptions: ClientAgentModelOption[];
  runtimeStatuses?: Partial<Record<AgentProviderId, ProviderRuntimeStatus>> | undefined;
  customProviders?: readonly CustomProviderSummary[] | undefined;
  customAgents?: readonly CustomAgentSummary[] | undefined;
  workspaceOnly?: boolean | undefined;
}

type ModelSource = "agent" | "own";

const MODEL_SOURCES: ModelSource[] = ["agent", "own"];

export function RoutineModelField(props: {
  value: RoutineModelChoice | null;
  picker: RoutineModelPicker;
  onChange: (value: RoutineModelChoice | null) => void;
}) {
  const { t } = useText();
  const option = (choice: RoutineModelChoice) =>
    findModelOption(props.picker.modelOptions, props.picker.agentStatus.providers, choice.provider, choice.model);
  const source = (): ModelSource => (props.value ? "own" : "agent");
  const label = (value: ModelSource) =>
    value === "agent"
      ? t("routine.settings.model.agent", {
          model: option(props.picker.agent)?.name ?? props.picker.agent.model,
          effort: reasoningLabel(props.picker.agent.reasoningEffort, t),
        })
      : t("routine.settings.model.own");
  const change = (choice: RoutineModelChoice, effort: AgentReasoningEffort) => {
    const model = option(choice);
    props.onChange({
      ...choice,
      reasoningEffort:
        !model || model.supportedReasoningEfforts.includes(effort) ? effort : model.defaultReasoningEffort,
    });
  };
  const effort = (choice: RoutineModelChoice) => choice.reasoningEffort ?? props.picker.agent.reasoningEffort;
  const pick = (
    choice: RoutineModelChoice,
    model: AgentModelId,
    provider: AgentProviderId,
    accountId: string | null | undefined,
    wanted: AgentReasoningEffort | undefined,
  ) => {
    const kept = accountId === undefined && provider === choice.provider ? choice.providerAccountId : accountId;
    const followsAgent = accountId === undefined && provider === choice.provider && kept === undefined;
    change(
      { provider, model, ...(followsAgent ? {} : { providerAccountId: kept ?? DEFAULT_PROVIDER_ACCOUNT_ID }) },
      wanted ?? effort(choice),
    );
  };
  return (
    <div class="settings-field agent-routine-model">
      <span id="agent-routine-model-label">{t("provider.picker.model")}</span>
      <Select<ModelSource>
        options={MODEL_SOURCES}
        value={source()}
        onChange={(next) => {
          if (!next || next === source()) return;
          if (next === "agent") props.onChange(null);
          else change(props.picker.agent, props.picker.agent.reasoningEffort);
        }}
        itemComponent={(item) => <SelectItem item={item.item}>{label(item.item.rawValue)}</SelectItem>}
      >
        <SelectTrigger aria-labelledby="agent-routine-model-label">
          <SelectValue<ModelSource>>{(state) => label(state.selectedOption())}</SelectValue>
        </SelectTrigger>
        <SelectContent />
      </Select>
      <Show when={props.value}>
        {(choice) => (
          <ProviderModelPicker
            variant="field"
            portalClass="agent-models-picker"
            ariaLabel={t("provider.picker.model")}
            provider={choice().provider}
            value={choice().model}
            agentStatus={props.picker.agentStatus}
            modelOptions={props.picker.modelOptions}
            runtimeStatuses={props.picker.runtimeStatuses}
            customProviders={props.picker.customProviders}
            customAgents={props.picker.customAgents}
            workspaceOnly={props.picker.workspaceOnly}
            accountChoice
            providerAccountId={choice().providerAccountId ?? DEFAULT_PROVIDER_ACCOUNT_ID}
            reasoningEffort={effort(choice())}
            onReasoningEffortChange={(next) => change(choice(), next)}
            onChange={(model, provider, accountId, next) => pick(choice(), model, provider, accountId, next)}
          />
        )}
      </Show>
    </div>
  );
}
