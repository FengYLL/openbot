import type { Plugin, PreviewServer, ViteDevServer } from "vite";

const DEFAULT_IDLE_MINUTES = 30;
const CHECKS_PER_IDLE_PERIOD = 10;

export function stopWhenIdle(): Plugin {
  const idleMs = readIdleMinutes(process.env.OPENBOT_STORYBOOK_IDLE_MINUTES) * 60_000;
  return {
    name: "openbot-storybook-idle-stop",
    apply: "serve",
    configureServer(server) {
      stopUnusedServer(server, idleMs, "bun run storybook", () => server.ws.clients.size > 0);
    },
    configurePreviewServer(server) {
      stopUnusedServer(server, idleMs, "bun run storybook:static", () => false);
    },
  };
}

function stopUnusedServer(
  server: ViteDevServer | PreviewServer,
  idleMs: number,
  startCommand: string,
  hasOpenPage: () => boolean,
): void {
  if (idleMs === 0) return;
  let lastUsedAt = performance.now();
  server.middlewares.use((_request, _response, next) => {
    lastUsedAt = performance.now();
    next();
  });
  setInterval(() => {
    if (hasOpenPage()) lastUsedAt = performance.now();
    if (performance.now() - lastUsedAt < idleMs) return;
    server.config.logger.info(
      `Storybook stopped: no use for ${idleMs / 60_000} minutes. Start it again with ${startCommand}. ` +
        "OPENBOT_STORYBOOK_IDLE_MINUTES=0 keeps it running.",
    );
    process.exit(0);
  }, idleMs / CHECKS_PER_IDLE_PERIOD).unref();
}

function readIdleMinutes(value: string | undefined): number {
  if (value === undefined || value.trim() === "") return DEFAULT_IDLE_MINUTES;
  const minutes = Number(value);
  if (!Number.isFinite(minutes) || minutes < 0) {
    throw new Error("OPENBOT_STORYBOOK_IDLE_MINUTES must be 0 or more.");
  }
  return minutes;
}
