import { type OAuthMetadata, OAuthMetadataSchema } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";

const LAST_ISSUER_METADATA_PATH = "/.well-known/openid-configuration";
const HOST_METADATA_PATH = "/.well-known/oauth-authorization-server";

export function withHostSignInMetadata(fetch: FetchLike, resource: string): FetchLike {
  const host = new URL(resource).origin;
  return async (input, init) => {
    const response = await fetch(input, init);
    const issuer = (init?.method ?? "GET") === "GET" ? issuerOfLastMetadataAddress(String(input)) : null;
    if (issuer === null || issuer === host || !hasNoMetadata(response.status)) return response;
    const metadata = await readMetadata(fetch, `${host}${HOST_METADATA_PATH}`, init);
    if (!metadata || !describesIssuer(metadata, issuer)) return response;
    await response.body?.cancel();
    return Response.json(metadata);
  };
}

function issuerOfLastMetadataAddress(address: string): string | null {
  return address.endsWith(LAST_ISSUER_METADATA_PATH) ? address.slice(0, -LAST_ISSUER_METADATA_PATH.length) : null;
}

function hasNoMetadata(status: number): boolean {
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

async function readMetadata(
  fetch: FetchLike,
  address: string,
  init: RequestInit | undefined,
): Promise<OAuthMetadata | null> {
  try {
    const response = await fetch(address, init);
    if (response.ok) return OAuthMetadataSchema.parse(await response.json());
    await response.body?.cancel();
    return null;
  } catch {
    return null;
  }
}

function describesIssuer(metadata: OAuthMetadata, issuer: string): boolean {
  if (metadata.issuer.replace(/\/$/u, "") !== issuer) return false;
  const { origin } = new URL(issuer);
  return [
    metadata.authorization_endpoint,
    metadata.token_endpoint,
    metadata.registration_endpoint,
    metadata.revocation_endpoint,
  ].every((endpoint) => endpoint === undefined || URL.parse(endpoint)?.origin === origin);
}
