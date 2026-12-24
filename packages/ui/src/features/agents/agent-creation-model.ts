import { developmentStartingModel } from "@openbot/contracts/development-defaults";
import {
  type AgentModelId,
  type AgentProviderId,
  type AgentReasoningEffort,
  type AgentStatus,
  type AppSetupState,
  type ClientAgentModelOption,
  defaultProviderModel,
  firstChatModel,
  PICKER_PROVIDERS,
  type SaveSetupInput,
} from "@openbot/contracts/ipc";

export type CreationPreference = Omit<AppSetupState, "completed">;

export function savedCreationDefault(
  previous: CreationPreference | null | undefined,
  provider: AgentProviderId,
  model?: AgentModelId | null,
  effort?: AgentReasoningEffort,
): SaveSetupInput {
  const kept = previous?.preferredProvider === provider ? previous : null;
  const preferredModel = model === undefined ? (kept?.preferredModel ?? null) : model;
  const keptEffort = kept?.preferredModel === preferredModel ? kept.preferredReasoningEffort : undefined;
  const preferredReasoningEffort = preferredModel === null ? undefined : (effort ?? keptEffort);
  return {
    preferredProvider: provider,
    preferredModel,
    ...(preferredReasoningEffort === undefined ? {} : { preferredReasoningEffort }),
  };
}

export function savedDefaultRuns(
  { preferredProvider: provider }: CreationPreference,
  models: readonly ClientAgentModelOption[] | undefined,
  status: AgentStatus,
  runsSavedEndpoint: boolean,
): boolean {
  if (!provider) return false;
  if (provider === "acp") return true;
  const row = status.providers?.find((item) => item.id === provider);
  if (!row) return true;
  if (row.off) return false;
  if (row.state === "checking" || row.state === "not-started" || runsSavedEndpoint) return true;
  if (row.state !== "available") return false;
  return !models || models.some((model) => model.provider === provider && model.listing !== "kept");
}

export interface CreationModelChoice {
  provider: AgentProviderId;
  model: AgentModelId;
  reasoningEffort?: AgentReasoningEffort | undefined;
}

export interface DevelopmentCreation {
  providerAvailable: (provider: AgentProviderId) => boolean;
}

export function resolveCreationModel(
  setup: CreationPreference | null,
  listedOptions: ClientAgentModelOption[],
  status: AgentStatus | null | undefined,
  development: DevelopmentCreation | null = null,
): CreationModelChoice | null {
  const modelOptions = listedOptions.filter((option) => option.listing !== "kept");
  const preferred = setup?.preferredProvider ?? null;
  const developmentStart = development !== null && (preferred ?? "codex") === "codex" && !setup?.preferredModel;
  const start = developmentStartingModel({
    enabled: developmentStart,
    models: modelOptions,
    providerAvailable: (provider) => development?.providerAvailable(provider) ?? false,
  });
  if (start)
    return { provider: start.provider, model: start.model.id, reasoningEffort: start.model.defaultReasoningEffort };
  const ordered: AgentProviderId[] = preferred
    ? [preferred, ...PICKER_PROVIDERS.filter((provider) => provider !== preferred)]
    : [...PICKER_PROVIDERS];
  const runnable = (provider: AgentProviderId) => {
    const row = status?.providers?.find((item) => item.id === provider);
    return !row || row.state === "available" || row.state === "checking";
  };
  for (const provider of ordered) {
    if (developmentStart && !development?.providerAvailable(provider)) continue;
    if (provider !== preferred && !runnable(provider)) continue;
    const options = modelOptions.filter((option) => option.provider === provider);
    if (options.length === 0) continue;
    if (provider === preferred && setup?.preferredModel) {
      const kept = options.find((option) => option.id === setup.preferredModel);
      const effort = setup.preferredReasoningEffort;
      if (kept)
        return {
          provider,
          model: kept.id,
          ...(effort && kept.supportedReasoningEfforts.includes(effort) ? { reasoningEffort: effort } : {}),
        };
    }
    const fallback = options.find((option) => option.id === defaultProviderModel(provider)) ?? firstChatModel(options);
    if (fallback) return { provider, model: fallback.id };
  }
  return null;
}
