import type {
  AgentModelId,
  AgentProviderId,
  AgentReasoningEffort,
  HostDefaultProvider,
  OpenBotDesktopApi,
} from "@openbot/contracts/ipc";
import { savedCreationDefault } from "@openbot/ui/features/agents/agent-creation-model";
import { createEffect, createMemo, createSignal, untrack } from "solid-js";

type HostDefaultProviderCalls = Pick<
  OpenBotDesktopApi["providerAdmin"],
  "hostDefaultProvider" | "setHostDefaultProvider"
>;

export interface HostDefaultProviderOptions {
  calls?: HostDefaultProviderCalls;
}

export interface HostDefaultProviderSource extends HostDefaultProviderOptions {
  serverId: string;
}

export interface HostDefaultProviderSetting extends HostDefaultProvider {
  save: (provider: AgentProviderId, model?: AgentModelId | null, effort?: AgentReasoningEffort) => Promise<void>;
}

export function createHostDefaultProvider(
  source: () => HostDefaultProviderSource | undefined,
): () => HostDefaultProviderSetting | undefined {
  const calls = (): HostDefaultProviderCalls => source()?.calls ?? window.openbot.providerAdmin;
  const [value, setValue] = createSignal<HostDefaultProvider | null>(null);
  const serverId = createMemo(() => source()?.serverId);
  let generation = 0;

  createEffect(serverId, (current) => {
    const request = ++generation;
    setValue(null);
    if (current === undefined) return;
    untrack(calls)
      .hostDefaultProvider(current)
      .then(
        (next) => {
          if (request === generation) setValue(next);
        },
        () => undefined,
      );
  });

  return createMemo((): HostDefaultProviderSetting | undefined => {
    const current = value();
    const target = serverId();
    if (!current || target === undefined) return undefined;
    return {
      ...current,
      save: async (provider, model, effort) => {
        const request = generation;
        const input = savedCreationDefault(untrack(value), provider, model, effort);
        const next = await untrack(calls).setHostDefaultProvider(input, target);
        if (request === generation) setValue(next);
      },
    };
  });
}
