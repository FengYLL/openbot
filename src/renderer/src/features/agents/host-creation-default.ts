import type { HostDefaultProvider } from "@openbot/contracts/ipc";
import type { CreationPreference } from "@openbot/ui/features/agents/agent-creation-model";
import { createEffect, createMemo, createSignal } from "solid-js";

export function createHostCreationDefault(options: {
  serverId: () => string | undefined;
  dialogOpen: () => boolean;
  read: (serverId: string) => Promise<HostDefaultProvider>;
}): () => CreationPreference | null {
  const [known, setKnown] = createSignal<{ serverId: string; preference: CreationPreference } | null>(null);
  const serverId = createMemo(options.serverId);
  let generation = 0;

  createEffect(
    () => ({ target: serverId(), open: options.dialogOpen() }),
    ({ target }) => {
      const current = ++generation;
      if (target === undefined) return;
      options.read(target).then(
        (preference) => {
          if (current === generation) setKnown({ serverId: target, preference });
        },
        () => undefined,
      );
    },
  );

  return () => {
    const value = known();
    if (!value || value.serverId !== serverId()) return null;
    return value.preference.preferredProvider ? value.preference : null;
  };
}
