import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import type { Plugin } from "vite";

export function holdElectronUntilServicesReady(readyFile: string | undefined): Plugin {
  return {
    name: "openbot-hold-electron-until-services-ready",
    apply: "serve",
    configureServer(server) {
      if (!readyFile) return;
      const listen = server.listen.bind(server);
      server.listen = async (...options) => {
        const listening = await listen(...options);
        while (!existsSync(readyFile)) await delay(25);
        return listening;
      };
    },
  };
}
