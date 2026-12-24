import type { ChatWindowTarget } from "@openbot/contracts/ipc";
import { createSignal, onSettled } from "solid-js";
import { turnsPort } from "../../turns-port";
import { conversationPort } from "../conversation/conversation-port";
import { localGameStudio } from "./game-studio-port";
import type { GameWindowPort, StudioEnginePort, StudioProjectPort } from "./studio-project-port";

const WINDOW_CHANNEL = "openbot.game-studio.window";

interface PlayingGame {
  target: ChatWindowTarget;
  revision: string;
}

type WindowMessage =
  | { kind: "reload"; target: ChatWindowTarget }
  | { kind: "ask" }
  | ({ kind: "playing" } & PlayingGame);

function tellWindows(message: WindowMessage) {
  const channel = new BroadcastChannel(WINDOW_CHANNEL);
  channel.postMessage(message);
  channel.close();
}

function hearWindows(listener: (message: WindowMessage) => void): () => void {
  const channel = new BroadcastChannel(WINDOW_CHANNEL);
  channel.onmessage = (event: MessageEvent<WindowMessage>) => listener(event.data);
  return () => channel.close();
}

export const desktopEngine: StudioEnginePort = {
  read: () => localGameStudio().engine(),
  subscribe: (listener) => localGameStudio().onEngineStatus(listener),
};

export function desktopStudioConversation(
  serverId: () => string,
): Pick<StudioProjectPort, "read" | "markRead" | "send" | "stop" | "subscribe"> {
  return {
    read: (agentId, before) =>
      conversationPort().agent.readConversationPage(
        { agentId, anchor: before ? { type: "before", cursor: before } : { type: "latest" }, limit: 50 },
        serverId(),
      ),
    async markRead(agentId, throughMessageId) {
      await conversationPort().agent.markConversationRead({ agentId, throughMessageId }, serverId());
    },
    async send(agentId, text, attachmentDraftIds, clientMessageId) {
      await conversationPort().agent.sendMessage({ agentId, text, attachmentDraftIds, clientMessageId }, serverId());
    },
    stop: (agentId, turnId) => turnsPort().agent.interrupt({ agentId, turnId }, serverId()),
    subscribe: (listener) =>
      conversationPort().agent.onScopedEvent((scoped) => {
        if (scoped.serverId === serverId()) listener(scoped.event);
      }),
  };
}

function sameTarget(left: ChatWindowTarget, right: ChatWindowTarget): boolean {
  return left.serverId === right.serverId && left.agentId === right.agentId;
}

export function createGameWindowPort(serverId: () => string): GameWindowPort {
  const [targets, setTargets] = createSignal<readonly ChatWindowTarget[]>([]);
  const [playing, setPlaying] = createSignal<readonly PlayingGame[]>([]);
  const target = (agentId: string): ChatWindowTarget => ({ serverId: serverId(), agentId });
  onSettled(() => {
    let heard = false;
    let disposed = false;
    const stop = localGameStudio().onWindowTargets((next) => {
      heard = true;
      setTargets(next);
      setPlaying((games) => games.filter((game) => next.some((open) => sameTarget(open, game.target))));
    });
    const stopHearing = hearWindows((message) => {
      if (message.kind !== "playing") return;
      const { target, revision } = message;
      setPlaying((games) => [...games.filter((game) => !sameTarget(game.target, target)), { target, revision }]);
    });
    tellWindows({ kind: "ask" });
    void localGameStudio()
      .listWindows()
      .then(
        (first) => {
          if (!disposed && !heard) setTargets(first);
        },
        () => undefined,
      );
    return () => {
      disposed = true;
      stop();
      stopHearing();
    };
  });
  return {
    isOpen: (agentId) => targets().some((open) => sameTarget(open, target(agentId))),
    open: (agentId) => localGameStudio().openWindow(target(agentId)),
    close: (agentId) => localGameStudio().closeWindow(target(agentId)),
    reload: (agentId) => tellWindows({ kind: "reload", target: target(agentId) }),
    playing: (agentId) => playing().find((game) => sameTarget(game.target, target(agentId)))?.revision,
  };
}

export function connectGameWindow(target: ChatWindowTarget, reload: () => void) {
  let revision: string | undefined;
  const tell = () => {
    if (revision !== undefined) tellWindows({ kind: "playing", target, revision });
  };
  const stop = hearWindows((message) => {
    if (message.kind === "ask") tell();
    else if (message.kind === "reload" && sameTarget(message.target, target)) reload();
  });
  return {
    stop,
    playing(next: string) {
      revision = next;
      tell();
    },
  };
}
