import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, posix } from "node:path";
import { PAGE_FILE_LIMIT } from "@openbot/contracts/chat-visual";
import { GODOT_PROJECT_FILE, THREE_GAME_FILE, THREE_LIBRARY_TAG, WEB_GAME_FILE } from "@openbot/contracts/game-studio";
import { Effect } from "effect";
import { GameBuildFailed, type GameBuildHost, type GameProject } from "../backend/agent/game-build";
import { writeFileAtomically } from "../backend/atomic-json-file";
import { isFullDisk } from "./game-engine";
import { type GameSource, gameSources, readTextFile } from "./game-sources";

const PAGE_START = "<script data-openbot-three>";
const SCRIPT_ADDRESS = /(<script\b[^>]*\bsrc\s*=\s*)(?:"([^"]+)"|'([^']+)')/giu;
const OUTSIDE_ADDRESS = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu;
const ART_FOLDER = "art/";
const ART_TYPES: Record<string, string> = {
  ".avif": "image/avif",
  ".gif": "image/gif",
  ".glb": "model/gltf-binary",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".json": "application/json",
  ".m4a": "audio/mp4",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".ogg": "audio/ogg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".wav": "audio/wav",
  ".webm": "video/webm",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

const failure = (reason: string, cause?: unknown) =>
  new GameBuildFailed({ reason, problem: isFullDisk(cause) ? "space" : "broken" });

const dataAddress = (type: string, bytes: Uint8Array) => `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;

export function isThreeGamePage(html: string): boolean {
  return html.includes(PAGE_START);
}

function threeGamePage(source: string, files: readonly GameSource[], library: string): string {
  const art = files.flatMap(({ path, bytes }) => {
    if (!path.startsWith(ART_FOLDER)) return [];
    const type = ART_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
    return [
      `${JSON.stringify(path.slice(ART_FOLDER.length)).replaceAll("<", "\\u003c")}:"${dataAddress(type, bytes)}"`,
    ];
  });
  const start = `${PAGE_START}${library}</script><script>const ART={${art.join(",")}};</script>`;
  const [before = "", ...after] = source.split(THREE_LIBRARY_TAG);
  const withParts = (html: string) =>
    html.replace(SCRIPT_ADDRESS, (tag, opening: string, double?: string, single?: string) => {
      const address = double ?? single ?? "";
      if (OUTSIDE_ADDRESS.test(address)) return tag;
      const path = posix.normalize(address);
      const file = files.find((entry) => entry.path === path);
      if (!file)
        throw failure(
          `The game could not be built. ${THREE_GAME_FILE} starts the script ${JSON.stringify(address)}, but the project has no such file, or OpenBot cannot use its name.`,
        );
      const code = Buffer.concat([file.bytes, Buffer.from(`\n//# sourceURL=${path}\n`)]);
      return `${opening}"${dataAddress("text/javascript", code)}"`;
    });
  return `${withParts(before)}${start}${withParts(after.join(""))}`;
}

export function threeGameBuild(libraryPath: string): GameBuildHost["build"] {
  return Effect.fn("ThreeGame.build")(function* ({ workspace, ...project }: GameProject) {
    if (existsSync(join(workspace, GODOT_PROJECT_FILE))) return [];
    const source = yield* Effect.tryPromise({
      try: () => readTextFile(join(workspace, THREE_GAME_FILE)),
      catch: () => failure(`OpenBot could not read ${THREE_GAME_FILE}.`),
    });
    if (!THREE_LIBRARY_TAG.test(source)) return [];
    const output = join(workspace, WEB_GAME_FILE);
    const { page, current } = yield* Effect.tryPromise({
      try: async () => {
        const [files, library, current] = await Promise.all([
          gameSources({ workspace, ...project }),
          readFile(libraryPath, "utf8"),
          readTextFile(output),
        ]);
        return { page: threeGamePage(source, files, library), current };
      },
      catch: (cause) =>
        cause instanceof GameBuildFailed
          ? cause
          : failure("OpenBot could not read the game files. Wait until all file changes finish, then try again."),
    });
    if (Buffer.byteLength(page) > PAGE_FILE_LIMIT)
      return yield* failure(
        "The game is too large. The files in the art folder together must be under about 16 MB. Use fewer or smaller files.",
      );
    if (page !== current)
      yield* writeFileAtomically(output, page).pipe(
        Effect.mapError(({ cause }) => failure(`OpenBot could not write ${WEB_GAME_FILE}.`, cause)),
      );
    return [];
  });
}

export function threeGameHost(libraryPath: string): GameBuildHost {
  return { godot: false, ready: () => true, prepare: () => Effect.void, build: threeGameBuild(libraryPath) };
}
