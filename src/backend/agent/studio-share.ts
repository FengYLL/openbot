import type { StudioShareInput, StudioShareResult } from "@openbot/contracts/game-studio";
import type { AgentSummary } from "@openbot/contracts/ipc";
import type { Effect } from "effect";

export interface StudioShareHost {
  request(input: StudioShareInput, agent: AgentSummary): Effect.Effect<StudioShareResult, { readonly cause: unknown }>;
  removeAgent(agentId: string): Effect.Effect<void, { readonly cause: unknown }>;
}
