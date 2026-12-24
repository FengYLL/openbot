import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import solidPlugin from "@solidjs/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import { normalizePath, type Plugin } from "vite";
import { languageCatalogsOnDisk } from "./packages/i18n/src/disk-catalogs-plugin";
import { lazyLanguageCatalogs } from "./packages/i18n/src/vite-plugin";
import { markDevActivityOnEdit } from "./scripts/dev-activity-vite-plugin";
import { holdElectronUntilServicesReady } from "./scripts/dev-services-ready-vite-plugin";
import { devWorktree } from "./scripts/dev-worktree-vite-plugin";
import { latin1Source } from "./scripts/latin1-source-vite-plugin";
import { studioStarterPages } from "./scripts/studio-starters-vite-plugin";
import { threeGameLibraryAsset } from "./scripts/three-game-library-vite-plugin";

const rendererPort = readRendererPort(process.env.OPENBOT_DEV_RENDERER_PORT);

delete process.env.MIMALLOC_PURGE_DELAY;
delete process.env.MIMALLOC_ALLOW_THP;

const UNBUNDLED_MAIN_PACKAGES = new Set([
  "@1password/sdk",
  "@anthropic-ai/claude-agent-sdk",
  "@betteroffice/xlsx",
  "@indutny/simple-windows-notifications",
  "@jitl/quickjs-wasmfile-release-sync",
  "@lydell/node-pty",
  "@norbert_bodziony/bloub",
  "@solidjs/web",
  "electron-updater",
  "koffi",
  "solid-js",
]);

const devWatch = { exclude: ["**/node_modules/**"] };

const benchBuild = process.env.OPENBOT_BENCH_BUILD === "1";
const perfProbesDefine = { __OPENBOT_PERF_PROBES__: JSON.stringify(benchBuild) };

const SIGNALS_CHUNK = "signals";

const benchRendererOutput = {
  manualChunks: (id: string) => (id.includes("/@solidjs/signals/") ? SIGNALS_CHUNK : undefined),
  chunkFileNames: (chunk: { name: string }) =>
    chunk.name === SIGNALS_CHUNK ? "assets/signals/dist/[name]-[hash].js" : "assets/[name]-[hash].js",
};

export default defineConfig({
  main: {
    define: perfProbesDefine,
    plugins: [
      benchBuildMarker(),
      threeGameLibraryAsset(resolve(".")),
      studioStarterPages(resolve(".")),
      pdfCMapFiles(),
      languageCatalogsOnDisk(),
      databaseHostImportsEffect(),
      latin1Source(),
      externalizeDepsPlugin({ exclude: bundledMainPackages() }),
    ],
    build: {
      watch: devWatch,
      rollupOptions: {
        external: ["jimp", "sharp", "audio-decode", "link-preview-js", "x11"],
        input: {
          start: resolve("src/main/start.ts"),
          index: resolve("src/main/index.ts"),
          "agent-database-host": resolve("src/backend/agent-data/agent-database-host.ts"),
          "voice-transcription-host": resolve("src/main/voice-transcription-host.ts"),
          "voice-speech-host": resolve("src/main/voice-speech-host.ts"),
          "process-launcher-host": resolve("src/main/process-launcher-host.ts"),
          "studio-history-worker": resolve("src/backend/agent/studio-history-worker.ts"),
          "usage-report-worker": resolve("src/backend/database/usage-report-worker.ts"),
          "conversation-search-worker": resolve("src/backend/database/conversation-search-worker.ts"),
          "main-stall-stack-worker": resolve("src/main/main-stall-stack-worker.ts"),
          "spreadsheet-cell-worker": resolve("src/main/spreadsheet-cell-worker.ts"),
          "pdf-text-worker": resolve("src/backend/agent/pdf-text-worker.ts"),
        },
        output: { charset: "ascii" },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: ["@openbot/contracts"] })],
    build: {
      watch: devWatch,
      rollupOptions: {
        input: {
          index: resolve("src/preload/index.ts"),
          teamWebrtc: resolve("src/preload/team-webrtc.ts"),
          browserPage: resolve("src/preload/browser-page.ts"),
          browserServiceWorker: resolve("src/preload/browser-service-worker.ts"),
        },
        output: {
          format: "cjs",
          entryFileNames: "[name].cjs",
        },
      },
    },
  },
  renderer: {
    define: perfProbesDefine,
    plugins: [
      solidPlugin({
        performanceTracks: false,
        observe: benchBuild,
        ...(benchBuild ? { solid: { sourceNames: { locations: true } } } : {}),
      }),
      tailwindcss({ optimize: false }),
      lazyLanguageCatalogs(),
      devWorktree(resolve(".")),
      markDevActivityOnEdit(process.env.OPENBOT_DEV_ACTIVITY_FILE),
      holdElectronUntilServicesReady(process.env.OPENBOT_DEV_SERVICES_READY_FILE),
    ],
    optimizeDeps: {
      exclude: ["@norbert_bodziony/bloub", "@norbert_bodziony/bloub/plush"],
    },
    resolve: {
      dedupe: ["solid-js", "@solidjs/web"],
    },
    server: {
      warmup: { clientFiles: ["./src/index.tsx"] },
      ...(rendererPort ? { port: rendererPort, strictPort: true } : {}),
    },
    build: {
      rollupOptions: {
        input: {
          index: resolve("src/renderer/index.html"),
          helper: resolve("src/renderer/helper.html"),
          browserPip: resolve("src/renderer/browser-pip.html"),
          browserPipControls: resolve("src/renderer/browser-pip-controls.html"),
          browserWindow: resolve("src/renderer/browser-window.html"),
          teamWebrtc: resolve("src/renderer/team-webrtc.html"),
          serverSetup: resolve("src/renderer/server-setup.html"),
        },
        ...(benchBuild ? { output: benchRendererOutput } : {}),
      },
      ...(benchBuild ? { minify: false } : {}),
    },
  },
});

function benchBuildMarker(): Plugin {
  return {
    name: "openbot-bench-build-marker",
    apply: "build",
    writeBundle(options) {
      if (!benchBuild || !options.dir) return;
      mkdirSync(options.dir, { recursive: true });
      writeFileSync(
        resolve(options.dir, "bench-build.json"),
        `${JSON.stringify({ perfProbes: true, solidObserve: true, builtAt: new Date().toISOString() })}\n`,
      );
    },
  };
}

function bundledMainPackages(): string[] {
  const { dependencies }: { dependencies: Record<string, string> } = JSON.parse(
    readFileSync(resolve("package.json"), "utf8"),
  );
  return Object.keys(dependencies).filter((name) => !UNBUNDLED_MAIN_PACKAGES.has(name));
}

function databaseHostImportsEffect(): Plugin {
  const host = normalizePath(resolve("src/backend/agent-data/agent-database-host.ts"));
  return {
    name: "openbot:database-host-imports-effect",
    enforce: "pre",
    resolveId: (source, importer) =>
      source === "effect" && importer !== undefined && normalizePath(importer) === host
        ? { id: source, external: true }
        : null,
  };
}

function pdfCMapFiles(): Plugin {
  const directory = resolve("node_modules/pdfjs-dist/cmaps");
  return {
    name: "openbot-pdf-cmap-files",
    apply: "build",
    generateBundle() {
      for (const name of readdirSync(directory))
        this.emitFile({
          type: "asset",
          fileName: `pdf-cmaps/${name}`,
          source: readFileSync(resolve(directory, name)),
        });
    },
  };
}

function readRendererPort(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1_024 || port > 65_535) {
    throw new Error("OPENBOT_DEV_RENDERER_PORT must be an integer from 1024 to 65535.");
  }
  return port;
}
