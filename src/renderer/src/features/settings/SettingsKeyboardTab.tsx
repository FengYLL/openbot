import { KeyboardShortcutsSettings } from "@openbot/ui/features/settings/KeyboardShortcutsSettings";
import type { JSX } from "@solidjs/web";
import { resetKeyboardShortcuts, screenShortcut, selectionShortcut } from "../../global-shortcut-preference";
import { setShortcut, shortcutEnvironment, useShortcutOverrides } from "../../keyboard-shortcut-preference";

export function SettingsKeyboardTab(): JSX.Element {
  const overrides = useShortcutOverrides();
  const environment = shortcutEnvironment();
  return (
    <KeyboardShortcutsSettings
      environment={environment}
      overrides={overrides()}
      screenAsk={screenShortcut.settings()}
      readSelection={selectionShortcut.settings()}
      onChange={(command, key) => {
        if (command === "askScreen") screenShortcut.change(key);
        else if (command === "readSelection") selectionShortcut.change(key);
        else setShortcut(command, key);
      }}
      onResetAll={resetKeyboardShortcuts}
    />
  );
}
