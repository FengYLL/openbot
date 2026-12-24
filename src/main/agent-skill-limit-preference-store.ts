import { type AgentSkillLimitPreference, DEFAULT_AGENT_SKILL_LIMIT, isAgentSkillLimit } from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { PreferenceStore } from "./preference-file";

export type AgentSkillLimitPreferenceStore = PreferenceStore<AgentSkillLimitPreference>;

export function createAgentSkillLimitPreferenceStore(path: string): AgentSkillLimitPreferenceStore {
  return new PreferenceStore({
    path,
    defaultValue: { limit: DEFAULT_AGENT_SKILL_LIMIT },
    decode: (parsed) =>
      isDynamicRecord(parsed) && parsed.version === 1 && isAgentSkillLimit(parsed.limit)
        ? { limit: parsed.limit }
        : null,
  });
}
