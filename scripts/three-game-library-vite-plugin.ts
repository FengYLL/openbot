import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Script } from "node:vm";
import { build, type Plugin } from "vite";
import { THREE_LIBRARY_FILE } from "../src/main/three-game-library";

let library: Promise<string> | undefined;

export function threeGameLibrary(projectRoot: string): Promise<string> {
  library ??= bundle(projectRoot);
  return library;
}

export function threeGameLibraryAsset(projectRoot: string): Plugin {
  return {
    name: "openbot-three-game-library",
    configureServer(server) {
      server.middlewares.use(`/${THREE_LIBRARY_FILE}`, (_request, response, next) => {
        threeGameLibrary(projectRoot).then((source) => {
          response.setHeader("Content-Type", "text/javascript; charset=utf-8");
          response.end(source);
        }, next);
      });
    },
    async generateBundle() {
      this.emitFile({ type: "asset", fileName: THREE_LIBRARY_FILE, source: await threeGameLibrary(projectRoot) });
    },
  };
}

async function bundle(projectRoot: string) {
  const result = await build({
    configFile: false,
    root: projectRoot,
    logLevel: "error",
    publicDir: false,
    build: {
      write: false,
      target: "es2022",
      minify: true,
      lib: { entry: resolve(projectRoot, "tools/app-studio/three-library.js"), formats: ["iife"], name: "THREE" },
    },
  });
  const outputs = Array.isArray(result) ? result : "output" in result ? [result] : [];
  const code = outputs.flatMap(({ output }) => output).find((file) => file.type === "chunk")?.code;
  if (!code) throw new Error("Vite did not build the 3D library of App Studio.");
  const license = readFileSync(resolve(projectRoot, "node_modules/three/LICENSE"), "utf8").trim();
  const line = code.trim().replaceAll("\n", "\\n");
  if (line.includes("String.raw") || /<\/script|<!--/iu.test(line))
    throw new Error("The 3D library of App Studio does not fit in one line of a page.");
  const library = `/*! three.js ${license.replaceAll("\n", " ")} */${line}`;
  new Script(library);
  return library;
}
