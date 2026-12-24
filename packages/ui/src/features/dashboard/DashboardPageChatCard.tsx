import type { DashboardPageEventAction } from "@openbot/contracts/ipc";
import type { AppTextKey } from "@openbot/i18n";
import { LayoutDashboard } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { UiBlockCard } from "../conversation/ui-blocks/UiBlockCard";

const SUBTITLES = {
  created: "chat.dashboardPage.created",
  updated: "chat.dashboardPage.updated",
  shown: "chat.dashboardPage.shown",
} as const satisfies Record<DashboardPageEventAction, AppTextKey>;

export interface DashboardPageChatCardProps {
  title: string;
  action: DashboardPageEventAction;
  onOpen?: ((trigger: HTMLElement) => void) | undefined;
}

export function DashboardPageChatCard(props: DashboardPageChatCardProps) {
  const { t } = useText();
  return (
    <UiBlockCard
      class="setting-link-card"
      status="pending"
      report
      icon={<LayoutDashboard aria-hidden="true" />}
      title={props.title}
      subtitle={t(SUBTITLES[props.action])}
      onOpen={props.onOpen}
    />
  );
}
