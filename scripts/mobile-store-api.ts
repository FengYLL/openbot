import { createSign, sign } from "node:crypto";
import { type DynamicRecord, isDynamicRecord, isString } from "@openbot/contracts/runtime-values";

export const MOBILE_APP_ID = "run.openbot.mobile";
const APPLE_API = "https://api.appstoreconnect.apple.com";
const GOOGLE_API = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications";
const GOOGLE_SCOPE = "https://www.googleapis.com/auth/androidpublisher";
const REQUEST_TIMEOUT_MS = 30_000;
const APPLE_TOKEN_SECONDS = 600;
const GOOGLE_TOKEN_SECONDS = 1_200;

export class StoreApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set.`);
  return value;
}

const encoded = (value: Record<string, string | number>) => Buffer.from(JSON.stringify(value)).toString("base64url");
const seconds = () => Math.floor(Date.now() / 1000);

const records = (value: unknown): DynamicRecord[] => (Array.isArray(value) ? value.filter(isDynamicRecord) : []);

function errorText(body: unknown): string {
  if (!isDynamicRecord(body)) return "no details";
  const [apple] = records(body.errors);
  if (apple) return [apple.code, apple.title, apple.detail].filter(isString).join(": ");
  if (isDynamicRecord(body.error) && isString(body.error.message)) return body.error.message;
  return isString(body.error) ? body.error : "no details";
}

async function requestJson(name: string, url: string, init: RequestInit): Promise<DynamicRecord> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  const text = await response.text();
  let body: unknown = {};
  try {
    body = text === "" ? {} : JSON.parse(text);
  } catch {
    body = {};
  }
  if (!response.ok) throw new StoreApiError(response.status, `${name} answered ${response.status}: ${errorText(body)}`);
  return isDynamicRecord(body) ? body : {};
}

function appleToken(): string {
  const issuedAt = seconds();
  const content = [
    encoded({ alg: "ES256", kid: requiredEnv("ASC_KEY_ID"), typ: "JWT" }),
    encoded({
      iss: requiredEnv("ASC_ISSUER_ID"),
      iat: issuedAt,
      exp: issuedAt + APPLE_TOKEN_SECONDS,
      aud: "appstoreconnect-v1",
    }),
  ].join(".");
  const signature = sign("sha256", Buffer.from(content), {
    key: requiredEnv("ASC_PRIVATE_KEY"),
    dsaEncoding: "ieee-p1363",
  });
  return `${content}.${signature.toString("base64url")}`;
}

function appleGet(path: string, query: Record<string, string>): Promise<DynamicRecord> {
  return requestJson("App Store Connect", `${APPLE_API}${path}?${new URLSearchParams(query)}`, {
    headers: { Authorization: `Bearer ${appleToken()}` },
  });
}

export async function appleAppId(): Promise<string> {
  const { data } = await appleGet("/v1/apps", { "filter[bundleId]": MOBILE_APP_ID, "fields[apps]": "bundleId" });
  const app = records(data).find(
    (entry) => isDynamicRecord(entry.attributes) && entry.attributes.bundleId === MOBILE_APP_ID,
  );
  if (!app || !isString(app.id)) throw new Error(`The App Store Connect key does not see ${MOBILE_APP_ID}.`);
  return app.id;
}

export async function testFlightState(appId: string, version: string, build: string): Promise<string | null> {
  const { data } = await appleGet("/v1/builds", {
    "filter[app]": appId,
    "filter[version]": build,
    "filter[preReleaseVersion.version]": version,
    "fields[builds]": "processingState,version",
    limit: "1",
  });
  const [entry] = records(data);
  return entry && isDynamicRecord(entry.attributes) && isString(entry.attributes.processingState)
    ? entry.attributes.processingState
    : null;
}

async function googleToken(): Promise<string> {
  const account = JSON.parse(requiredEnv("GOOGLE_PLAY_SERVICE_ACCOUNT_KEY"));
  if (!isDynamicRecord(account) || !isString(account.client_email) || !isString(account.private_key)) {
    throw new Error("GOOGLE_PLAY_SERVICE_ACCOUNT_KEY is not a service account key.");
  }
  const audience = "https://oauth2.googleapis.com/token";
  const issuedAt = seconds();
  const content = [
    encoded({ alg: "RS256", typ: "JWT" }),
    encoded({
      iss: account.client_email,
      scope: GOOGLE_SCOPE,
      aud: audience,
      iat: issuedAt,
      exp: issuedAt + GOOGLE_TOKEN_SECONDS,
    }),
  ].join(".");
  const signature = createSign("RSA-SHA256").update(content).sign(account.private_key, "base64url");
  const body = await requestJson("Google sign-in", audience, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${content}.${signature}`,
    }),
  });
  if (!isString(body.access_token)) throw new Error("Google sign-in gave no access token.");
  return body.access_token;
}

export interface PlayRelease {
  status: string;
  versionCodes: string[];
}

export async function playTracks(): Promise<Map<string, PlayRelease[]>> {
  const headers = { Authorization: `Bearer ${await googleToken()}` };
  const edits = `${GOOGLE_API}/${MOBILE_APP_ID}/edits`;
  const edit = await requestJson("Google Play", edits, { method: "POST", headers });
  if (!isString(edit.id)) throw new Error("Google Play gave no edit ID.");
  try {
    const { tracks } = await requestJson("Google Play", `${edits}/${edit.id}/tracks`, { headers });
    return new Map(
      records(tracks).flatMap((track) =>
        isString(track.track)
          ? [
              [
                track.track,
                records(track.releases).map((release) => ({
                  status: isString(release.status) ? release.status : "unknown",
                  versionCodes: Array.isArray(release.versionCodes) ? release.versionCodes.map(String) : [],
                })),
              ] as const,
            ]
          : [],
      ),
    );
  } finally {
    await requestJson("Google Play", `${edits}/${edit.id}`, { method: "DELETE", headers }).catch(() => undefined);
  }
}
