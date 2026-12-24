import {
  copyRoutineModel,
  isListRoutineModelsInput,
  isSetRoutineModelInput,
  type ListRoutineModelsInput,
  type SetRoutineModelInput,
} from "@openbot/contracts/ipc";
import {
  decodeRoutineModel,
  decodeRoutineModels,
  ROUTINE_MODELS_CAPABILITY,
  ROUTINE_MODELS_ROUTES,
} from "@openbot/contracts/team-protocol/routine-models-v1";
import { sourceText } from "@openbot/i18n/source";
import type { AgentService } from "../../backend/agent-service";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { ResponseDecoder } from "../remote-host-decoding";
import type { RemoteServerManager } from "../remote-server-manager";
import type { IpcGroupHandlers } from "./define-ipc-group";
import { scopedHandler } from "./scoped-handler";

interface RoutineModelIpcDependencies {
  service: Pick<AgentService, "listRoutineModels" | "setRoutineModel">;
  remoteServers: Pick<RemoteServerManager, "request" | "supportsCapability">;
}

export function routineModelIpcHandlers({
  service,
  remoteServers,
}: RoutineModelIpcDependencies): Pick<IpcGroupHandlers, "routineModels"> {
  function remote<T>(serverId: string, path: string, body: unknown, decoder: ResponseDecoder<T>): Promise<T> {
    if (!remoteServers.supportsCapability(serverId, ROUTINE_MODELS_CAPABILITY))
      throw new Error(sourceText("error.team.routineModelsUnsupported"));
    return runCauseEffect(remoteServers.request(serverId, path, decoder, { method: "POST", body }));
  }
  return {
    routineModels: {
      list: scopedHandler(parseListRoutineModels, {
        local: (input) => service.listRoutineModels(input),
        remote: (input, serverId) => remote(serverId, ROUTINE_MODELS_ROUTES.list, input, decodeRoutineModels),
      }),
      set: scopedHandler(parseSetRoutineModel, {
        local: (input) => service.setRoutineModel(input),
        remote: (input, serverId) => remote(serverId, ROUTINE_MODELS_ROUTES.set, input, decodeRoutineModel),
      }),
    },
  };
}

function parseListRoutineModels(value: unknown): ListRoutineModelsInput {
  if (!isListRoutineModelsInput(value)) throw new Error("Invalid routine models agent.");
  return { agentId: value.agentId };
}

function parseSetRoutineModel(value: unknown): SetRoutineModelInput {
  if (!isSetRoutineModelInput(value)) throw new Error("Invalid routine model.");
  return {
    agentId: value.agentId,
    routineId: value.routineId,
    model: value.model ? copyRoutineModel(value.model) : null,
  };
}
