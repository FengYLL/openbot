import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import {
  chmod,
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify, stripVTControlCharacters } from "node:util";
import { PAGE_FILE_LIMIT } from "@openbot/contracts/chat-visual";
import {
  type GameProblem,
  GODOT_PROJECT_FILE,
  hasStudioGame,
  type SaveGameAppResult,
  THREE_GAME_FILE,
  WEB_GAME_FILE,
} from "@openbot/contracts/game-studio";
import type { AppTranslate } from "@openbot/i18n";
import { createOpenBotLogger, toLogValue } from "@openbot/logging";
import { Effect, Semaphore } from "effect";
import { GameBuildFailed, type GameBuildHost, type GameProject } from "../backend/agent/game-build";
import { writeFileAtomically } from "../backend/atomic-json-file";
import { canConfineProcesses, confineSpawnTarget } from "../backend/process-confinement";
import { engineProblem, type GameEngine, type GameEngineFailed, isFullDisk } from "./game-engine";
import { gamePage, gamePageSource } from "./game-page";
import { EXPORT_FILE, editorScript, type GameSource, gameSources, readTextFile, sourceHash } from "./game-sources";
import { threeGameBuild } from "./three-game-builder";

const logger = createOpenBotLogger("game-build");
const run = promisify(execFile);
const BROWSER_APP_FILES = [WEB_GAME_FILE, THREE_GAME_FILE];
const ENGINE_CHOICE_WAIT = "2 seconds";
const ENGINE_CHOICE_CHECKS = 450;
const ENGINE_LICENSE_FILE = "licenses/Godot.txt";
const ENGINE_MISSING =
  "OpenBot could not get the game engine. It needs an internet connection the first time. Tell the person to check the connection and ask you to try again.";
const DISK_FULL =
  "This computer has no free disk space. Tell the person to delete some files they do not need and ask you to try again.";

export interface GameBuilderOptions {
  engine: GameEngine;
  engineLicense: string;
  threeLibrary: string;
  translate: AppTranslate;
}

const failure = (reason: string, problem: GameProblem = "broken") => new GameBuildFailed({ reason, problem });
const fileFailure = (reason: string) => (cause: unknown) => failure(reason, isFullDisk(cause) ? "space" : "broken");
const engineFailure = (cause: GameEngineFailed) => {
  const problem = engineProblem(cause);
  return failure(problem === "space" ? DISK_FULL : ENGINE_MISSING, problem);
};

function quoted(value: string) {
  return JSON.stringify(value.replace(/\p{Cc}/gu, " "));
}

function projectSettings(content: string, name?: string) {
  const lines = [
    "",
    "[editor_plugins]",
    "enabled=PackedStringArray()",
    "[rendering]",
    'renderer/rendering_method="gl_compatibility"',
    'renderer/rendering_method.mobile="gl_compatibility"',
    "[application]",
    "boot_splash/show_image=false",
  ];
  if (name) lines.push(`config/name=${quoted(name)}`, "[rendering]", "textures/vram_compression/import_etc2_astc=true");
  if (!/^window\/stretch\/mode=/mu.test(content))
    lines.push("[display]", 'window/stretch/mode="canvas_items"', 'window/stretch/aspect="expand"');
  return `${content}\n${lines.join("\n")}\n`;
}

function preset(platform: string, options: Record<string, string | boolean | number>) {
  return `[preset.0]
name="Game"
platform=${quoted(platform)}
runnable=true
export_filter="all_resources"
include_filter="*.json,*.csv,*.txt"
exclude_filter=""
export_path=""

[preset.0.options]
${Object.entries(options)
  .map(([key, value]) => `${key}=${typeof value === "string" ? quoted(value) : value}`)
  .join("\n")}
`;
}

const WEB_PRESET = preset("Web", {
  "variant/extensions_support": false,
  "variant/thread_support": false,
  "vram_texture_compression/for_desktop": true,
  "vram_texture_compression/for_mobile": false,
  "html/export_icon": false,
  "html/canvas_resize_policy": 2,
  "html/focus_canvas_on_start": true,
});

function appPreset(target: GameEngine["target"], template: string, id: string) {
  const templates = { "custom_template/debug": template, "custom_template/release": template };
  if (target.startsWith("darwin"))
    return preset("macOS", {
      ...templates,
      "export/distribution_type": 1,
      "binary_format/architecture": "universal",
      "application/copyright": "Made with Godot Engine. godotengine.org/license",
      "application/bundle_identifier": `run.openbot.game.${id.replace(/[^a-z0-9]/giu, "")}`,
      "codesign/codesign": 1,
      "notarization/notarization": 0,
    });
  const windows = target.startsWith("win32");
  return preset(windows ? "Windows Desktop" : "Linux", {
    ...templates,
    "binary_format/embed_pck": true,
    "binary_format/architecture": target.endsWith("arm64") ? "arm64" : "x86_64",
    ...(windows ? { "codesign/enable": false, "application/modify_resources": false } : {}),
  });
}

function engineEnvironment(home: string): NodeJS.ProcessEnv {
  const { SystemRoot, PATH } = process.env;
  return {
    HOME: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: home,
    XDG_DATA_HOME: home,
    XDG_CACHE_HOME: home,
    TEMP: home,
    TMPDIR: home,
    ...(SystemRoot ? { SystemRoot } : {}),
    ...(PATH ? { PATH } : {}),
  };
}

function engineCommand(editor: string, copy: { project: string; home: string }, action: string[]) {
  const target = {
    command: editor,
    args: ["--headless", "--no-header", "--path", copy.project, ...action],
    windowsVerbatimArguments: false,
  };
  return canConfineProcesses()
    ? confineSpawnTarget(target, { writableRoots: [copy.project, copy.home] }, { writable: [], protected: [] })
    : target;
}

function engineErrors(output: string) {
  const errors = stripVTControlCharacters(output)
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => /^(?:SCRIPT |USER )?ERROR:/u.test(line));
  return [...new Set(errors)].slice(0, 8);
}

function isBrokenFile(error: string) {
  return /parse error|error parsing|failed to load script|failed loading resource/iu.test(error);
}

function hasStartScene(files: GameSource[]) {
  const settings = files.find(({ path }) => path === GODOT_PROJECT_FILE)?.bytes.toString("utf8") ?? "";
  const scene = /^run\/main_scene\s*=\s*"([^"]+)"/mu.exec(settings)?.[1];
  return !!scene && (!scene.startsWith("res://") || files.some(({ path }) => `res://${path}` === scene));
}

function isFileTaken(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error.code === "EEXIST" || error.code === "ERR_FS_CP_EEXIST");
}

async function freePath(folder: string, name: string, extension: string) {
  for (let number = 1; ; number += 1) {
    const path = join(folder, `${name}${number > 1 ? ` ${number}` : ""}${extension}`);
    if (!existsSync(path)) return path;
  }
}

function fileName(name: string) {
  const safe = name
    .replace(/[\\/:*?"<>|\p{Cc}]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/^\.+|[. ]+$/gu, "")
    .slice(0, 60)
    .trim();
  return safe && !/^(?:con|prn|aux|nul|com\d|lpt\d)$/iu.test(safe) ? safe : "Game";
}

export class GameBuilder implements GameBuildHost {
  readonly godot = true;
  readonly #engine: GameEngine;
  readonly #engineLicense: string;
  readonly #translate: AppTranslate;
  readonly #buildThreeGame: GameBuildHost["build"];
  readonly #lock = Semaphore.makeUnsafe(1);
  readonly #undecided = new Set<string>();

  constructor(options: GameBuilderOptions) {
    this.#engine = options.engine;
    this.#engineLicense = options.engineLicense;
    this.#translate = options.translate;
    this.#buildThreeGame = threeGameBuild(options.threeLibrary);
  }

  ready(project: GameProject): boolean {
    return !existsSync(join(project.workspace, GODOT_PROJECT_FILE)) || this.#engine.ready();
  }

  readonly prepare = Effect.fn("GameBuilder.prepare")(function* (this: GameBuilder, project: GameProject) {
    if (!(yield* this.#becomesGodotGame(project))) return;
    this.#engine.setProblem(project.id, null);
    yield* this.#engine
      .prepare()
      .pipe(Effect.catch((cause) => Effect.sync(() => this.#engine.setProblem(project.id, engineProblem(cause)))));
  }).bind(this);

  readonly #becomesGodotGame = Effect.fn("GameBuilder.becomesGodotGame")(function* (
    this: GameBuilder,
    { id, workspace }: GameProject,
  ) {
    const isGodotGame = () => existsSync(join(workspace, GODOT_PROJECT_FILE));
    if (isGodotGame()) return true;
    if (this.#undecided.has(id)) return false;
    this.#undecided.add(id);
    return yield* Effect.gen(function* () {
      for (let check = 0; check < ENGINE_CHOICE_CHECKS; check += 1) {
        if (isGodotGame()) return true;
        if (!existsSync(workspace) || BROWSER_APP_FILES.some((file) => existsSync(join(workspace, file)))) return false;
        yield* Effect.sleep(ENGINE_CHOICE_WAIT);
      }
      return false;
    }).pipe(Effect.ensuring(Effect.sync(() => this.#undecided.delete(id))));
  }).bind(this);

  readonly build = Effect.fn("GameBuilder.build")(function* (this: GameBuilder, project: GameProject) {
    if (!existsSync(join(project.workspace, GODOT_PROJECT_FILE)))
      return yield* this.#keepProblem(project, this.#buildThreeGame(project));
    return yield* this.#engine.use(
      this.#lock.withPermit(
        Effect.acquireUseRelease(
          Effect.sync(() => this.#engine.setBuilding(project.id, true)),
          () => this.#keepProblem(project, this.#buildPage(project)),
          () => Effect.sync(() => this.#engine.setBuilding(project.id, false)),
        ),
      ),
    );
  }).bind(this);

  readonly saveApp = Effect.fn("GameBuilder.saveApp")(function* (
    this: GameBuilder,
    project: GameProject,
    title: string,
    folder: string,
  ): Effect.fn.Return<{ result: SaveGameAppResult; path?: string }> {
    const files = yield* Effect.tryPromise(() => readdir(project.workspace)).pipe(
      Effect.orElseSucceed((): string[] => []),
    );
    if (!hasStudioGame(files)) return { result: { kind: "empty" } };
    const name = fileName(title);
    const save = files.includes(GODOT_PROJECT_FILE)
      ? this.#engine.use(
          Effect.all([this.#engine.appTemplate(), this.#engine.editor()], { concurrency: "unbounded" }).pipe(
            Effect.mapError(engineFailure),
            Effect.flatMap(([template]) => this.#lock.withPermit(this.#exportApp(project, template, name, folder))),
          ),
        )
      : Effect.tryPromise({
          try: async () => {
            const path = await freePath(folder, name, ".html");
            await copyFile(join(project.workspace, WEB_GAME_FILE), path);
            return path;
          },
          catch: fileFailure("The game file was not copied."),
        });
    return yield* save.pipe(
      Effect.map((path) => ({ result: { kind: "saved" as const, name: basename(path) }, path })),
      Effect.catch((cause) =>
        Effect.sync(() => {
          logger.warn("Could not save the game as an app.", { cause: toLogValue(cause) });
          return { result: { kind: "failed" as const, problem: cause.problem } };
        }),
      ),
    );
  }).bind(this);

  readonly #buildPage = Effect.fn("GameBuilder.page")(function* (this: GameBuilder, project: GameProject) {
    const files = yield* this.#sources(project);
    const source = sourceHash(files);
    const current = yield* Effect.tryPromise({
      try: () => readTextFile(join(project.workspace, WEB_GAME_FILE)),
      catch: () => failure("OpenBot could not read index.html."),
    });
    if (gamePageSource(current) === source) return [];
    const { page, issues } = yield* this.#inCopy(files, (copy) =>
      Effect.gen({ self: this }, function* () {
        const output = join(copy.home, "game.pck");
        const issues = yield* this.#export(copy, WEB_PRESET, ["--export-pack", "Game", output]);
        const page = yield* Effect.tryPromise({
          try: async () =>
            gamePage(await readFile(output), source, {
              loading: this.#translate("app.gameStudio.gettingReady"),
              failed: this.#translate("app.gameStudio.notStarted"),
            }),
          catch: () => failure(`The game could not be built. ${issues.join("\n") || "Check project.godot."}`),
        });
        return { page, issues };
      }),
    );
    if (Buffer.byteLength(page) > PAGE_FILE_LIMIT)
      return yield* failure(
        "The game is too large. The pictures, sounds and 3D models together must be under about 16 MB. Use fewer or smaller files.",
      );
    yield* writeFileAtomically(join(project.workspace, WEB_GAME_FILE), page).pipe(
      Effect.mapError(({ cause }) => fileFailure("OpenBot could not write index.html.")(cause)),
    );
    return issues;
  });

  readonly #exportApp = Effect.fn("GameBuilder.app")(function* (
    this: GameBuilder,
    project: GameProject,
    template: string,
    name: string,
    folder: string,
  ) {
    const { target } = this.#engine;
    const extension = target.startsWith("darwin") ? ".app" : target.startsWith("win32") ? ".exe" : "";
    const files = yield* this.#sources(project);
    const license = yield* Effect.tryPromise({
      try: () => readFile(this.#engineLicense),
      catch: () => failure("OpenBot could not read the license of the game engine."),
    });
    return yield* this.#inCopy(
      [...files.filter(({ path }) => path !== ENGINE_LICENSE_FILE), { path: ENGINE_LICENSE_FILE, bytes: license }],
      (copy) =>
        Effect.gen({ self: this }, function* () {
          const output = join(copy.home, `${name}${extension}`);
          const issues = yield* this.#export(copy, appPreset(target, template, project.id), [
            "--export-release",
            "Game",
            output,
          ]);
          return yield* Effect.tryPromise({
            try: async () => {
              await stat(output);
              if (target.startsWith("linux")) await chmod(output, 0o755);
              const path = await freePath(folder, name, extension);
              try {
                await cp(output, path, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
              } catch (error) {
                if (!isFileTaken(error)) await rm(path, { recursive: true, force: true }).catch(() => undefined);
                throw error;
              }
              return path;
            },
            catch: fileFailure(issues.join("\n") || "The app was not written."),
          });
        }),
      name,
    );
  });

  readonly #keepProblem = <A>({ id }: GameProject, build: Effect.Effect<A, GameBuildFailed>) =>
    build.pipe(
      Effect.tapError(({ problem }) => Effect.sync(() => this.#engine.setProblem(id, problem))),
      Effect.tap(() => Effect.sync(() => this.#engine.setProblem(id, null))),
    );

  readonly #sources = (project: GameProject) =>
    Effect.tryPromise({
      try: () => gameSources(project),
      catch: () =>
        failure("OpenBot could not read the game files. Wait until all file changes finish, then try again."),
    }).pipe(
      Effect.filterOrFail(hasStartScene, () =>
        failure("The game could not be built. Set run/main_scene in project.godot to a scene file that exists."),
      ),
      Effect.tap((files) => {
        const script = editorScript(files);
        return script
          ? Effect.fail(
              failure(
                `The game could not be built. ${script} has a script that runs in the engine. Remove @tool from it.`,
              ),
            )
          : Effect.void;
      }),
    );

  readonly #inCopy = <A>(
    files: GameSource[],
    use: (copy: { project: string; home: string }) => Effect.Effect<A, GameBuildFailed>,
    name?: string,
  ) =>
    Effect.acquireUseRelease(
      Effect.tryPromise({
        try: async () => realpath(await mkdtemp(join(tmpdir(), "openbot-game-"))),
        catch: fileFailure("OpenBot could not make a temporary folder for the game."),
      }),
      (root) =>
        Effect.gen(function* () {
          const copy = { project: join(root, "project"), home: join(root, "home") };
          yield* Effect.tryPromise({
            try: async () => {
              await mkdir(copy.home);
              for (const { path, bytes } of files) {
                const target = join(copy.project, path);
                await mkdir(dirname(target), { recursive: true });
                await writeFile(
                  target,
                  path === GODOT_PROJECT_FILE ? projectSettings(bytes.toString("utf8"), name) : bytes,
                );
              }
            },
            catch: fileFailure("OpenBot could not copy the game files."),
          });
          return yield* use(copy);
        }),
      (root) => Effect.promise(() => rm(root, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined)),
    );

  readonly #export = Effect.fn("GameBuilder.export")(function* (
    this: GameBuilder,
    copy: { project: string; home: string },
    presets: string,
    action: string[],
  ) {
    const editor = yield* this.#engine.editor().pipe(Effect.mapError(engineFailure));
    const issues = yield* Effect.tryPromise({
      try: async (signal) => {
        await writeFile(join(copy.project, EXPORT_FILE), presets);
        const { command, args } = engineCommand(editor, copy, action);
        const { stdout, stderr } = await run(command, args, {
          cwd: copy.home,
          env: engineEnvironment(copy.home),
          maxBuffer: 16 * 1024 * 1024,
          signal,
          timeout: 120_000,
          windowsHide: true,
        });
        return engineErrors(`${stdout}\n${stderr}`);
      },
      catch: (cause) => {
        const output = cause instanceof Error && "stderr" in cause ? String(cause.stderr) : "";
        const errors = engineErrors(output).join("\n");
        if (isFullDisk(cause)) return failure(DISK_FULL, "space");
        return failure(`The game could not be built. ${errors || "Check project.godot and the scene files."}`);
      },
    });
    if (issues.some(isBrokenFile)) return yield* failure(`The game could not be built. ${issues.join("\n")}`);
    return issues;
  });
}
