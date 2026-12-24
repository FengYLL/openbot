import { type AgentBackupModelChoice, isAgentBackupModelChoice } from "./ipc-agents";
import { isIdentifier } from "./ipc-bounded-values";
import { isDynamicRecord } from "./runtime-values";

export type RoutineModelChoice = AgentBackupModelChoice;

export interface RoutineModelEntry {
  routineId: string;
  model: RoutineModelChoice;
}

export interface ListRoutineModelsInput {
  agentId: string;
}

export interface SetRoutineModelInput {
  agentId: string;
  routineId: string;
  model: RoutineModelChoice | null;
}

function isRoutineModelEntry(value: unknown): value is RoutineModelEntry {
  return isDynamicRecord(value) && isIdentifier(value.routineId) && isAgentBackupModelChoice(value.model);
}

export function isRoutineModelEntries(value: unknown): value is RoutineModelEntry[] {
  return Array.isArray(value) && value.every(isRoutineModelEntry);
}

export function isNullableRoutineModel(value: unknown): value is RoutineModelChoice | null {
  return value === null || isAgentBackupModelChoice(value);
}

export function isListRoutineModelsInput(value: unknown): value is ListRoutineModelsInput {
  return isDynamicRecord(value) && isIdentifier(value.agentId);
}

export function isSetRoutineModelInput(value: unknown): value is SetRoutineModelInput {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.agentId) &&
    isIdentifier(value.routineId) &&
    isNullableRoutineModel(value.model)
  );
}

export function copyRoutineModel(choice: RoutineModelChoice) {
  const { provider, model, providerAccountId, reasoningEffort } = choice;
  return {
    provider,
    model,
    ...(providerAccountId === undefined ? {} : { providerAccountId }),
    ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
  };
}
