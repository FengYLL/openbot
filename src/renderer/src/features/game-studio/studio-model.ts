import type { AgentStatus, ClientAgentModelOption } from "@openbot/contracts/ipc";
import {
  type CreationModelChoice,
  type CreationPreference,
  type DevelopmentCreation,
  resolveCreationModel,
} from "@openbot/ui/features/agents/agent-creation-model";

const STRONG_MODELS = [/^claude-opus-5-6(?:\D|$)/u, /^claude-opus-5(?:\D|$)/u];

export function resolveStudioModel(
  preference: CreationPreference | null,
  models: ClientAgentModelOption[],
  status: AgentStatus,
  development?: DevelopmentCreation | null,
): CreationModelChoice | null {
  const claude = status.providers?.find((provider) => provider.id === "claude");
  if (claude?.state === "available") {
    const listed = models.filter((option) => option.provider === "claude" && option.listing !== "kept");
    for (const strong of STRONG_MODELS) {
      const option = listed.find((item) => strong.test(item.id));
      if (option) return { provider: "claude", model: option.id };
    }
  }
  return resolveCreationModel(preference, models, status, development);
}
