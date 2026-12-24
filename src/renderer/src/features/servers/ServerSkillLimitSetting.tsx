import type { HostAgentSkillLimit, OpenBotDesktopApi } from "@openbot/contracts/ipc";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { Show } from "solid-js";
import { defineServerSettingStore, type RunServerSettingAction } from "./server-setting-store";

export type HostSkillLimitCalls = Pick<OpenBotDesktopApi["hostAdmin"], "getAgentSkillLimit" | "setAgentSkillLimit">;

export interface ServerSkillLimitOptions {
  calls?: HostSkillLimitCalls;
}

const createSetting = defineServerSettingStore<HostAgentSkillLimit>();

export function ServerSkillLimitSetting(
  props: ServerSkillLimitOptions & {
    serverId: string;
    disabled: boolean;
    menuMount: HTMLElement | undefined;
    run: RunServerSettingAction;
  },
) {
  const { t } = useText();
  const calls = (): HostSkillLimitCalls => props.calls ?? window.openbot.hostAdmin;
  const { settings, loadError, save } = createSetting({
    serverId: () => props.serverId,
    read: (serverId) => calls().getAgentSkillLimit(serverId),
    loadFailed: () => t("server.settings.skillLimitLoadFailed"),
    run: (key, action) => props.run(key, action),
  });

  function choose(limit: number | null): void {
    const current = settings();
    if (limit === null || !current || limit === current.limit) return;
    save("skillLimit", (serverId) => calls().setAgentSkillLimit(limit, serverId));
  }

  return (
    <Item>
      <ItemContent>
        <ItemTitle id="server-settings-skill-limit-label">{t("server.settings.skillLimit")}</ItemTitle>
        <ItemDescription>{loadError() ?? t("server.settings.skillLimitDescription")}</ItemDescription>
      </ItemContent>
      <Show when={settings()}>
        {(current) => (
          <ItemActions>
            <Select<number>
              class="settings-modal-select"
              options={
                current().choices.includes(current().limit)
                  ? current().choices
                  : [current().limit, ...current().choices]
              }
              value={current().limit}
              disabled={props.disabled}
              placement="bottom-end"
              onChange={choose}
              itemComponent={(item) => <SelectItem item={item.item}>{String(item.item.rawValue)}</SelectItem>}
            >
              <SelectTrigger size="sm" aria-labelledby="server-settings-skill-limit-label">
                <SelectValue<number>>{(state) => String(state.selectedOption() ?? "")}</SelectValue>
              </SelectTrigger>
              <SelectContent mount={props.menuMount} />
            </Select>
          </ItemActions>
        )}
      </Show>
    </Item>
  );
}
