import { GAME_PROBLEMS } from "@openbot/contracts/game-studio";
import type { AgentSummary } from "@openbot/contracts/ipc";
import { type Effect, Schema } from "effect";

export interface GameProject {
  id: string;
  workspace: string;
  excludedFolders: string[];
}

export class GameBuildFailed extends Schema.TaggedError<GameBuildFailed>()("GameBuildFailed", {
  reason: Schema.String,
  problem: Schema.Literals(GAME_PROBLEMS),
}) {}

export interface GameBuildHost {
  godot: boolean;
  ready: (project: GameProject) => boolean;
  prepare: (project: GameProject) => Effect.Effect<void>;
  build: (project: GameProject) => Effect.Effect<string[], GameBuildFailed>;
}

export function gameProject(agent: Pick<AgentSummary, "id" | "workspacePath" | "excludedFolders">): GameProject {
  return { id: agent.id, workspace: agent.workspacePath, excludedFolders: agent.excludedFolders ?? [] };
}
