import { type AccountUsage, isAccountUsage } from "./ipc-agent-status";
import type { ConversationMessage } from "./ipc-conversation-messages";

export const USAGE_READING_ITEM_TYPE = "usage-reading";

export function usageReadingText(usage: AccountUsage): string {
  return JSON.stringify({ limits: usage.limits });
}

export function usageReadingEvent(message: ConversationMessage): AccountUsage | null {
  if (message.author !== "system" || message.source !== "system" || message.status !== "completed") return null;
  if (message.itemType !== USAGE_READING_ITEM_TYPE) return null;
  try {
    const usage = JSON.parse(message.text);
    return isAccountUsage(usage) ? usage : null;
  } catch {
    return null;
  }
}
