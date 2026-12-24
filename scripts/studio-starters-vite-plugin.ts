import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin } from "vite";

const STARTER_FOLDER = "studio-starters";

export function studioStarterPages(projectRoot: string): Plugin {
  const folder = resolve(projectRoot, "src/backend/agent", STARTER_FOLDER);
  const pages = readdirSync(folder).filter((name) => name.endsWith(".html"));
  return {
    name: "openbot-studio-starter-pages",
    buildStart() {
      for (const page of pages) this.addWatchFile(resolve(folder, page));
    },
    generateBundle() {
      for (const page of pages)
        this.emitFile({
          type: "asset",
          fileName: `${STARTER_FOLDER}/${page}`,
          source: readFileSync(resolve(folder, page), "utf8"),
        });
    },
  };
}
