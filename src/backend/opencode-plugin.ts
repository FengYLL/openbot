import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createOpenBotLogger, toLogValue } from "@openbot/logging";
import { writeWhenChanged } from "./opencode-agent-defaults";

const logger = createOpenBotLogger("opencode-plugin");

export interface OpenCodePlugin {
  readonly id: string;
  readonly source: string;
}

function manifest(id: string): string {
  return `${JSON.stringify(
    {
      name: id,
      version: "1.0.0",
      private: true,
      type: "module",
      main: "./index.js",
      exports: { ".": "./index.js", "./server": "./index.js" },
    },
    null,
    2,
  )}\n`;
}

export function openCodeLoadsPlugins(cliVersion: string): boolean {
  return Number.parseInt(cliVersion, 10) >= 2;
}

export function writeOpenCodePlugin(
  { id, source }: OpenCodePlugin,
  stateDirectory: string | undefined,
  cliVersion: string,
): string | null {
  if (!stateDirectory || !openCodeLoadsPlugins(cliVersion)) return null;
  const folder = join(stateDirectory, "opencode", id);
  try {
    writeWhenChanged(folder, "index.js", source);
    writeWhenChanged(folder, "package.json", manifest(id));
  } catch (cause) {
    logger.warn("OpenBot could not write a plugin for OpenCode.", { plugin: id, cause: toLogValue(cause) });
    return null;
  }
  return pathToFileURL(folder).href;
}
