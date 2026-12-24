import { type AppStudioSetting, DEFAULT_APP_STUDIO } from "@openbot/contracts/ipc";
import { isBoolean, isDynamicRecord } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import { PreferenceStore } from "./preference-file";

type AppStudioPreferenceStore = PreferenceStore<AppStudioSetting>;

export function createAppStudioPreferenceStore(path: string): AppStudioPreferenceStore {
  return new PreferenceStore({
    path,
    defaultValue: DEFAULT_APP_STUDIO,
    decode: (parsed) =>
      isDynamicRecord(parsed) && parsed.version === 1 && isBoolean(parsed.enabled) ? { enabled: parsed.enabled } : null,
  });
}

export type AppStudioControl = ReturnType<typeof appStudioControl>;

export function appStudioControl(store: AppStudioPreferenceStore) {
  return {
    get: () => store.get(),
    set: Effect.fn("AppStudio.set")(function* (enabled: boolean) {
      return yield* store.set({ enabled });
    }),
  };
}
