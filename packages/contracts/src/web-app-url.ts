import { OPENBOT_AGENT_TEMPLATE_ORIGIN } from "./agent-template-links";

export const WEB_APP_PATH = "/app";

function isWebAppOrigin(url: URL): boolean {
  if (url.protocol === "https:") return url.origin === OPENBOT_AGENT_TEMPLATE_ORIGIN;
  return url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
}

export function parseWebAppUrl(value: string): URL | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  return isWebAppOrigin(url) && url.pathname === WEB_APP_PATH && url.username === "" && url.password === ""
    ? url
    : null;
}
