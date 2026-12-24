export interface KnownAppsOnlyMcpServer {
  resource: string;
  issuer: string;
}

export const KNOWN_APPS_ONLY_MCP_SERVERS: readonly KnownAppsOnlyMcpServer[] = [
  { resource: "https://mcp.godaddy.com", issuer: "https://oauth.api.godaddy.com" },
  { resource: "https://mcp.xero.com/mcp", issuer: "https://mcp.xero.com/" },
];

function addressWithoutQuery(address: string): string | null {
  try {
    const url = new URL(address.trim());
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

export function isKnownAppsOnlyMcpUrl(address: string): boolean {
  const asked = addressWithoutQuery(address);
  return asked !== null && KNOWN_APPS_ONLY_MCP_SERVERS.some((server) => addressWithoutQuery(server.resource) === asked);
}
