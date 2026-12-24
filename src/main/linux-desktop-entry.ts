import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, mkdir, readdir, readFile, realpath, stat, unlink, utimes, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createOpenBotLogger, toLogValue } from "@openbot/logging";
import { Message, sessionBus } from "@particle/dbus-next";
import { Effect, Schema, Semaphore } from "effect";
import { nativeImage } from "electron";
import { writeFileAtomically } from "../backend/atomic-json-file";
import { causeHelpers } from "../backend/effect-boundary";
import { isNixStoreInstall } from "./update-service";

const logger = createOpenBotLogger("linux-desktop-entry");

export const LINUX_DESKTOP_APP_ID = "openbot";
const DESKTOP_FILE_NAME = `${LINUX_DESKTOP_APP_ID}.desktop`;
const ICON_NAME = "openbot";
const THEME_ICON_PIXELS = 256;
const STARTUP_NOTIFY_LINE = "StartupNotify=true";
const WM_CLASS = "openbot";
const LAUNCHER_READ_CONCURRENCY = 16;
const GSETTINGS_TIMEOUT_MS = 2_000;
const DESKTOP_TOOL_TIMEOUT_MS = 5_000;
const ICON_CHANGE_SIGNAL_TIMEOUT = "2 seconds";
const KDE_DESKTOP_ICON_GROUP = 0;
const SCHEME_MIME_TYPE = "x-scheme-handler/openbot";
const EXEC_CHARACTERS_THAT_NEED_QUOTES = /[\s"'\\><~|&;$*?#()`]/u;
const execFileAsync = promisify(execFile);

function linuxDesktopEntry(executablePath: string, icon: string, ownsWindow: boolean): string {
  return `${[
    "[Desktop Entry]",
    "Type=Application",
    "Name=OpenBot",
    "Comment=A local-first multi-agent desktop workspace.",
    `Exec=${execTarget(executablePath)} %U`,
    `Icon=${icon}`,
    "Terminal=false",
    STARTUP_NOTIFY_LINE,
    ...(ownsWindow ? ["Categories=Development;", `StartupWMClass=${WM_CLASS}`] : ["NoDisplay=true"]),
    `MimeType=${SCHEME_MIME_TYPE};`,
  ].join("\n")}\n`;
}

function withoutStartupNotify(entry: string): string {
  return entry.replace(`${STARTUP_NOTIFY_LINE}\n`, "");
}

function desktopEntryKeys(entry: string): Map<string, string> {
  const keys = new Map<string, string>();
  let inMainGroup = false;
  for (const line of entry.split(/\r?\n/u)) {
    if (line.startsWith("[")) inMainGroup = line.trim() === "[Desktop Entry]";
    const separator = line.indexOf("=");
    if (inMainGroup && separator > 0 && !keys.has(line.slice(0, separator).trim()))
      keys.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim());
  }
  return keys;
}

function execProgram(exec: string): string {
  const quoted = /^"((?:[^"\\]|\\.)*)"/u.exec(exec);
  if (quoted) return (quoted[1] ?? "").replace(/\\(.)/gu, "$1");
  return exec.split(/\s/u)[0] ?? "";
}

function programsOfVisibleLauncherWithOurWindow(entry: string): string[] {
  const keys = desktopEntryKeys(entry);
  if (keys.get("StartupWMClass") !== WM_CLASS) return [];
  if (keys.get("NoDisplay") === "true" || keys.get("Hidden") === "true") return [];
  return [keys.get("TryExec") ?? "", execProgram(keys.get("Exec") ?? "")].filter((program) => program !== "");
}

function resolvedPath(path: string): Effect.Effect<string> {
  return desktopEntryIO(() => realpath(path)).pipe(Effect.catch(() => Effect.succeed(path)));
}

const otherLauncherStartsAppImage = Effect.fn("LinuxDesktopEntry.otherLauncherStartsAppImage")(function* (
  directory: string,
  appImagePath: string,
) {
  const names = yield* desktopEntryIO(() => readdir(directory)).pipe(Effect.catch(() => Effect.succeed<string[]>([])));
  const appImage = yield* resolvedPath(appImagePath);
  const matches = yield* Effect.forEach(
    names.filter((name) => name.endsWith(".desktop") && name !== DESKTOP_FILE_NAME),
    (name) =>
      Effect.gen(function* () {
        const entry = yield* readEntry(join(directory, name));
        for (const program of entry === null ? [] : programsOfVisibleLauncherWithOurWindow(entry)) {
          if (program === appImagePath || (yield* resolvedPath(program)) === appImage) return true;
        }
        return false;
      }),
    { concurrency: LAUNCHER_READ_CONCURRENCY },
  );
  return matches.includes(true);
});

function runsGnomeShell(environment: NodeJS.ProcessEnv): boolean {
  return (environment.XDG_CURRENT_DESKTOP ?? "").split(":").some((desktop) => desktop.trim().toUpperCase() === "GNOME");
}

const gnomeFavoritesLeaveOutOurLauncher = Effect.fn("LinuxDesktopEntry.gnomeFavoritesLeaveOutOurLauncher")(function* (
  environment: NodeJS.ProcessEnv,
) {
  if (!runsGnomeShell(environment)) return false;
  return yield* desktopEntryIO(() =>
    execFileAsync("gsettings", ["get", "org.gnome.shell", "favorite-apps"], {
      encoding: "utf8",
      timeout: GSETTINGS_TIMEOUT_MS,
    }),
  ).pipe(
    Effect.map(({ stdout }) => stdout.trim().startsWith("[") && !stdout.includes(`'${DESKTOP_FILE_NAME}'`)),
    Effect.catch(() => Effect.succeed(false)),
  );
});

const anotherLauncherShouldOwnWindow = Effect.fn("LinuxDesktopEntry.anotherLauncherShouldOwnWindow")(function* (
  directory: string,
  appImagePath: string,
  environment: NodeJS.ProcessEnv,
) {
  if (!(yield* otherLauncherStartsAppImage(directory, appImagePath))) return false;
  return yield* gnomeFavoritesLeaveOutOurLauncher(environment);
});

interface DesktopEntryOptions {
  platform: NodeJS.Platform;
  environment: NodeJS.ProcessEnv;
  iconPath: string;
  isPackaged: boolean;
  executablePath: string;
  homeDirectory?: string;
}

function userDataDirectory(options: Pick<DesktopEntryOptions, "environment" | "homeDirectory">): string {
  return options.environment.XDG_DATA_HOME?.trim() || join(options.homeDirectory ?? homedir(), ".local", "share");
}

const anotherInstallOwnsEntry = Effect.fn("LinuxDesktopEntry.anotherInstallOwnsEntry")(function* (
  path: string,
  executablePath: string,
) {
  const entry = yield* readEntry(path);
  if (entry === null) return false;
  const program = execProgram(desktopEntryKeys(entry).get("Exec") ?? "");
  if (program === "" || program === executablePath) return false;
  return yield* desktopEntryIO(() => access(program, constants.X_OK)).pipe(
    Effect.as(true),
    Effect.catch(() => Effect.succeed(false)),
  );
});

const removeEntryThatStartsNixStoreProgram = Effect.fn("LinuxDesktopEntry.removeEntryThatStartsNixStoreProgram")(
  function* (path: string) {
    const isRegularFile = yield* desktopEntryIO(() => lstat(path)).pipe(
      Effect.map((stats) => stats.isFile()),
      Effect.catch(() => Effect.succeed(false)),
    );
    if (!isRegularFile) return;
    const entry = yield* readEntry(path);
    if (entry === null) return;
    const keys = desktopEntryKeys(entry);
    const program = execProgram(keys.get("Exec") ?? "");
    if (!isNixStoreInstall(program)) return;
    const icon = keys.get("Icon") ?? "";
    const writtenByOpenBot = [true, false]
      .map((ownsWindow) => linuxDesktopEntry(program, icon, ownsWindow))
      .some((written) => entry === written || entry === withoutStartupNotify(written));
    if (!writtenByOpenBot) return;
    const result = yield* Effect.result(desktopEntryIO(() => unlink(path)));
    if (result._tag === "Success") {
      logger.info(`Removed the desktop entry at ${path}, because the Nix package entry starts OpenBot.`);
      return;
    }
    logger.warn(
      "Unable to remove the desktop entry that starts a Nix store program.",
      toLogValue(result.failure.cause),
    );
  },
);

function runDesktopTool(program: string, args: readonly string[]) {
  return desktopEntryIO(() => execFileAsync(program, args, { timeout: DESKTOP_TOOL_TIMEOUT_MS }));
}

const registerSchemeHandler = Effect.fn("LinuxDesktopEntry.registerSchemeHandler")(function* (directory: string) {
  yield* runDesktopTool("update-desktop-database", [directory]).pipe(Effect.catch(() => Effect.void));
  const result = yield* Effect.result(runDesktopTool("xdg-mime", ["default", DESKTOP_FILE_NAME, SCHEME_MIME_TYPE]));
  if (result._tag === "Success") return;
  logger.warn(
    "Unable to register the openbot:// scheme. Invitation links will not open OpenBot.",
    toLogValue(result.failure.cause),
  );
});

export const installLinuxDesktopEntry = Effect.fn("LinuxDesktopEntry.install")(function* (
  options: DesktopEntryOptions,
) {
  if (options.platform !== "linux") return null;
  const appImagePath = options.environment.APPIMAGE?.trim();
  const executablePath = appImagePath || (options.isPackaged ? options.executablePath : null);
  if (!executablePath) return null;
  const dataDirectory = userDataDirectory(options);
  const directory = join(dataDirectory, "applications");
  const path = join(directory, DESKTOP_FILE_NAME);
  if (!appImagePath && isNixStoreInstall(executablePath)) {
    yield* removeEntryThatStartsNixStoreProgram(path);
    return null;
  }
  if (!appImagePath && (yield* anotherInstallOwnsEntry(path, executablePath))) {
    logger.info(`Kept the desktop entry at ${path}, because it starts another installed OpenBot.`);
    return null;
  }
  const icon = yield* installThemeIcon(dataDirectory, options.iconPath);
  const ownsWindow = !(yield* anotherLauncherShouldOwnWindow(directory, executablePath, options.environment));
  const entry = linuxDesktopEntry(executablePath, icon, ownsWindow);
  const result = yield* Effect.result(
    Effect.gen(function* () {
      if ((yield* readEntry(path)) === entry) return path;
      yield* desktopEntryIO(() => mkdir(directory, { recursive: true }));
      yield* desktopEntryIO(() => writeFile(path, entry, { mode: 0o644 }));
      logger.info(
        ownsWindow
          ? `Installed the desktop entry at ${path}.`
          : `Installed a hidden desktop entry at ${path}, because another launcher starts this AppImage and the dock does not pin this entry.`,
      );
      return path;
    }),
  );
  if (result._tag === "Success") {
    yield* registerSchemeHandler(directory);
    return result.success;
  }
  logger.warn(
    "Unable to install the desktop entry, so openbot:// links stay unregistered.",
    toLogValue(result.failure.cause),
  );
  return null;
});

const launcherIconGate = Semaphore.makeUnsafe(1);

export function updateLinuxLauncherIcon(
  options: Pick<DesktopEntryOptions, "environment" | "homeDirectory" | "iconPath">,
): Effect.Effect<void> {
  return launcherIconGate.withPermit(
    installThemeIcon(userDataDirectory(options), options.iconPath).pipe(Effect.asVoid),
  );
}

const installThemeIcon = Effect.fn("LinuxDesktopEntry.installThemeIcon")(function* (
  dataDirectory: string,
  iconPath: string,
) {
  const themeDirectory = join(dataDirectory, "icons", "hicolor");
  const directory = join(themeDirectory, `${THEME_ICON_PIXELS}x${THEME_ICON_PIXELS}`, "apps");
  const path = join(directory, `${ICON_NAME}.png`);
  const result = yield* Effect.result(
    Effect.gen(function* () {
      const icon = yield* desktopEntrySync(() => themeIconPng(iconPath));
      if (icon.equals(yield* readIcon(path))) return false;
      yield* desktopEntryIO(() => mkdir(directory, { recursive: true }));
      yield* rewrap(writeFileAtomically(path, icon));
      logger.info(`Installed the launcher icon at ${path}.`);
      return true;
    }),
  );
  if (result._tag === "Success") {
    if (result.success) yield* markThemeChanged(themeDirectory);
    yield* refreshStaleIconCache(themeDirectory, path);
    if (result.success) yield* Effect.forkDetach(announceIconChangeToKde());
    return ICON_NAME;
  }
  logger.warn(
    "Unable to install the launcher icon, so the entry names the packaged one.",
    toLogValue(result.failure.cause),
  );
  return iconPath;
});

function markThemeChanged(themeDirectory: string): Effect.Effect<void> {
  const now = new Date();
  return desktopEntryIO(() => utimes(themeDirectory, now, now)).pipe(Effect.ignore);
}

const announceIconChangeToKde = Effect.fn("LinuxDesktopEntry.announceIconChangeToKde")(
  function* () {
    const bus = yield* Effect.acquireRelease(
      desktopEntrySync(() => sessionBus().on("error", () => undefined)),
      (opened) => Effect.sync(() => opened.disconnect()),
    );
    yield* desktopEntrySync(() =>
      bus.send(Message.newSignal("/KIconLoader", "org.kde.KIconLoader", "iconChanged", "i", [KDE_DESKTOP_ICON_GROUP])),
    );
    yield* desktopEntryIO(() =>
      bus.call(
        new Message({
          destination: "org.freedesktop.DBus",
          path: "/org/freedesktop/DBus",
          interface: "org.freedesktop.DBus",
          member: "GetId",
        }),
      ),
    );
  },
  Effect.scoped,
  Effect.timeout(ICON_CHANGE_SIGNAL_TIMEOUT),
  Effect.ignore,
);

const refreshStaleIconCache = Effect.fn("LinuxDesktopEntry.refreshStaleIconCache")(
  function* (themeDirectory: string, iconPath: string) {
    const cache = yield* desktopEntryIO(() => stat(join(themeDirectory, "icon-theme.cache"))).pipe(
      Effect.catch(() => Effect.succeed(null)),
    );
    if (cache === null) return;
    const icon = yield* desktopEntryIO(() => stat(iconPath));
    if (icon.mtimeMs <= cache.mtimeMs) return;
    yield* runDesktopTool("gtk-update-icon-cache", ["-f", "-t", themeDirectory]);
  },
  Effect.catch(() => Effect.void),
);

function themeIconPng(iconPath: string): Buffer {
  const image = nativeImage.createFromPath(iconPath);
  if (image.isEmpty()) throw new Error(`Unable to read the launcher icon at ${iconPath}.`);
  return image.resize({ width: THEME_ICON_PIXELS, height: THEME_ICON_PIXELS, quality: "best" }).toPNG();
}

function readIcon(path: string): Effect.Effect<Buffer> {
  return desktopEntryIO(() => readFile(path)).pipe(Effect.catch(() => Effect.sync(() => Buffer.alloc(0))));
}

function readEntry(path: string): Effect.Effect<string | null> {
  return desktopEntryIO(() => readFile(path, "utf8")).pipe(Effect.catch(() => Effect.succeed(null)));
}

class DesktopEntryFailure extends Schema.TaggedError<DesktopEntryFailure>()("DesktopEntryFailure", {
  cause: Schema.Defect(),
}) {}

const { io: desktopEntryIO, sync: desktopEntrySync, rewrap } = causeHelpers(DesktopEntryFailure);

function quoteExecutable(path: string): string {
  return `"${path.replace(/(["`$\\])/gu, "\\$1")}"`;
}

function execTarget(path: string): string {
  return (EXEC_CHARACTERS_THAT_NEED_QUOTES.test(path) ? quoteExecutable(path) : path).replaceAll("%", "%%");
}
