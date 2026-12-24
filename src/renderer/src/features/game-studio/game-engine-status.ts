import { type GameEngineStatus, IDLE_GAME_ENGINE } from "@openbot/contracts/game-studio";
import { type Accessor, createSignal, onSettled } from "solid-js";
import type { StudioEnginePort } from "./studio-project-port";

export function createGameEngineStatus(port: StudioEnginePort | undefined): Accessor<GameEngineStatus> {
  const [status, setStatus] = createSignal<GameEngineStatus>(IDLE_GAME_ENGINE);
  onSettled(() => {
    if (!port) return;
    let heard = false;
    let disposed = false;
    const stop = port.subscribe((next) => {
      heard = true;
      setStatus(next);
    });
    void port.read().then(
      (first) => {
        if (!disposed && !heard) setStatus(first);
      },
      () => undefined,
    );
    return () => {
      disposed = true;
      stop();
    };
  });
  return status;
}
