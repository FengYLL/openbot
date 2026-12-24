import { isBoolean, isDynamicRecord } from "./runtime-values";

export interface AppStudioSetting {
  enabled: boolean;
}

export const DEFAULT_APP_STUDIO: AppStudioSetting = { enabled: true };

export function decodeAppStudioSetting(value: unknown): AppStudioSetting {
  if (!isDynamicRecord(value) || !isBoolean(value.enabled)) throw new Error("Invalid App Studio setting.");
  return { enabled: value.enabled };
}
