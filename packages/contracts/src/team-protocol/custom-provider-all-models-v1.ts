import { customProviderModelSettingsCodecs } from "./custom-provider-model-settings-v1";

export const CUSTOM_PROVIDER_ALL_MODELS_CAPABILITY = "custom-provider-all-models-v1";

export const CUSTOM_PROVIDER_ALL_MODELS_ROUTES = {
  customList: "/v1/admin/providers/custom-all-models/list",
  customSave: "/v1/admin/providers/custom-all-models/save",
  customDelete: "/v1/admin/providers/custom-all-models/delete",
  customUpdate: "/v1/admin/providers/custom-all-models/update",
} as const;

export const CUSTOM_PROVIDER_ALL_MODELS_CODECS = customProviderModelSettingsCodecs(
  CUSTOM_PROVIDER_ALL_MODELS_ROUTES,
  1_024,
);
