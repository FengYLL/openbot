import { withOpenBotSource } from "@openbot/contracts/ipc";
import { createShortcutPreference } from "./send-shortcut-preference";

const preference = createShortcutPreference<boolean>(
  "openbot:link-source",
  (stored) => stored !== "false",
  (shown) => String(shown),
);

export const linkSourceShown = preference.mode;
export const setLinkSourceShown = preference.save;

export function chatLinkAddress(url: string): string {
  return linkSourceShown() ? withOpenBotSource(url) : url;
}
