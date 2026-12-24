import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { extname } from "node:path";

export const MAX_FILE_BYTES = 128 * 1024 * 1024;
export const MAX_ENTRIES = 50_000;
const SKIP_FOLDERS = new Set(["build", "coverage", "dist", "downloads", "logs", "node_modules", "out", "temp", "tmp"]);
const PRIVATE_NAME =
  /(?:^|[-_. ])(?:auth|credentials?|passwords?|secrets?|service[-_]?account|id_rsa|api[-_]?key|private[-_]?key|google-services|firebase-adminsdk)(?:[-_. ]|$)|(?:^|[-_. ])(?:keys?|tokens?)\.(?:json|ini|xml|js|ts)$/iu;
const PRIVATE_SCENE_NAME =
  /(?:^|[-_. ])(?:credentials?|secrets|service[-_]?account|api[-_]?key|private[-_]?key)(?:[-_. ]|$)/iu;
const ART_FILE =
  /\.(?:png|jpe?g|gif|webp|svg|avif|ico|bmp|ttf|woff2?|otf|wav|ogg|mp3|flac|m4a|webm|mp4|glb|fbx|obj|mtl|hdr|exr)$/iu;
const SCENE_FILE = /\.(?:gd|tscn|scn|tres|res|gdshader|gdshaderinc)$/iu;
const GAME_EXTENSIONS = new Set([
  ".html",
  ".css",
  ".js",
  ".mjs",
  ".jsx",
  ".ts",
  ".tsx",
  ".json",
  ".wasm",
  ".webmanifest",
  ".csv",
  ".xml",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".svg",
  ".avif",
  ".ico",
  ".bmp",
  ".ttf",
  ".woff",
  ".woff2",
  ".otf",
  ".wav",
  ".ogg",
  ".mp3",
  ".flac",
  ".m4a",
  ".webm",
  ".mp4",
  ".glb",
  ".gltf",
  ".fbx",
  ".obj",
  ".mtl",
  ".bin",
  ".godot",
  ".gd",
  ".tscn",
  ".scn",
  ".tres",
  ".res",
  ".gdshader",
  ".gdshaderinc",
  ".cfg",
  ".hdr",
  ".exr",
  ".txt",
]);

export function isGameFile(name: string) {
  return GAME_EXTENSIONS.has(extname(name).toLowerCase());
}

function isPrivateName(name: string, folder: boolean) {
  if (!folder && ART_FILE.test(name)) return false;
  return (folder || SCENE_FILE.test(name) ? PRIVATE_SCENE_NAME : PRIVATE_NAME).test(name);
}

export function validName(name: string, folder: boolean) {
  return !!name && !name.startsWith(".") && !/[\\/:\p{Cc}]/u.test(name) && !isPrivateName(name, folder);
}

export async function readFile(path: string, maximum: number) {
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || info.size > maximum || (await realpath(path)) !== path) return null;
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const current = await file.stat();
    if (!current.isFile() || current.ino !== info.ino || current.dev !== info.dev || current.size !== info.size)
      throw new Error("The project file changed.");
    const bytes = Buffer.alloc(info.size);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    const end = await file.stat();
    if (bytesRead !== info.size || current.mtimeMs !== end.mtimeMs || end.size !== info.size)
      throw new Error("The project file changed.");
    return bytes;
  } finally {
    await file.close();
  }
}

export function skipFolder(path: string) {
  return SKIP_FOLDERS.has(path.slice(path.lastIndexOf("/") + 1).toLowerCase());
}
