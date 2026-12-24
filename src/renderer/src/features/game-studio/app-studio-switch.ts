import { createEffect, createSignal, untrack } from "solid-js";
import type { HostAppStudioCalls } from "../servers/ServerAppStudioSetting";

interface AppStudioServer {
  id: string;
  local: boolean;
  online: boolean;
}

export function createAppStudioSwitch(props: {
  server: () => AppStudioServer | undefined;
  calls: () => HostAppStudioCalls;
}) {
  const [turnedOff, setTurnedOff] = createSignal<ReadonlySet<string>>(new Set());

  function show(serverId: string, enabled: boolean) {
    if (untrack(turnedOff).has(serverId) !== enabled) return;
    setTurnedOff((current) => {
      const next = new Set(current);
      if (enabled) next.delete(serverId);
      else next.add(serverId);
      return next;
    });
  }

  createEffect(
    () => {
      const server = props.server();
      return server?.local ? server.id : undefined;
    },
    (serverId) => {
      if (serverId === undefined) return;
      let current = true;
      const read = () => {
        props
          .calls()
          .getAppStudio(serverId)
          .then(
            ({ enabled }) => {
              if (current) show(serverId, enabled);
            },
            () => undefined,
          );
      };
      read();
      window.addEventListener("focus", read);
      return () => {
        current = false;
        window.removeEventListener("focus", read);
      };
    },
  );
  createEffect(
    () => {
      const server = props.server();
      return server && !server.local && !server.online ? server.id : undefined;
    },
    (disconnected) => {
      if (disconnected !== undefined) show(disconnected, true);
    },
  );

  const setting: HostAppStudioCalls = {
    async getAppStudio(serverId) {
      const saved = await props.calls().getAppStudio(serverId);
      show(serverId, saved.enabled);
      return saved;
    },
    async setAppStudio(enabled, serverId) {
      const saved = await props.calls().setAppStudio(enabled, serverId);
      show(serverId, saved.enabled);
      return saved;
    },
  };

  return {
    on: (serverId = props.server()?.id) => serverId !== undefined && !turnedOff().has(serverId),
    setting,
  };
}
