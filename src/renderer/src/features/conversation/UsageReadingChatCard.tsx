import type { AgentMessage, ChatActionMarkerModel } from "@openbot/ui/data";
import { UsageReadingCard } from "@openbot/ui/features/conversation/UsageReadingCard";
import { useConversationViewScope } from "./conversation-scope";

export function usageReadingMarker(marker: ChatActionMarkerModel) {
  return marker.kind === "usage-reading" ? marker : undefined;
}

export function useThreadUsageReadingCard() {
  const { props } = useConversationViewScope();
  return (message: AgentMessage) => {
    const marker = message.actionMarker && usageReadingMarker(message.actionMarker);
    return marker && <UsageReadingCard usage={marker.usage} providers={props.agentStatus.providers} />;
  };
}
