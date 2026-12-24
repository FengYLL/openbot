import type { OpenBotDesktopApi } from "@openbot/contracts/ipc";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle, Switch } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { Show } from "solid-js";
import { createHostSetting } from "../settings/host-setting-state";

export type HostAppStudioCalls = Pick<OpenBotDesktopApi["hostAdmin"], "getAppStudio" | "setAppStudio">;

export interface ServerAppStudioOptions {
  calls?: HostAppStudioCalls;
}

export function ServerAppStudioSetting(props: ServerAppStudioOptions & { serverId: string; disabled: boolean }) {
  const { t } = useText();
  const calls = (): HostAppStudioCalls => props.calls ?? window.openbot.hostAdmin;
  const setting = createHostSetting<boolean, boolean>({
    serverId: () => props.serverId,
    status: () => null,
    read: async (serverId) => (await calls().getAppStudio(serverId)).enabled,
    save: async (enabled, serverId) => (await calls().setAppStudio(enabled, serverId)).enabled,
    loadFailed: () => t("server.settings.appStudioLoadFailed"),
  });
  return (
    <Item>
      <ItemContent>
        <ItemTitle id="server-settings-app-studio-label">{t("server.settings.appStudio")}</ItemTitle>
        <ItemDescription>{setting.state.error ?? t("server.settings.appStudioDescription")}</ItemDescription>
      </ItemContent>
      <Show when={setting.state.value !== null}>
        <ItemActions>
          <Switch
            checked={setting.state.value === true}
            disabled={props.disabled || setting.state.pending}
            aria-busy={setting.state.pending ? "true" : "false"}
            aria-labelledby="server-settings-app-studio-label"
            onChange={(enabled: boolean) => void setting.choose(enabled)}
          />
        </ItemActions>
      </Show>
    </Item>
  );
}
