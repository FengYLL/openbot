import { stat } from "node:fs/promises";
import {
  type AgentModelId,
  type AgentProviderId,
  type AgentReasoningEffort,
  type AppSetupState,
  isAgentModel,
  isAgentProvider,
  isReasoningEffort,
  type SaveSetupInput,
} from "@openbot/contracts/ipc";
import { isDynamicRecord, isNumber, isString } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import { isMissingFileError } from "../backend/file-errors";
import { type PreferenceFileFailure, readPreferenceFile, writePreferenceFile } from "./preference-file";

interface StoredSetup {
  version: 2;
  preferredProvider: AgentProviderId;
  preferredModel?: AgentModelId;
  preferredReasoningEffort?: AgentReasoningEffort;
  completedAt: string;
}

const EMPTY_SETUP: AppSetupState = { completed: false, preferredProvider: null, preferredModel: null };

export const startupDatabaseState = Effect.fn("startupDatabaseState")(function* (path: string) {
  return yield* Effect.tryPromise({
    try: () => stat(path),
    catch: (error) => (isMissingFileError(error) ? "missing" : "unknown"),
  }).pipe(
    Effect.match({
      onFailure: (state) => state,
      onSuccess: (file) => (file.size === 0 ? "empty" : "present"),
    }),
  );
});

export function readSetupState(path: string): Effect.Effect<AppSetupState, PreferenceFileFailure> {
  return readPreferenceFile(path, (parsed): AppSetupState => {
    if (
      !isDynamicRecord(parsed) ||
      !isNumber(parsed.version) ||
      parsed.version !== 2 ||
      !isAgentProvider(parsed.preferredProvider) ||
      !isString(parsed.completedAt)
    ) {
      return { ...EMPTY_SETUP };
    }
    const preferredModel = isAgentModel(parsed.preferredModel) ? parsed.preferredModel : null;
    return {
      completed: true,
      preferredProvider: parsed.preferredProvider,
      preferredModel,
      ...(preferredModel !== null && isReasoningEffort(parsed.preferredReasoningEffort)
        ? { preferredReasoningEffort: parsed.preferredReasoningEffort }
        : {}),
    };
  }).pipe(
    Effect.catch((failure) => {
      const error = failure.cause;
      if (isMissingFileError(error) || error instanceof SyntaxError) return Effect.succeed({ ...EMPTY_SETUP });
      return Effect.fail(failure);
    }),
  );
}

export function writeSetupState(
  path: string,
  input: SaveSetupInput,
): Effect.Effect<AppSetupState, PreferenceFileFailure> {
  return Effect.gen(function* () {
    const stored: StoredSetup = {
      version: 2,
      preferredProvider: input.preferredProvider,
      ...(input.preferredModel === null ? {} : { preferredModel: input.preferredModel }),
      ...(input.preferredReasoningEffort === undefined
        ? {}
        : { preferredReasoningEffort: input.preferredReasoningEffort }),
      completedAt: new Date().toISOString(),
    };
    yield* writePreferenceFile(path, stored);
    return { completed: true, ...input };
  });
}
