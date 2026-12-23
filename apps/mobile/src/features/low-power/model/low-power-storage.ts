import * as SecureStore from "expo-secure-store";
import { storedFields } from "@/features/settings/model/stored-fields";
import { writesInOrder } from "@/shared/lib/writes-in-order";
import {
  DEFAULT_LOW_POWER_SETTINGS,
  LOW_POWER_PARTS,
  LOW_POWER_START_LEVELS,
  type LowPowerSettings,
  restoreLowPowerSettings,
  useLowPowerMode,
} from "./low-power-mode";

const key = "openbot.mobile.low-power.v1";
const write = writesInOrder(key);

function flag(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function decodeLowPowerSettings(stored: string | null): LowPowerSettings {
  const fields = storedFields(stored) ?? new Map<string, unknown>();
  const defaults = DEFAULT_LOW_POWER_SETTINGS;
  const parts = { ...defaults.parts };
  const fullPowerSince = fields.get("fullPowerSince");
  for (const part of LOW_POWER_PARTS) parts[part] = flag(fields.get(part), parts[part]);
  return {
    auto: flag(fields.get("auto"), defaults.auto),
    startLevel: LOW_POWER_START_LEVELS.find((level) => level === fields.get("startLevel")) ?? defaults.startLevel,
    parts,
    batteryLow: flag(fields.get("batteryLow"), false),
    fullPowerSince: typeof fullPowerSince === "number" ? fullPowerSince : null,
    noticeSeen: flag(fields.get("noticeSeen"), false),
  };
}

function storedValue(): string {
  const { auto, startLevel, parts, batteryLow, fullPowerSince, noticeSeen } = useLowPowerMode.getState();
  return JSON.stringify({ auto, startLevel, ...parts, batteryLow, fullPowerSince, noticeSeen });
}

export function saveLowPowerSettings(): Promise<void> {
  return write(storedValue);
}

export function loadLowPowerSettings(): void {
  if (useLowPowerMode.getState().ready) return;
  restoreLowPowerSettings(decodeLowPowerSettings(SecureStore.getItem(key)));
  saveLowPowerProgress();
}

function saveLowPowerProgress(): void {
  useLowPowerMode.subscribe((state, previous) => {
    if (
      state.batteryLow === previous.batteryLow &&
      state.fullPowerSince === previous.fullPowerSince &&
      state.noticeSeen === previous.noticeSeen
    )
      return;
    void saveLowPowerSettings().catch(() => undefined);
  });
}
