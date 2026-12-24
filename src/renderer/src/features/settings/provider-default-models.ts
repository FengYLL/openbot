import type { ClientAgentModelOption, OpenBotDesktopApi } from "@openbot/contracts/ipc";
import { createEffect, createMemo, createSignal, untrack } from "solid-js";

export interface ProviderDefaultModelsSource {
  serverId: string;
  calls: Pick<OpenBotDesktopApi["agent"], "listModels">;
  onModelsChanged?: ((listener: (serverId: string) => void) => () => void) | undefined;
}

export function createProviderDefaultModels(
  source: () => ProviderDefaultModelsSource | undefined,
): () => ClientAgentModelOption[] | undefined {
  const [models, setModels] = createSignal<ClientAgentModelOption[]>();
  const serverId = createMemo(() => source()?.serverId);
  let generation = 0;

  function load(target: string): void {
    const current = ++generation;
    const calls = untrack(source)?.calls;
    if (!calls) return;
    calls.listModels(target).then(
      (next) => {
        if (current === generation) setModels(next.filter((model) => model.provider !== "acp"));
      },
      () => undefined,
    );
  }

  createEffect(serverId, (target) => {
    generation++;
    setModels(undefined);
    if (target === undefined) return;
    load(target);
    const listener = (changed: string) => {
      if (changed === target) load(target);
    };
    const subscribe = untrack(source)?.onModelsChanged;
    if (subscribe) return subscribe(listener);
    return window.openbot.agent.onScopedEvent(({ serverId: changed, event }) => {
      if (event.type === "status" && (event.status.phase === "ready" || event.status.phase === "blocked"))
        listener(changed);
    });
  });

  return models;
}
