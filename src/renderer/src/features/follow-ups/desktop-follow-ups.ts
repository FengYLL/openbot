import { useText } from "@openbot/ui/text";
import { onSettled } from "solid-js";
import { useAuth } from "../account/account-context";
import { serverHasAssistance, serverHasFollowUpControls, serverHasFollowUps } from "../servers/server-capabilities";
import { useServerSelection } from "../servers/server-selection";
import { useServerSwitch } from "../servers/server-switch";
import { useServers } from "../servers/servers-context";
import { useSettings } from "../settings/settings-context";
import { useWindowPage } from "../window/window-page-context";
import { createFollowUps } from "./FollowUps";

export function createDesktopFollowUps() {
  const { activeServer, servers } = useServers();
  const auth = useAuth();
  const { t } = useText();
  const windowPage = useWindowPage();
  const { setPendingMessageSelection } = useServerSwitch();
  const { selectServer } = useServerSelection();
  const settings = useSettings();
  async function showServer(serverId: string) {
    if (activeServer()?.id !== serverId && !(await selectServer(serverId, false)))
      throw new Error(t("error.agent.followUpsRead"));
  }
  const followUps = createFollowUps({
    servers,
    supported: serverHasFollowUps,
    hasAssistance: serverHasAssistance,
    assistance: (id, change) =>
      change
        ? window.openbot.agent.changeProactiveAssistance(change, id)
        : window.openbot.agent.proactiveAssistance(id),
    hasControls: serverHasFollowUpControls,
    controls: (id, change) =>
      change ? window.openbot.agent.changeFollowUpControls(change, id) : window.openbot.agent.followUpControls(id),
    activeServerId: () => activeServer()?.id,
    account: () => auth.signedInAccount() ?? null,
    save: auth.setFollowUpPreferences,
    syncPreferences: async (id, preferences) => {
      await window.openbot.agent.followUpStatus(preferences, id);
    },
    server: (id, change) => window.openbot.agent.followUpServer(change, id),
    request: (id, change) =>
      change ? window.openbot.agent.changeFollowUps(change, id) : window.openbot.agent.followUps(id),
    subscribe: (listener) =>
      window.openbot.agent.onScopedEvent(({ serverId, event }) => {
        if (event.type === "follow-ups-changed") listener(serverId, event);
        if (event.type === "agent-access-changed") listener(serverId);
        if (event.type === "agents-changed") listener(serverId, event.type);
      }),
    openMessage: async (serverId, agentId, messageId) => {
      const accountId = auth.signedInAccount()?.id ?? null;
      await showServer(serverId);
      if (activeServer()?.id !== serverId || accountId !== (auth.signedInAccount()?.id ?? null))
        throw new Error(t("error.agent.followUpsRead"));
      windowPage.showAgents();
      setPendingMessageSelection({ serverId, accountId, agentId, messageId });
    },
    openApps: async (serverId) => {
      await showServer(serverId);
      settings.setSkillsMarketplaceOpen(true);
    },
    openSettings: () => settings.openAppSettings(null, "proactivity"),
  });
  onSettled(() => window.openbot.notifications.onFollowUpsOpened(({ serverId }) => followUps.openAlert(serverId)));
  onSettled(() => window.openbot.notifications.onFollowUpsNotice(({ serverId }) => followUps.notice(serverId)));
  return followUps;
}
