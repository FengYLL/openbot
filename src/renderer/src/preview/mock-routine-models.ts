import type { OpenBotDesktopApi, RoutineModelChoice } from "@openbot/contracts/ipc";

export interface MockRoutineModelsOptions {
  routineModels?: Record<string, RoutineModelChoice>;
}

export function mockRoutineModels(
  options: MockRoutineModelsOptions,
  emit: (agentId: string) => void,
): OpenBotDesktopApi["routineModels"] {
  const models = new Map(Object.entries(structuredClone(options.routineModels ?? {})));
  return {
    list: async () => [...models].map(([routineId, model]) => ({ routineId, model: structuredClone(model) })),
    set: async ({ agentId, routineId, model }) => {
      if (model) models.set(routineId, structuredClone(model));
      else models.delete(routineId);
      emit(agentId);
      return structuredClone(model);
    },
  };
}
