import type {
  AgentModelId,
  AgentProviderId,
  AgentReasoningEffort,
  AgentStatus,
  ClientAgentModelOption,
  CustomProviderSummary,
} from "@openbot/contracts/ipc";
import { Button, Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@openbot/ui";
import { createMemo, Show } from "solid-js";
import { ProviderModelPicker } from "../../components/ProviderModelPicker";
import { useText } from "../../text";
import { type CreationPreference, resolveCreationModel } from "../agents/agent-creation-model";

export interface DefaultModelControl {
  preference: CreationPreference;
  models: ClientAgentModelOption[];
  status: AgentStatus;
  onChange: (provider: AgentProviderId, model: AgentModelId | null, effort?: AgentReasoningEffort) => void;
}

export function resolveDefaultModel({ preference, models, status }: DefaultModelControl) {
  const choice = resolveCreationModel(preference, models, status);
  const option = choice && models.find((model) => model.provider === choice.provider && model.id === choice.model);
  return choice && option
    ? { ...choice, reasoningEffort: choice.reasoningEffort ?? option.defaultReasoningEffort }
    : null;
}

export function DefaultModelRow(props: {
  control: DefaultModelControl;
  customProviders?: readonly CustomProviderSummary[] | undefined;
  disabled?: boolean | undefined;
}) {
  const { t } = useText();
  const shown = createMemo(() => resolveDefaultModel(props.control));
  const pinned = () => props.control.preference.preferredModel !== null;
  return (
    <Show when={shown()}>
      {(choice) => (
        <Item class="settings-modal-row provider-settings-default-model">
          <ItemContent>
            <ItemTitle>{t("provider.settings.defaultModel")}</ItemTitle>
            <ItemDescription>{t("provider.settings.defaultModelHint")}</ItemDescription>
          </ItemContent>
          <ItemActions>
            <Show when={pinned()}>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={props.disabled}
                onClick={() =>
                  props.control.onChange(props.control.preference.preferredProvider ?? choice().provider, null)
                }
              >
                {t("provider.settings.useRecommended")}
              </Button>
            </Show>
            <ProviderModelPicker
              ariaLabel={t("provider.settings.defaultModel")}
              portalClass="agent-models-picker"
              provider={choice().provider}
              value={choice().model}
              modelOptions={props.control.models}
              agentStatus={props.control.status}
              customProviders={props.customProviders}
              reasoningEffort={choice().reasoningEffort}
              disabled={props.disabled}
              confirmsSelection
              onReasoningEffortChange={(effort) => props.control.onChange(choice().provider, choice().model, effort)}
              onChange={(model, provider, _account, effort) => props.control.onChange(provider, model, effort)}
            />
          </ItemActions>
        </Item>
      )}
    </Show>
  );
}
