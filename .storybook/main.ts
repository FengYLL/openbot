import { resolve } from "node:path";
import solidPlugin from "@solidjs/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import type { StorybookConfig } from "storybook-solidjs-vite";
import { mergeConfig, type PluginOption } from "vite";
import { threeGameLibraryAsset } from "../scripts/three-game-library-vite-plugin";
import { chatVisualPages } from "./chat-visual-pages";
import { stopWhenIdle } from "./idle-stop";

const config = {
  stories: [
    "../src/renderer/**/*.stories.@(ts|tsx)",
    "../apps/auth-api/src/**/*.stories.@(ts|tsx)",
    "../apps/status/src/**/*.stories.@(ts|tsx)",
    "../apps/browser-extension/src/**/*.stories.@(ts|tsx)",
    "../packages/charts/stories/**/*.stories.@(ts|tsx)",
  ],
  addons: ["@storybook/addon-a11y"],
  previewHead: (head) => `${head}\n<link rel="icon" type="image/svg+xml" href="./favicon.svg" />`,
  framework: {
    name: "storybook-solidjs-vite",
    options: {
      docgen: process.env.OPENBOT_STORYBOOK_DOCGEN === "true" ? undefined : false,
    },
  },
  viteFinal: async (viteConfig) => {
    const mergedConfig = mergeConfig(viteConfig, {
      plugins: [
        tailwindcss({ optimize: false }),
        chatVisualPages(),
        stopWhenIdle(),
        threeGameLibraryAsset(resolve(import.meta.dirname, "..")),
      ],
      build: {
        chunkSizeWarningLimit: 1_200,
      },
      optimizeDeps: {
        include: ["solid-recharts"],
        exclude: ["@norbert_bodziony/bloub", "@norbert_bodziony/bloub/plush"],
      },
      resolve: {
        alias: [{ find: "solid-js/web", replacement: "@solidjs/web" }],
        dedupe: ["solid-js", "@solidjs/web"],
      },
    });
    const plugins = (mergedConfig.plugins ?? []).filter((plugin: PluginOption) => !isLegacySolidPlugin(plugin));
    return {
      ...mergedConfig,
      plugins: [...plugins, solidPlugin({ performanceTracks: false })],
    };
  },
} satisfies StorybookConfig;

export default config;

function isLegacySolidPlugin(plugin: PluginOption): boolean {
  if (!plugin || Array.isArray(plugin) || "then" in plugin) return false;
  return "name" in plugin && plugin.name === "solid";
}
