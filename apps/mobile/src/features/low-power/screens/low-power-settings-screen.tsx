import { MOBILE_ATTACHMENT_BYTES } from "@openbot/team-client/remote-peer";
import { Typography } from "heroui-native";
import { useUniwind } from "uniwind";
import { fileLimitText } from "@/features/chat/model/large-files";
import {
  LOW_POWER_START_LEVELS,
  type LowPowerPart,
  type LowPowerStartLevel,
  setAutoLowPower,
  setLowPowerPart,
  setLowPowerStartLevel,
  useLowPowerMode,
} from "@/features/low-power/model/low-power-mode";
import { saveLowPowerSettings } from "@/features/low-power/model/low-power-storage";
import { SettingsContent, SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SettingsPicker, SettingsSwitch } from "@/features/settings/components/settings-controls";
import { useSaveFailure } from "@/shared/lib/save-failure";
import { useText } from "@/shared/lib/text";

export function LowPowerSettingsScreen() {
  const text = useText();
  const { t, format } = text;
  const dark = useUniwind().theme === "dark";
  const { ready, auto, startLevel, parts } = useLowPowerMode();
  const { failure, fail, clear } = useSaveFailure();
  function save(change: () => void) {
    clear();
    change();
    void saveLowPowerSettings().catch(fail);
  }
  const rows: { part: LowPowerPart; label: string; description: string }[] = [
    {
      part: "motion",
      label: t("mobile.settings.animations.title"),
      description: t("mobile.settings.lowPower.motionText"),
    },
    {
      part: "chats",
      label: t("mobile.settings.lowPower.chats"),
      description: t("mobile.settings.lowPower.chatsText"),
    },
    {
      part: "files",
      label: t("mobile.settings.lowPower.files"),
      description: t("mobile.settings.lowPower.filesText", { size: fileLimitText(text, MOBILE_ATTACHMENT_BYTES) }),
    },
    {
      part: "refresh",
      label: t("mobile.settings.lowPower.refresh"),
      description: t("mobile.settings.lowPower.refreshText"),
    },
    {
      part: "haptics",
      label: t("mobile.settings.feedback.replies"),
      description: t("mobile.settings.lowPower.hapticsText"),
    },
  ];
  return (
    <SettingsContent>
      <SettingsSection failure={failure} footer={t("mobile.settings.lowPower.autoFooter")}>
        <SettingsRow>
          <SettingsSwitch
            value={auto}
            disabled={!ready}
            label={t("mobile.settings.lowPower.auto")}
            dark={dark}
            onValueChange={(enabled) => save(() => setAutoLowPower(enabled))}
          />
        </SettingsRow>
        <SettingsRow
          trailing={
            <SettingsPicker<LowPowerStartLevel>
              value={startLevel}
              options={LOW_POWER_START_LEVELS.map((level) => ({ value: level, label: format.percent(level / 100) }))}
              enabled={ready && auto}
              dark={dark}
              label={t("mobile.settings.lowPower.startLevel")}
              onChange={(level) => save(() => setLowPowerStartLevel(level))}
            />
          }
        >
          <Typography.Paragraph>{t("mobile.settings.lowPower.startLevel")}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>
      <SettingsSection
        title={t("mobile.settings.lowPower.reduceTitle")}
        footer={t("mobile.settings.lowPower.unchangedFooter")}
      >
        {rows.map(({ part, label, description }) => (
          <SettingsRow key={part} description={description}>
            <SettingsSwitch
              value={parts[part]}
              disabled={!ready || !auto}
              label={label}
              dark={dark}
              onValueChange={(reduced) => save(() => setLowPowerPart(part, reduced))}
            />
          </SettingsRow>
        ))}
      </SettingsSection>
    </SettingsContent>
  );
}
