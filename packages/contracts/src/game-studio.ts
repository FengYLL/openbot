import { type AppLanguage, isAppLanguage } from "./app-language";
import { PAGE_FILE_LIMIT } from "./chat-visual";
import { integerInRange, isBoundedString, isIdentifier } from "./ipc-bounded-values";
import { isDynamicRecord, isOneOf } from "./runtime-values";

export const GAME_STUDIO_PROFILE = "You are App Studio. Help a beginner make one small app or game.";
const STUDIO_PROFILES = [
  GAME_STUDIO_PROFILE,
  "You are App Studio. Help a beginner make one small, playable game.",
  "You are Game Studio. Help a beginner make one small, playable game.",
];
export const WEB_GAME_FILE = "index.html";
export const GODOT_PROJECT_FILE = "project.godot";
export const THREE_GAME_FILE = "game.html";
export const THREE_LIBRARY_TAG = /<script\b[^>]*\bsrc\s*=\s*["'](?:\.\/)?openbot-three\.js["'][^>]*>\s*<\/script>/iu;

export const STUDIO_STARTER_APPS = ["fox", "racer", "rocket", "farm"] as const;
export type StudioStarterApp = (typeof STUDIO_STARTER_APPS)[number];

export type StudioStarter = {
  app: StudioStarterApp;
  language: Exclude<AppLanguage, "system">;
};

export function parseStudioStarter(value: unknown): StudioStarter {
  if (!isDynamicRecord(value)) throw new Error("Invalid App Studio starter.");
  const { app, language } = value;
  if (!isOneOf(STUDIO_STARTER_APPS, app) || !isAppLanguage(language) || language === "system")
    throw new Error("Invalid App Studio starter.");
  return { app, language };
}

export function isGameStudioProfile(description: string): boolean {
  return STUDIO_PROFILES.some((profile) => description.startsWith(profile));
}

export function isStudioProject(profile: { description: string }): boolean {
  return isGameStudioProfile(profile.description);
}

export function withoutStudioProjects<Agent extends { description: string }>(agents: readonly Agent[]): Agent[] {
  return agents.filter((agent) => !isStudioProject(agent));
}

export function hasStudioGame(files: readonly string[]): boolean {
  return files.includes(WEB_GAME_FILE) || files.includes(GODOT_PROJECT_FILE);
}

export const GAME_PROBLEMS = ["offline", "space", "broken"] as const;
export type GameProblem = (typeof GAME_PROBLEMS)[number];

export interface GameEngineStatus {
  downloading: number | null;
  building: string[];
  problems: Record<string, GameProblem>;
}

export const IDLE_GAME_ENGINE: GameEngineStatus = { downloading: null, building: [], problems: {} };

export function isGameEngineStatus(value: unknown): value is GameEngineStatus {
  return (
    isDynamicRecord(value) &&
    (value.downloading === null ||
      (typeof value.downloading === "number" && value.downloading >= 0 && value.downloading <= 1)) &&
    Array.isArray(value.building) &&
    value.building.every(isIdentifier) &&
    isDynamicRecord(value.problems) &&
    Object.entries(value.problems).every(([id, problem]) => isIdentifier(id) && isOneOf(GAME_PROBLEMS, problem))
  );
}

export type SaveGameAppResult =
  | { kind: "saved"; name: string }
  | { kind: "empty" }
  | { kind: "failed"; problem: GameProblem };

export function isSaveGameAppResult(value: unknown): value is SaveGameAppResult {
  if (!isDynamicRecord(value)) return false;
  if (value.kind === "saved") return isBoundedString(value.name, 255);
  return value.kind === "empty" || (value.kind === "failed" && isOneOf(GAME_PROBLEMS, value.problem));
}

export function parseGameAppInput(value: unknown): { agentId: string } {
  if (isDynamicRecord(value) && isIdentifier(value.agentId)) return { agentId: value.agentId };
  throw new Error("Invalid App Studio app request.");
}

export const GAME_ENGINE_VERSION = "4.8";
export const GAME_ENGINE_SCRIPT = `openbot-game-engine://engine/${GAME_ENGINE_VERSION}/boot.js`;
const HOSTED_GAME_ENGINES = "/_openbot/game-engine/";
export const HOSTED_GAME_ENGINE_FOLDER = `${HOSTED_GAME_ENGINES}${GAME_ENGINE_VERSION}/`;
export const HOSTED_GAME_ENGINE_LICENSE = "LICENSE.txt";
const PUBLIC_GAME_ENGINE_SCRIPT = `https://play.openbot.site${HOSTED_GAME_ENGINE_FOLDER}boot.js`;

export function browserGamePage(html: string): string {
  return html.replace(GAME_ENGINE_SCRIPT, PUBLIC_GAME_ENGINE_SCRIPT);
}

const JAVASCRIPT = "text/javascript; charset=utf-8";
export const GAME_ENGINE_FILES: ReadonlyMap<string, { name: string; type: string }> = new Map([
  ["boot.js", { name: "godot.js", type: JAVASCRIPT }],
  ["index.wasm", { name: "godot.wasm", type: "application/wasm" }],
  ["index.audio.worklet.js", { name: "godot.audio.worklet.js", type: JAVASCRIPT }],
  ["index.audio.position.worklet.js", { name: "godot.audio.position.worklet.js", type: JAVASCRIPT }],
]);

export function hostedGameEngineType(file: string): string | undefined {
  return file === HOSTED_GAME_ENGINE_LICENSE ? "text/plain; charset=utf-8" : GAME_ENGINE_FILES.get(file)?.type;
}

export function hostedGameEngineKey(file: string, version = GAME_ENGINE_VERSION): string {
  return `engine/${version}/${file}.gz`;
}

export function hostedGameEngineRequest(pathname: string): { key: string; type: string } | "unknown" | undefined {
  if (!pathname.startsWith(HOSTED_GAME_ENGINES)) return undefined;
  const [version = "", file = "", ...rest] = pathname.slice(HOSTED_GAME_ENGINES.length).split("/");
  const type = hostedGameEngineType(file);
  if (!type || rest.length || !/^\d{1,3}(?:\.\d{1,3}){1,2}$/.test(version)) return "unknown";
  return { key: hostedGameEngineKey(file, version), type };
}

export const STUDIO_SHARE_KINDS = ["status", "share", "stop"] as const;
export interface StudioShareInput {
  kind: (typeof STUDIO_SHARE_KINDS)[number];
  agentId: string;
}

export const STUDIO_SHARE_PROBLEMS = ["empty", "busy", "large", "secret", "limit", "signIn", "failed"] as const;
export type StudioShareProblem = (typeof STUDIO_SHARE_PROBLEMS)[number];

export type StudioShareResult =
  | { kind: "shared"; url: string; expiresAt: number; current: boolean }
  | { kind: "private" }
  | { kind: "refused"; problem: StudioShareProblem }
  | { kind: "unavailable" };

export const STUDIO_SHARE_URL_LIMIT = 300;
const LOCAL_SITE_SUFFIX = ".openbot.localhost";

export function parseStudioShareInput(value: unknown): StudioShareInput {
  if (isDynamicRecord(value) && isIdentifier(value.agentId) && isOneOf(STUDIO_SHARE_KINDS, value.kind))
    return { kind: value.kind, agentId: value.agentId };
  throw new Error("Invalid App Studio share request.");
}

function isShareUrl(value: unknown): value is string {
  const url = isBoundedString(value, STUDIO_SHARE_URL_LIMIT) ? URL.parse(value) : null;
  return url?.protocol === "https:" || (url?.protocol === "http:" && url.hostname.endsWith(LOCAL_SITE_SUFFIX));
}

export function isStudioShareResult(value: unknown): value is StudioShareResult {
  if (!isDynamicRecord(value)) return false;
  if (value.kind === "shared")
    return (
      isShareUrl(value.url) &&
      integerInRange(value.expiresAt, 0, 8_640_000_000_000_000) &&
      typeof value.current === "boolean"
    );
  if (value.kind === "refused") return isOneOf(STUDIO_SHARE_PROBLEMS, value.problem);
  return value.kind === "private" || value.kind === "unavailable";
}

export const STUDIO_VERSIONS_PAGE = 40;

export interface StudioVersion {
  id: string;
  number: number;
  savedAt: number;
  messageId?: string;
  restoredFrom?: number;
}

export type StudioHistoryInput =
  | { kind: "list"; agentId: string; before?: string }
  | { kind: "preview"; agentId: string; version: string }
  | { kind: "restore"; agentId: string; version: string; current: string };

export type StudioHistoryResult =
  | { kind: "versions"; items: StudioVersion[]; older: boolean; canRestore: boolean; busy: boolean }
  | { kind: "web"; html: string }
  | { kind: "empty" }
  | { kind: "restored"; version: string; previous: string }
  | { kind: "busy" }
  | { kind: "changed" }
  | { kind: "unavailable" };

export function isStudioVersionId(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{40}$/u.test(value);
}

export function parseStudioHistoryInput(value: unknown): StudioHistoryInput {
  if (isDynamicRecord(value) && isIdentifier(value.agentId)) {
    const { kind, agentId, version, current, before } = value;
    if (kind === "list" && (before === undefined || isStudioVersionId(before)))
      return { kind, agentId, ...(before ? { before } : {}) };
    if (kind === "preview" && isStudioVersionId(version)) return { kind, agentId, version };
    if (kind === "restore" && isStudioVersionId(version) && isStudioVersionId(current) && version !== current)
      return { kind, agentId, version, current };
  }
  throw new Error("Invalid App Studio history request.");
}

function isStudioVersion(value: unknown): value is StudioVersion {
  return (
    isDynamicRecord(value) &&
    isStudioVersionId(value.id) &&
    integerInRange(value.number, 1, Number.MAX_SAFE_INTEGER) &&
    integerInRange(value.savedAt, 0, 8_640_000_000_000_000) &&
    (value.messageId === undefined || isIdentifier(value.messageId)) &&
    (value.restoredFrom === undefined || integerInRange(value.restoredFrom, 1, value.number - 1))
  );
}

export function isStudioHistoryResult(value: unknown): value is StudioHistoryResult {
  if (!isDynamicRecord(value)) return false;
  switch (value.kind) {
    case "versions":
      return (
        Array.isArray(value.items) &&
        value.items.length <= STUDIO_VERSIONS_PAGE &&
        value.items.every(isStudioVersion) &&
        typeof value.older === "boolean" &&
        typeof value.canRestore === "boolean" &&
        typeof value.busy === "boolean"
      );
    case "web":
      return isBoundedString(value.html, PAGE_FILE_LIMIT);
    case "restored":
      return isStudioVersionId(value.version) && isStudioVersionId(value.previous) && value.version !== value.previous;
    default:
      return isOneOf(["empty", "busy", "changed", "unavailable"] as const, value.kind);
  }
}
