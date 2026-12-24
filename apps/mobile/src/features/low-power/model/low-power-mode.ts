import { create } from "zustand";

export const LOW_POWER_PARTS = ["motion", "chats", "files", "refresh", "haptics"] as const;
export type LowPowerPart = (typeof LOW_POWER_PARTS)[number];

export const LOW_POWER_START_LEVELS = [10, 15, 20, 30] as const;
export type LowPowerStartLevel = (typeof LOW_POWER_START_LEVELS)[number];

const RECOVERY_PERCENT = 5;
const FULL_POWER_MS = 12 * 60 * 60 * 1_000;

export interface PowerReading {
  percent: number | null;
  charging: boolean;
  systemSaver: boolean;
}

export type LowPowerNotice = "on" | "off";

export interface LowPowerSettings {
  auto: boolean;
  startLevel: LowPowerStartLevel;
  parts: Readonly<Record<LowPowerPart, boolean>>;
  batteryLow: boolean;
  fullPowerSince: number | null;
  noticeSeen: boolean;
}

interface LowPowerState extends LowPowerSettings {
  ready: boolean;
  power: PowerReading | null;
  active: boolean;
  notice: LowPowerNotice | null;
}

export const DEFAULT_LOW_POWER_SETTINGS: LowPowerSettings = {
  auto: true,
  startLevel: 15,
  parts: { motion: true, chats: true, files: true, refresh: true, haptics: true },
  batteryLow: false,
  fullPowerSince: null,
  noticeSeen: false,
};

export const useLowPowerMode = create<LowPowerState>(() => ({
  ...DEFAULT_LOW_POWER_SETTINGS,
  ready: false,
  power: null,
  active: false,
  notice: null,
}));

function batteryIsLow(power: PowerReading, startLevel: number, wasLow: boolean): boolean {
  if (power.charging || power.percent === null) return false;
  return power.percent <= startLevel || (wasLow && power.percent < startLevel + RECOVERY_PERCENT);
}

function fullPowerLasts(since: number | null): boolean {
  const age = since === null ? FULL_POWER_MS : Date.now() - since;
  return age >= 0 && age < FULL_POWER_MS;
}

function nextNotice(current: LowPowerState, active: boolean, byUser: boolean): LowPowerNotice | null {
  if (active === current.active) return current.notice;
  if (byUser) return null;
  if (active) return current.noticeSeen ? null : "on";
  return current.noticeSeen ? "off" : null;
}

function change(patch: Partial<LowPowerState>, byUser: boolean): void {
  useLowPowerMode.setState((current) => {
    const next = { ...current, ...patch };
    if (!next.ready || !next.power) return next;
    const batteryLow = batteryIsLow(next.power, next.startLevel, next.batteryLow);
    const needed = batteryLow || next.power.systemSaver;
    const fullPowerSince = needed && fullPowerLasts(next.fullPowerSince) ? next.fullPowerSince : null;
    const active = next.auto && needed && fullPowerSince === null;
    return {
      ...next,
      batteryLow,
      fullPowerSince,
      active,
      notice: nextNotice(current, active, byUser),
      noticeSeen: active && (next.noticeSeen || byUser),
    };
  });
}

export function restoreLowPowerSettings(settings: LowPowerSettings): void {
  change({ ...settings, ready: true }, false);
}

export function readPower(power: PowerReading): void {
  change({ power }, false);
}

export function setAutoLowPower(auto: boolean): void {
  change({ auto, fullPowerSince: null }, true);
}

export function setLowPowerStartLevel(startLevel: LowPowerStartLevel): void {
  change({ startLevel, batteryLow: false, fullPowerSince: null }, true);
}

export function setLowPowerPart(part: LowPowerPart, reduced: boolean): void {
  useLowPowerMode.setState(({ parts }) => ({ parts: { ...parts, [part]: reduced } }));
}

export function keepFullPower(): void {
  change({ fullPowerSince: Date.now() }, true);
}

export function lowPowerNoticeShown(): void {
  if (useLowPowerMode.getState().notice === "on") useLowPowerMode.setState({ noticeSeen: true });
}

export function closeLowPowerNotice(): void {
  useLowPowerMode.setState({ notice: null });
}

const reduces =
  (part: LowPowerPart) =>
  (state: LowPowerState): boolean =>
    state.active && state.parts[part];

export function useLowPowerReduces(part: LowPowerPart): boolean {
  return useLowPowerMode(reduces(part));
}

export function lowPowerReduces(part: LowPowerPart): boolean {
  return reduces(part)(useLowPowerMode.getState());
}
