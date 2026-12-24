import {
  type GameEngineStatus,
  isStudioProject,
  isStudioShareResult,
  parseGameAppInput,
  parseStudioHistoryInput,
  parseStudioShareInput,
  type SaveGameAppResult,
  type StudioHistoryResult,
  type StudioShareResult,
} from "@openbot/contracts/game-studio";
import type { ChatWindowTarget } from "@openbot/contracts/ipc";
import { STUDIO_HISTORY_CAPABILITY } from "@openbot/contracts/team-protocol/studio-history-v1";
import { STUDIO_SHARE_CAPABILITY, STUDIO_SHARE_ROUTE } from "@openbot/contracts/team-protocol/studio-share-v1";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import type { IpcMainInvokeEvent, WebContents } from "electron";
import { type GameProject, gameProject } from "../../backend/agent/game-build";
import type { AgentService } from "../../backend/agent-service";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { RemoteServerManager } from "../remote-server-manager";
import { agentRequest } from "./agent-inputs";
import { parseChatWindowTarget } from "./app-inputs";
import { authorizedHandler, eventHandler, type IpcGroupHandlers } from "./define-ipc-group";
import { routeToServer } from "./route-to-server";

const SHARE_TIMEOUT_MS = 180_000;

interface GameStudioIpcDependencies {
  service: Pick<AgentService, "studioHistory" | "studioShare" | "finishStudioGame" | "listAgents">;
  engineStatus: () => GameEngineStatus;
  saveApp: (project: GameProject, title: string) => Promise<SaveGameAppResult>;
  remoteServers: Pick<RemoteServerManager, "supportsCapability" | "request" | "studioHistory">;
  isGameWindow: (contents: WebContents) => boolean;
  windows: {
    targets: () => ChatWindowTarget[];
    open: (target: ChatWindowTarget) => void;
    close: (target: ChatWindowTarget) => Promise<void>;
    toggleFullScreen: (contents: WebContents) => void;
  };
}

export function gameStudioIpcHandlers({
  service,
  engineStatus,
  saveApp,
  remoteServers,
  isGameWindow,
  windows,
}: GameStudioIpcDependencies): Pick<IpcGroupHandlers, "gameStudio"> {
  const authorize = (event: IpcMainInvokeEvent) => {
    if (!isGameWindow(event.sender)) throw new Error(sourceText("error.backend.windowUnavailable"));
  };
  return {
    gameStudio: {
      engine: eventHandler((event) => {
        authorize(event);
        return engineStatus();
      }),
      openWindow: authorizedHandler(authorize, parseChatWindowTarget, (_event, target) => windows.open(target)),
      closeWindow: authorizedHandler(authorize, parseChatWindowTarget, (_event, target) => windows.close(target)),
      listWindows: eventHandler((event) => {
        authorize(event);
        return windows.targets();
      }),
      toggleFullScreen: eventHandler((event) => {
        authorize(event);
        windows.toggleFullScreen(event.sender);
      }),
      build: authorizedHandler(authorize, parseGameAppInput, (_event, { agentId }) =>
        Effect.runPromise(service.finishStudioGame(agentId)),
      ),
      saveApp: authorizedHandler(authorize, parseGameAppInput, (_event, { agentId }) => {
        const agent = service.listAgents().find((item) => item.id === agentId);
        return agent && isStudioProject(agent) ? saveApp(gameProject(agent), agent.name) : { kind: "empty" };
      }),
      share: authorizedHandler(authorize, agentRequest(parseStudioShareInput), (_event, { payload, serverId }) =>
        routeToServer<StudioShareResult>(serverId, {
          local: () => runCauseEffect(service.studioShare(payload)),
          remote: (id) => {
            if (!remoteServers.supportsCapability(id, STUDIO_SHARE_CAPABILITY)) return { kind: "unavailable" };
            return runCauseEffect(
              remoteServers.request(
                id,
                STUDIO_SHARE_ROUTE,
                (value) => {
                  if (!isStudioShareResult(value)) throw new Error(sourceText("error.team.requestFailed"));
                  return value;
                },
                { method: "POST", body: payload, timeoutMs: SHARE_TIMEOUT_MS },
              ),
            );
          },
        }),
      ),
      history: authorizedHandler(authorize, agentRequest(parseStudioHistoryInput), (_event, { payload, serverId }) =>
        routeToServer<StudioHistoryResult>(serverId, {
          local: () => runCauseEffect(service.studioHistory(payload)),
          remote: (id) => {
            if (!remoteServers.supportsCapability(id, STUDIO_HISTORY_CAPABILITY)) return { kind: "unavailable" };
            return runCauseEffect(remoteServers.studioHistory(payload, id));
          },
        }),
      ),
    },
  };
}
