import { execFileSync, spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { createOpenBotLogger } from "@openbot/logging";

const logger = createOpenBotLogger("windows-home-install-update-e2e");

if (process.platform !== "win32") throw new Error("This test drives the Windows installers and must run on Windows.");
if (process.env.GITHUB_ACTIONS !== "true") {
  throw new Error("This test deletes %USERPROFILE%\\OpenBot and runs only on a GitHub Actions runner.");
}

const [earlierInstallerArgument, newInstallerArgument] = process.argv.slice(2);
if (!earlierInstallerArgument || !newInstallerArgument) {
  throw new Error("Usage: bun scripts/windows-home-install-update-e2e.ts <earlier installer> <new installer>");
}
const earlierInstaller = resolve(earlierInstallerArgument);
const newInstaller = resolve(newInstallerArgument);
const localAppData = process.env.LOCALAPPDATA;
if (!localAppData) throw new Error("LOCALAPPDATA is not set.");

const homeFolder = join(homedir(), "OpenBot");
const defaultFolder = join(localAppData, "Programs", "OpenBot");
const nestedFolder = join(defaultFolder, "OpenBot");
const uninstallKey = "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall";
const runKey = "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const loginItemName = "app.openbot.desktop";
const reportPath = resolve(".openbot-build/windows-home-install-update-e2e.json");
const installerLimitMs = 5 * 60_000;
const longPathLength = 250;
const fullDriveMegabytes = 200;
const fullDrive = "T:";
const fullDriveImage = resolve(".openbot-build/full-temp-drive.vhdx");
const otherDriveTemporaryFolder = resolve(".openbot-build/other-drive-temp");

const workspaceFiles = [
  join("Agents", "demo", "notes.md"),
  join("Agents", "demo", "src", "index.ts"),
  join("Shared", "report.txt"),
  join("Downloads", "picture.txt"),
];
const appFiles = ["OpenBot.exe", "Uninstall OpenBot.exe", "resources", "locales", "ffmpeg.dll", "resources.pak"];

interface Registration {
  displayName: string | null;
  uninstallString: string | null;
  installLocation: string | null;
}

interface CaseResult {
  exitCode: number;
  missingWorkspaceFiles: string[];
  registration?: Registration;
  loginItem?: string;
  appFilesInDefaultFolder?: string[];
  appFilesInHomeFolder?: string[];
  appFilesInNestedFolder?: string[];
  otherFileKept?: boolean;
  longPathLength?: number | undefined;
  temporaryFolder?: string;
  message?: string;
  earlierCopyOpened?: boolean;
}

const cases: {
  fullTemporaryDrive?: CaseResult;
  silentUpdateWithFullTemporaryDrive?: CaseResult;
  temporaryFolderOnOtherDrive?: CaseResult;
  normalUpdate?: CaseResult;
  earlierUninstallerStops?: CaseResult;
  earlierUninstallerDeletesWorkspaces?: CaseResult;
  newInstallerMovesTheInstallation?: CaseResult;
  newInstallerRemovesTheCopyAbove?: CaseResult;
  visibleUpdate?: CaseResult;
  visibleUpdateMovesTheInstallation?: CaseResult;
} = {};
const report: {
  earlierInstaller: string;
  newInstaller: string;
  homeFolder: string;
  defaultFolder: string;
  cases: typeof cases;
  passed?: boolean;
  failure?: string | null;
} = { earlierInstaller, newInstaller, homeFolder, defaultFolder, cases };

function check(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function powershell(script: string): string {
  return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
  }).trim();
}

function runInstaller(
  file: string,
  args: string,
  options: { temporaryFolder?: string; onStart?: (processId: number) => void } = {},
): Promise<number> {
  return new Promise((resolvePromise, reject) => {
    const env = options.temporaryFolder
      ? { ...process.env, TEMP: options.temporaryFolder, TMP: options.temporaryFolder }
      : process.env;
    const child = spawn(file, [args], { windowsVerbatimArguments: true, stdio: "ignore", env });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${file} ${args} did not exit; it probably shows a dialog.`));
    }, installerLimitMs);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      resolvePromise(code ?? -1);
    });
    child.once("spawn", () => {
      if (!options.onStart || child.pid === undefined) return;
      try {
        options.onStart(child.pid);
      } catch (error) {
        clearTimeout(timer);
        child.kill();
        reject(error);
      }
    });
  });
}

function readAndCloseMessage(processId: number): string {
  return powershell(`
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class InstallerMessage {
  delegate bool WindowCallback(IntPtr window, IntPtr parameter);
  [DllImport("user32.dll")] static extern bool EnumWindows(WindowCallback callback, IntPtr parameter);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr first, IntPtr second);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern uint GetDlgItemText(IntPtr window, int item, StringBuilder text, int length);
  public static string ReadAndClose(uint wantedProcessId) {
    string found = null;
    EnumWindows((window, parameter) => {
      uint processId;
      GetWindowThreadProcessId(window, out processId);
      if (processId != wantedProcessId) return true;
      var text = new StringBuilder(2048);
      if (GetDlgItemText(window, 0xFFFF, text, text.Capacity) == 0) return true;
      found = text.ToString();
      PostMessage(window, 0x0010, IntPtr.Zero, IntPtr.Zero);
      return false;
    }, IntPtr.Zero);
    return found;
  }
}
'@
    $limit = (Get-Date).AddMinutes(1)
    while ((Get-Date) -lt $limit) {
      $message = [InstallerMessage]::ReadAndClose(${processId})
      if ($message) { $message; exit 0 }
      if (-not (Get-Process -Id ${processId} -ErrorAction SilentlyContinue)) { exit 0 }
      Start-Sleep -Milliseconds 200
    }`);
}

function attachFullDrive(): void {
  runDiskpart([
    `create vdisk file="${fullDriveImage}" maximum=${fullDriveMegabytes} type=expandable`,
    `select vdisk file="${fullDriveImage}"`,
    "attach vdisk",
    "create partition primary",
    "format fs=ntfs quick",
    `assign letter=${fullDrive.slice(0, 1)}`,
  ]);
}

function runDiskpart(commands: string[]): void {
  const script = resolve(".openbot-build/full-temp-drive.txt");
  writeFileSync(script, `${commands.join("\r\n")}\r\n`);
  powershell(`diskpart.exe /s '${script}'
    exit $LASTEXITCODE`);
}

async function detachFullDrive(): Promise<void> {
  if (!existsSync(fullDriveImage)) return;
  runDiskpart([`select vdisk file="${fullDriveImage}"`, "detach vdisk"]);
  await rm(fullDriveImage, { force: true });
}

function waitForAndStopApp(executable: string): boolean {
  const state = powershell(`
    $limit = (Get-Date).AddMinutes(1)
    while ((Get-Date) -lt $limit) {
      $running = Get-Process -Name OpenBot -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq '${executable}' }
      if ($running) {
        $running | ForEach-Object { taskkill.exe /PID $_.Id /T /F 2>&1 | Out-Null }
        'opened'
        exit 0
      }
      Start-Sleep -Milliseconds 200
    }
    exit 0`);
  return state.includes("opened");
}

function registration(): Registration {
  const json = powershell(`
    $entry = $null
    if (Test-Path ${uninstallKey}) {
      $entry = Get-ChildItem ${uninstallKey} | Get-ItemProperty |
        Where-Object { $_.DisplayName -like 'OpenBot*' } | Select-Object -First 1
    }
    $location = $null
    if ($entry) { $location = (Get-ItemProperty -LiteralPath "HKCU:\\Software\\$($entry.PSChildName)" -ErrorAction SilentlyContinue).InstallLocation }
    [pscustomobject]@{ displayName = $entry.DisplayName; uninstallString = $entry.UninstallString; installLocation = $location } |
      ConvertTo-Json -Compress`);
  const value = JSON.parse(json);
  if (!isDynamicRecord(value)) throw new Error("The registry query did not return an object.");
  const text = (key: string) => {
    const entry = value[key];
    return isString(entry) ? entry : null;
  };
  return {
    displayName: text("displayName"),
    uninstallString: text("uninstallString"),
    installLocation: text("installLocation"),
  };
}

function loginItem(): string {
  return powershell(`(Get-ItemProperty -LiteralPath '${runKey}' -ErrorAction SilentlyContinue).'${loginItemName}'`);
}

function setLoginItem(executable: string): void {
  powershell(
    `New-ItemProperty -LiteralPath '${runKey}' -Name '${loginItemName}' -Value '"${executable}"' -PropertyType String -Force | Out-Null`,
  );
}

async function removeEverything(): Promise<void> {
  removeRegistration();
  powershell(`Remove-ItemProperty -LiteralPath '${runKey}' -Name '${loginItemName}' -ErrorAction SilentlyContinue
    exit 0`);
  for (const folder of [homeFolder, defaultFolder]) await rm(folder, { recursive: true, force: true });
}

function removeRegistration(): void {
  const keys = powershell(`
    if (Test-Path ${uninstallKey}) {
      Get-ChildItem ${uninstallKey} | Get-ItemProperty |
        Where-Object { $_.DisplayName -like 'OpenBot*' } | ForEach-Object { $_.PSChildName }
    }`);
  for (const key of keys.split(/\r?\n/u).filter(Boolean)) {
    powershell(`Remove-Item -LiteralPath "${uninstallKey}\\${key}" -Recurse -Force -ErrorAction SilentlyContinue
      Remove-Item -LiteralPath "HKCU:\\Software\\${key}" -Recurse -Force -ErrorAction SilentlyContinue
      exit 0`);
  }
}

async function makeWorkspaces(options: { longPath: boolean }): Promise<string | null> {
  for (const file of workspaceFiles) {
    await mkdir(dirname(join(homeFolder, file)), { recursive: true });
    await writeFile(join(homeFolder, file), `content of ${file}\n`);
  }
  if (!options.longPath) return null;
  let folder = join(homeFolder, "Agents", "demo", "node_modules");
  const name = "index.js";
  while (folder.length + 1 + "package-with-a-long-name".length + 1 + name.length < longPathLength) {
    folder = join(folder, "package-with-a-long-name");
  }
  const file = join(folder, `${"x".repeat(longPathLength - folder.length - 1 - name.length)}${name}`);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, "module.exports = 1;\n");
  return file;
}

async function workspacesIntact(longPathFile: string | null): Promise<string[]> {
  const missing: string[] = [];
  for (const file of workspaceFiles) {
    const path = join(homeFolder, file);
    if (!existsSync(path) || (await readFile(path, "utf8")) !== `content of ${file}\n`) missing.push(file);
  }
  if (longPathFile && !existsSync(longPathFile)) missing.push(longPathFile);
  return missing;
}

function presentAppFiles(folder: string): string[] {
  return appFiles.filter((file) => existsSync(join(folder, file)));
}

async function runEarlierUninstallerAsUpdate(): Promise<number> {
  const copyFolder = await mkdtemp(join(tmpdir(), "openbot-old-uninstaller-"));
  const copy = join(copyFolder, "old-uninstaller.exe");
  await copyFile(join(homeFolder, "Uninstall OpenBot.exe"), copy);
  try {
    return await runInstaller(copy, `/S /KEEP_APP_DATA /currentuser --updated _?=${homeFolder}`);
  } finally {
    await rm(copyFolder, { recursive: true, force: true });
  }
}

async function installEarlierInHomeFolder(): Promise<void> {
  await removeEverything();
  check((await runInstaller(earlierInstaller, `/S /D=${homeFolder}`)) === 0, "The earlier installer failed.");
  check(existsSync(join(homeFolder, "OpenBot.exe")), "The earlier installer did not install in the home folder.");
}

async function normalUpdate(): Promise<void> {
  await removeEverything();
  check((await runInstaller(earlierInstaller, "/S")) === 0, "The earlier installer failed.");
  check(existsSync(join(defaultFolder, "OpenBot.exe")), "The earlier installer did not use the default folder.");
  await makeWorkspaces({ longPath: false });
  const exitCode = await runInstaller(newInstaller, "--updated /S");
  const result = {
    exitCode,
    registration: registration(),
    appFilesInDefaultFolder: presentAppFiles(defaultFolder),
    missingWorkspaceFiles: await workspacesIntact(null),
  };
  cases.normalUpdate = result;
  check(exitCode === 0, `The normal update exited with ${exitCode}.`);
  check(result.registration.installLocation === defaultFolder, "The normal update moved the installation.");
  check(result.appFilesInDefaultFolder.includes("OpenBot.exe"), "The normal update did not install OpenBot.exe.");
  check(result.missingWorkspaceFiles.length === 0, "The normal update changed the workspaces.");
}

async function fullTemporaryDrive(silent = false): Promise<void> {
  await removeEverything();
  check((await runInstaller(earlierInstaller, "/S")) === 0, "The earlier installer failed.");
  const earlier = registration();
  const earlierFiles = presentAppFiles(defaultFolder);
  attachFullDrive();
  try {
    let message = "";
    const exitCode = await runInstaller(newInstaller, silent ? "--updated /S --force-run" : "--updated --force-run", {
      temporaryFolder: `${fullDrive}\\`,
      onStart: (processId) => {
        message = readAndCloseMessage(processId);
      },
    });
    const result = {
      exitCode,
      message,
      temporaryFolder: `${fullDrive}\\`,
      earlierCopyOpened: waitForAndStopApp(join(defaultFolder, "OpenBot.exe")),
      registration: registration(),
      appFilesInDefaultFolder: presentAppFiles(defaultFolder),
      missingWorkspaceFiles: [],
    };
    cases[silent ? "silentUpdateWithFullTemporaryDrive" : "fullTemporaryDrive"] = result;
    check(exitCode === 2, `The update with a full temporary drive exited with ${exitCode}, not 2.`);
    const megabytes = Number(/drive T: to update OpenBot\. Free at least (\d+) MB/u.exec(message)?.[1]);
    check(megabytes > fullDriveMegabytes, `The message does not name the drive and the space: ${message}`);
    check(result.registration.displayName === earlier.displayName, "The stopped update changed the registration.");
    check(result.appFilesInDefaultFolder.length === earlierFiles.length, "The stopped update removed app files.");
    check(result.earlierCopyOpened, "The stopped update did not open the earlier copy.");
  } finally {
    await detachFullDrive();
  }
}

async function temporaryFolderOnOtherDrive(): Promise<void> {
  await removeEverything();
  check((await runInstaller(earlierInstaller, "/S")) === 0, "The earlier installer failed.");
  const earlier = registration();
  await mkdir(otherDriveTemporaryFolder, { recursive: true });
  check(
    otherDriveTemporaryFolder.slice(0, 2).toUpperCase() !== defaultFolder.slice(0, 2).toUpperCase(),
    "The temporary folder is on the drive of the installation.",
  );
  const exitCode = await runInstaller(newInstaller, "--updated /S", { temporaryFolder: otherDriveTemporaryFolder });
  const result = {
    exitCode,
    temporaryFolder: otherDriveTemporaryFolder,
    registration: registration(),
    appFilesInDefaultFolder: presentAppFiles(defaultFolder),
    missingWorkspaceFiles: [],
  };
  cases.temporaryFolderOnOtherDrive = result;
  await rm(otherDriveTemporaryFolder, { recursive: true, force: true });
  check(exitCode === 0, `The update with a temporary folder on another drive exited with ${exitCode}.`);
  check(result.registration.displayName !== earlier.displayName, "The update did not install the new version.");
  check(result.appFilesInDefaultFolder.includes("OpenBot.exe"), "The update did not install OpenBot.exe.");
}

async function earlierUninstallerStops(): Promise<void> {
  await installEarlierInHomeFolder();
  const longPathFile = await makeWorkspaces({ longPath: true });
  const exitCode = await runEarlierUninstallerAsUpdate();
  const result = {
    exitCode,
    longPathLength: longPathFile?.length,
    temporaryFolder: tmpdir(),
    missingWorkspaceFiles: await workspacesIntact(longPathFile),
    appFilesInHomeFolder: presentAppFiles(homeFolder),
  };
  cases.earlierUninstallerStops = result;
  check(exitCode === 2, `The earlier uninstaller exited with ${exitCode}, not 2.`);
  check(result.missingWorkspaceFiles.length === 0, "The earlier uninstaller did not restore the workspaces.");
}

async function earlierUninstallerDeletesWorkspaces(): Promise<void> {
  await installEarlierInHomeFolder();
  await makeWorkspaces({ longPath: false });
  const exitCode = await runEarlierUninstallerAsUpdate();
  const result = { exitCode, missingWorkspaceFiles: await workspacesIntact(null) };
  cases.earlierUninstallerDeletesWorkspaces = result;
  check(exitCode === 0, `The earlier uninstaller exited with ${exitCode}, not 0.`);
  check(result.missingWorkspaceFiles.length === workspaceFiles.length, "The earlier uninstaller kept the workspaces.");
}

async function newInstallerMovesTheInstallation(visible = false): Promise<void> {
  await installEarlierInHomeFolder();
  const longPathFile = await makeWorkspaces({ longPath: true });
  setLoginItem(join(homeFolder, "OpenBot.exe"));
  const exitCode = await runInstaller(newInstaller, visible ? "--updated" : "--updated /S");
  const result = {
    exitCode,
    registration: registration(),
    loginItem: loginItem(),
    appFilesInDefaultFolder: presentAppFiles(defaultFolder),
    appFilesInHomeFolder: presentAppFiles(homeFolder),
    missingWorkspaceFiles: await workspacesIntact(longPathFile),
  };
  cases[visible ? "visibleUpdateMovesTheInstallation" : "newInstallerMovesTheInstallation"] = result;
  check(exitCode === 0, `The new installer exited with ${exitCode}.`);
  check(result.missingWorkspaceFiles.length === 0, `Workspace files are missing: ${result.missingWorkspaceFiles}`);
  check(result.appFilesInDefaultFolder.includes("OpenBot.exe"), "The new installer did not use the default folder.");
  check(result.appFilesInHomeFolder.length === 0, `App files stay in the home folder: ${result.appFilesInHomeFolder}`);
  check(result.registration.installLocation === defaultFolder, "The registry does not name the default folder.");
  check(
    result.registration.uninstallString?.includes(defaultFolder) === true,
    "The uninstall entry does not name the default folder.",
  );
  check(result.loginItem === `"${join(defaultFolder, "OpenBot.exe")}"`, "The login item does not name the new copy.");
}

async function newInstallerRemovesTheCopyAbove(): Promise<void> {
  await removeEverything();
  check((await runInstaller(earlierInstaller, "/S")) === 0, "The earlier installer failed.");
  removeRegistration();
  check((await runInstaller(earlierInstaller, `/S /D=${nestedFolder}`)) === 0, "The earlier installer failed again.");
  check(existsSync(join(defaultFolder, "OpenBot.exe")), "The earlier copy is not in the folder above.");
  check(existsSync(join(nestedFolder, "OpenBot.exe")), "The earlier installer did not use the subfolder.");
  await rm(join(defaultFolder, "ffmpeg.dll"));
  const otherFile = join(defaultFolder, "notes.txt");
  await writeFile(otherFile, "not an app file\n");
  setLoginItem(join(defaultFolder, "OpenBot.exe"));
  const exitCode = await runInstaller(newInstaller, "--updated /S");
  const result = {
    exitCode,
    registration: registration(),
    loginItem: loginItem(),
    appFilesInDefaultFolder: presentAppFiles(defaultFolder),
    appFilesInNestedFolder: presentAppFiles(nestedFolder),
    otherFileKept: existsSync(otherFile),
    missingWorkspaceFiles: [],
  };
  cases.newInstallerRemovesTheCopyAbove = result;
  check(exitCode === 0, `The new installer exited with ${exitCode}.`);
  check(result.registration.installLocation === nestedFolder, "The registry does not name the subfolder.");
  check(result.appFilesInNestedFolder.includes("OpenBot.exe"), "The new installer did not update the subfolder.");
  check(result.appFilesInDefaultFolder.length === 0, `App files stay above: ${result.appFilesInDefaultFolder}`);
  check(result.otherFileKept, "The new installer deleted a file that is not an app file.");
  check(result.loginItem === `"${join(nestedFolder, "OpenBot.exe")}"`, "The login item does not name the new copy.");
}

async function visibleUpdate(): Promise<void> {
  await removeEverything();
  check((await runInstaller(earlierInstaller, "/S")) === 0, "The earlier installer failed.");
  await makeWorkspaces({ longPath: false });
  const exitCode = await runInstaller(newInstaller, "--updated");
  const result = {
    exitCode,
    registration: registration(),
    appFilesInDefaultFolder: presentAppFiles(defaultFolder),
    missingWorkspaceFiles: await workspacesIntact(null),
  };
  cases.visibleUpdate = result;
  check(exitCode === 0, `The visible update exited with ${exitCode}.`);
  check(result.registration.installLocation === defaultFolder, "The visible update moved the installation.");
  check(result.appFilesInDefaultFolder.includes("OpenBot.exe"), "The visible update did not install OpenBot.exe.");
  check(result.missingWorkspaceFiles.length === 0, "The visible update changed the workspaces.");
}

let failure: unknown = null;
try {
  for (const step of [
    () => fullTemporaryDrive(true),
    () => fullTemporaryDrive(),
    temporaryFolderOnOtherDrive,
    normalUpdate,
    earlierUninstallerStops,
    earlierUninstallerDeletesWorkspaces,
    () => newInstallerMovesTheInstallation(),
    newInstallerRemovesTheCopyAbove,
    visibleUpdate,
    () => newInstallerMovesTheInstallation(true),
  ]) {
    await step();
  }
} catch (error) {
  failure = error;
} finally {
  report.passed = failure === null;
  report.failure = failure instanceof Error ? failure.message : failure === null ? null : String(failure);
  await mkdir(dirname(reportPath), { recursive: true });
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  await removeEverything();
}
logger.info("Windows home install update report", { path: reportPath, passed: report.passed, failure: report.failure });
if (failure) throw failure;
