import type { AppStudioSetting } from "../ipc-app-studio";
import { isBoolean, isDynamicRecord } from "../runtime-values";
import { adminRoute, boolean, empty, fields, type OptionalRouteCodec } from "./admin-wire";

export const APP_STUDIO_SETTING_CAPABILITY = "app-studio-setting-v1";

export const APP_STUDIO_SETTING_ROUTES = {
  settings: "/v1/admin/host/app-studio",
  update: "/v1/admin/host/app-studio/update",
} as const;

const snapshot = fields({ enabled: boolean });

export const APP_STUDIO_SETTING_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [APP_STUDIO_SETTING_ROUTES.settings, adminRoute(empty, snapshot)],
  [APP_STUDIO_SETTING_ROUTES.update, adminRoute(snapshot, snapshot)],
]);

export function decodeAppStudioResponse(value: unknown): AppStudioSetting {
  if (!isDynamicRecord(value) || !isBoolean(value.enabled)) throw new Error("Invalid App Studio setting.");
  return { enabled: value.enabled };
}
