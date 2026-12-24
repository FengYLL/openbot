import {
  copyRoutineModel,
  isNullableRoutineModel,
  isRoutineModelEntries,
  type RoutineModelChoice,
  type RoutineModelEntry,
} from "../ipc-routine-models";
import { isDynamicRecord } from "../runtime-values";
import { adminRoute, fields, identifier, list, nullable, type OptionalRouteCodec } from "./admin-wire";
import { modelChoiceWire } from "./agent-backup-models-v1";

export const ROUTINE_MODELS_CAPABILITY = "routine-models-v1";

export const ROUTINE_MODELS_ROUTES = {
  list: "/v1/routine-models",
  set: "/v1/routine-models/set",
} as const;

const entries = fields({ routines: list(fields({ routineId: identifier, model: modelChoiceWire }), 10_000) });
const saved = fields({ model: nullable(modelChoiceWire) });

export const ROUTINE_MODELS_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [ROUTINE_MODELS_ROUTES.list, adminRoute(fields({ agentId: identifier }), entries)],
  [
    ROUTINE_MODELS_ROUTES.set,
    adminRoute(fields({ agentId: identifier, routineId: identifier, model: nullable(modelChoiceWire) }), saved),
  ],
]);

export function decodeRoutineModels(value: unknown): RoutineModelEntry[] {
  const decoded = entries(value);
  if (!isDynamicRecord(decoded) || !isRoutineModelEntries(decoded.routines)) throw new Error("Invalid routine models.");
  return decoded.routines.map(({ routineId, model }) => ({ routineId, model: copyRoutineModel(model) }));
}

export function decodeRoutineModel(value: unknown): RoutineModelChoice | null {
  const decoded = saved(value);
  if (!isDynamicRecord(decoded) || !isNullableRoutineModel(decoded.model)) throw new Error("Invalid routine model.");
  return decoded.model ? copyRoutineModel(decoded.model) : null;
}
