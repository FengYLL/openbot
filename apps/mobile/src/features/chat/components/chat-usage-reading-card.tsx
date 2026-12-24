import type { AccountUsage } from "@openbot/contracts/ipc";
import { planLimitRows } from "@openbot/team-client/plan-limits";
import { Typography } from "heroui-native";
import { useMemo } from "react";
import { View } from "react-native";
import { PlanLimitDetails } from "@/features/servers/components/plan-limits-summary";
import { usePlanLimits } from "@/features/servers/model/plan-limits";
import { useText } from "@/shared/lib/text";
import { useChatCardSurface } from "./chat-bubble-fill";

export function ChatUsageReadingCard({ serverId, usage }: { serverId: string; usage: AccountUsage }) {
  const { t } = useText();
  const card = useChatCardSurface();
  const { accounts } = usePlanLimits(serverId, { poll: false });
  const rows = useMemo(() => planLimitRows(usage), [usage]);
  return (
    <View className={`w-full max-w-[92%] gap-4 self-start rounded-[20px] ${card.fillClass} p-4`} style={card.style}>
      <Typography weight="medium">{t("mobile.server.planLimits.title")}</Typography>
      {rows.map((row) => (
        <PlanLimitDetails key={`${row.provider}-${row.accountId ?? ""}`} row={row} accounts={accounts} />
      ))}
    </View>
  );
}
