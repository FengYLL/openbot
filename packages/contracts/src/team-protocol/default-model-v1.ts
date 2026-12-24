import { isString } from "../runtime-values";
import { type AdminDecoder, adminRoute, empty, fields, nullable, type OptionalRouteCodec, string } from "./admin-wire";
import { OPEN_PROVIDER_ID } from "./provider-aware-codec";

export const DEFAULT_MODEL_CAPABILITY = "default-model-v1";

export const DEFAULT_MODEL_ROUTES = {
  settings: "/v1/default-model",
  update: "/v1/admin/host/default-model/update",
} as const;

const providerId: AdminDecoder = (value) => {
  if (!isString(value) || !OPEN_PROVIDER_ID.test(value)) throw new Error("Invalid default provider.");
  return value;
};
const choice = { model: nullable(string(160)), effort: nullable(string(32)) };
const snapshot = fields({ provider: nullable(providerId), ...choice });

export const DEFAULT_MODEL_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [DEFAULT_MODEL_ROUTES.settings, adminRoute(empty, snapshot)],
  [DEFAULT_MODEL_ROUTES.update, adminRoute(fields({ provider: providerId, ...choice }), snapshot)],
]);
