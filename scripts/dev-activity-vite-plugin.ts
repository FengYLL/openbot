import type { Plugin } from "vite";
import { markDevActivity } from "./dev-automation/dev-activity-file";

const SHORTEST_INTERVAL_MS = 10_000;

export function markDevActivityOnEdit(activityFile: string | undefined): Plugin {
  return {
    name: "openbot-dev-activity",
    apply: "serve",
    configureServer(server) {
      if (!activityFile) return;
      let markedAt = Number.NEGATIVE_INFINITY;
      server.watcher.on("all", () => {
        if (performance.now() - markedAt < SHORTEST_INTERVAL_MS) return;
        markedAt = performance.now();
        markDevActivity(activityFile);
      });
    },
  };
}
