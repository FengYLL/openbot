import type { AgentFastModeSettings } from "@openbot/contracts/ipc";
import { useText } from "@openbot/ui/text";
import { createEffect, createSignal, onCleanup, untrack } from "solid-js";
import { actionToast } from "../../action-toast";
import type { StudioProjectPort } from "./studio-project-port";

export function createStudioSpeed(id: string, port: StudioProjectPort, readKey: () => string | undefined) {
  const { t, errorMessage } = useText();
  const [settings, setSettings] = createSignal<AgentFastModeSettings>();
  let generation = 0;
  onCleanup(() => {
    generation += 1;
  });
  createEffect(
    () => (port.speed ? readKey() : undefined),
    (key) => {
      const reading = key ? untrack(() => port.speed?.read(id)) : undefined;
      if (!reading) return;
      const current = ++generation;
      void reading.then(
        (saved) => {
          if (current === generation) setSettings(saved);
        },
        () => {
          if (current === generation) setSettings(undefined);
        },
      );
    },
  );
  async function change(fastMode: boolean, ultrafast: boolean) {
    const speed = port.speed;
    const before = settings();
    if (!speed || !before) return;
    const current = ++generation;
    setSettings({ fastMode, ultrafast });
    try {
      const saved = await speed.change(id, fastMode, ultrafast);
      if (current === generation) setSettings(saved);
    } catch (error) {
      if (current !== generation) return;
      setSettings(before);
      actionToast.error(errorMessage(error, t("composer.error.changeFastMode")));
    }
  }
  return {
    settings: () => (port.speed ? settings() : undefined),
    change,
  };
}
