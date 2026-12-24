import {
  HOSTED_SITE_HOST_ID_HEADER,
  HOSTED_SITE_HOST_TOKEN_HEADER,
  HOSTED_SITE_RELEASE_ON_FAILURE_HEADER,
  HOSTED_SITE_UPLOAD_LIMITS,
} from "@openbot/contracts/hosted-sites";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { Schema } from "effect";
import { HOSTED_SITE_ACTIVATE_TIMEOUT_MS, HOSTED_SITE_FILE_TIMEOUT_MS } from "../hosted-site-service";
import { type LocalServerMarketplaceRequest, pickHeaders } from "../local-server-child";

const SITES_PATH = "/v1/sites/";
const SITE_PATH = /^\/v1\/sites\/[A-Za-z0-9_-]+$/u;
const UPLOAD_PATH = /^\/v1\/sites\/uploads\/([A-Za-z0-9_-]+)\/(file|activate)$/u;
const FILE_BASE64_LENGTH = Math.ceil(HOSTED_SITE_UPLOAD_LIMITS.fileBytes / 3) * 4;

const decodeSiteUpload = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      title: Schema.String,
      description: Schema.String,
      framework: Schema.Literals(["vanilla", "astro"]),
      spaFallback: Schema.optional(Schema.Boolean),
      siteId: Schema.NullOr(Schema.String),
      files: Schema.Array(Schema.Struct({ path: Schema.String, size: Schema.Number, mimeType: Schema.String })),
    }),
  ),
);

export interface LocalServerSiteRequest {
  path: string;
  init: RequestInit;
  timeoutMs?: number;
  startsUpload: boolean;
}

export function isLocalServerSiteUrl(url: URL): boolean {
  return url.pathname.startsWith(SITES_PATH);
}

export function startedSiteUpload(value: unknown): string | null {
  return isDynamicRecord(value) && isString(value.uploadId) ? value.uploadId : null;
}

function siteRequest(
  request: LocalServerMarketplaceRequest,
  url: URL,
  server: { hostId: string; machineToken: string },
  uploads: ReadonlySet<string>,
): LocalServerSiteRequest | null {
  if (request.download) return null;
  const { method, body, bytes } = request;
  const serverHeaders = {
    [HOSTED_SITE_HOST_ID_HEADER]: server.hostId,
    [HOSTED_SITE_HOST_TOKEN_HEADER]: server.machineToken,
  };
  const upload = UPLOAD_PATH.exec(url.pathname);
  if (upload?.[1]) {
    if (!uploads.has(upload[1]) || body !== undefined) return null;
    if (upload[2] === "activate")
      return method === "POST" && url.search === "" && bytes === undefined
        ? {
            path: url.pathname,
            init: {
              method,
              headers: pickHeaders(request.headers, ["Idempotency-Key", HOSTED_SITE_RELEASE_ON_FAILURE_HEADER]),
            },
            timeoutMs: HOSTED_SITE_ACTIVATE_TIMEOUT_MS,
            startsUpload: false,
          }
        : null;
    const path = url.searchParams.get("path");
    if (method !== "PUT" || !path || url.searchParams.size !== 1) return null;
    if (bytes === undefined || bytes.length > FILE_BASE64_LENGTH) return null;
    const file = new Uint8Array(Buffer.from(bytes, "base64"));
    if (file.byteLength > HOSTED_SITE_UPLOAD_LIMITS.fileBytes) return null;
    return {
      path: `${url.pathname}?path=${encodeURIComponent(path)}`,
      init: {
        method,
        headers: pickHeaders(request.headers, ["Content-Type", HOSTED_SITE_RELEASE_ON_FAILURE_HEADER]),
        body: file,
      },
      timeoutMs: HOSTED_SITE_FILE_TIMEOUT_MS,
      startsUpload: false,
    };
  }
  if (url.search !== "" || bytes !== undefined) return null;
  if (url.pathname === SITES_PATH && method === "POST")
    return {
      path: SITES_PATH,
      init: {
        method,
        headers: {
          "Content-Type": "application/json",
          ...pickHeaders(request.headers, ["Idempotency-Key"]),
          ...serverHeaders,
        },
        body: JSON.stringify(decodeSiteUpload(body)),
      },
      startsUpload: true,
    };
  if (body !== undefined) return null;
  if (url.pathname === SITES_PATH && method === "GET")
    return { path: SITES_PATH, init: { method, headers: serverHeaders }, startsUpload: false };
  if (method === "DELETE" && SITE_PATH.test(url.pathname))
    return {
      path: url.pathname,
      init: { method, headers: { ...pickHeaders(request.headers, ["Idempotency-Key"]), ...serverHeaders } },
      startsUpload: false,
    };
  return null;
}

export function allowedSiteRequest(
  request: LocalServerMarketplaceRequest,
  url: URL,
  server: { hostId: string; machineToken: string },
  uploads: ReadonlySet<string>,
): LocalServerSiteRequest | null {
  try {
    return siteRequest(request, url, server, uploads);
  } catch {
    return null;
  }
}
