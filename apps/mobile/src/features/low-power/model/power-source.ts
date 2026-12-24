import { requireOptionalNativeModule } from "expo";
import { AppState } from "react-native";
import { supportLog, supportLogValue } from "@/features/support/model/support-log";
import { DEFAULT_LOW_POWER_SETTINGS, readPower, restoreLowPowerSettings, useLowPowerMode } from "./low-power-mode";
import { loadLowPowerSettings } from "./low-power-storage";

const battery: typeof import("expo-battery") | null = requireOptionalNativeModule("ExpoBattery")
  ? require("expo-battery")
  : null;

export const lowPowerSupported = battery !== null;

let newestRead = 0;

async function refreshPower(): Promise<void> {
  if (!battery) return;
  newestRead += 1;
  const read = newestRead;
  const { batteryLevel, batteryState, lowPowerMode } = await battery.getPowerStateAsync();
  if (read !== newestRead) return;
  readPower({
    percent: batteryLevel < 0 ? null : Math.round(batteryLevel * 100),
    charging: batteryState !== battery.BatteryState.UNPLUGGED && batteryState !== battery.BatteryState.UNKNOWN,
    systemSaver: lowPowerMode,
  });
}

function refreshPowerSafely(): Promise<void> {
  return refreshPower().catch((error) =>
    supportLog.add("warn", "app", `Battery state not read: ${supportLogValue(error)}`),
  );
}

export async function lowPowerSkipsRefresh(): Promise<boolean> {
  if (!battery) return false;
  try {
    loadLowPowerSettings();
  } catch {
    return false;
  }
  await refreshPowerSafely();
  const { active, parts } = useLowPowerMode.getState();
  return active && parts.refresh;
}

let started = false;

export async function startLowPowerMode(): Promise<void> {
  if (!battery || started) return;
  started = true;
  try {
    loadLowPowerSettings();
  } catch (error) {
    supportLog.add("warn", "app", `Low power settings not read: ${supportLogValue(error)}`);
    restoreLowPowerSettings(DEFAULT_LOW_POWER_SETTINGS);
  }
  useLowPowerMode.subscribe((state, previous) => {
    if (state.active !== previous.active)
      supportLog.add("info", "app", `Low power mode ${state.active ? "on" : "off"}, battery ${state.power?.percent}%`);
  });
  const changed = () => void refreshPowerSafely();
  battery.addBatteryLevelListener(changed);
  battery.addBatteryStateListener(changed);
  battery.addLowPowerModeListener(changed);
  AppState.addEventListener("change", (state) => {
    if (state === "active") changed();
  });
  await refreshPowerSafely();
}
