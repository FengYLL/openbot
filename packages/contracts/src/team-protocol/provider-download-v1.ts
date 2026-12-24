import { adminRoute, count, empty, fields, identifier, type OptionalRouteCodec } from "./admin-wire";

export const PROVIDER_DOWNLOAD_CAPABILITY = "provider-download-v1";

export const PROVIDER_DOWNLOAD_ROUTES = {
  measure: "/v1/admin/provider-downloads/measure",
  remove: "/v1/admin/provider-downloads/remove",
} as const;

const target = fields({ provider: identifier });

export const PROVIDER_DOWNLOAD_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [PROVIDER_DOWNLOAD_ROUTES.measure, adminRoute(target, fields({ bytes: count, versions: count }))],
  [PROVIDER_DOWNLOAD_ROUTES.remove, adminRoute(target, empty)],
]);
