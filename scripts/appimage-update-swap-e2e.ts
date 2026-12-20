import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AppImageUpdater } from "electron-updater";

type InstallResult = { installed: boolean; error: string | null };
type CaseReport = InstallResult & { desktop: string[]; started: string[] };

const OUT = resolve(import.meta.dirname, "../.openbot-build/appimage-update-swap-e2e");

class RecordingAppImageUpdater extends AppImageUpdater {
  readonly started: string[] = [];
  readonly errors: string[] = [];
  readonly renamedTo: string[] = [];
  readonly #download: string;

  constructor(download: string, appRoot: string) {
    super(null, {
      version: "0.91.0",
      name: "OpenBot",
      isPackaged: true,
      appUpdateConfigPath: join(appRoot, "app-update.yml"),
      userDataPath: appRoot,
      baseCachePath: appRoot,
      whenReady: () => Promise.resolve(),
      relaunch: () => undefined,
      quit: () => undefined,
      onQuit: () => undefined,
    });
    this.#download = download;
    this.logger = null;
    this.on("appimage-filename-updated", (path) => this.renamedTo.push(path));
  }

  protected override get installerPath(): string {
    return this.#download;
  }

  protected override dispatchError(error: Error): void {
    this.errors.push(error.message);
  }

  protected override spawnLog(command: string): Promise<boolean> {
    this.started.push(command);
    return Promise.resolve(true);
  }

  installOver(appImage: string): InstallResult {
    process.env.APPIMAGE = appImage;
    try {
      return {
        installed: this.doInstall({ isSilent: true, isForceRunAfter: true, isAdminRightsRequired: false }),
        error: null,
      };
    } catch (error) {
      return { installed: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
}

function setUp(root: string, name: string) {
  const desktop = join(root, name, "Desktop");
  const pending = join(root, name, "cache", "pending");
  mkdirSync(desktop, { recursive: true });
  mkdirSync(pending, { recursive: true });
  return { desktop, pending };
}

const root = await mkdtemp(join(tmpdir(), "openbot-appimage-swap-"));
const report: Record<"missingDownload" | "newVersionName" | "customName", CaseReport | null> = {
  missingDownload: null,
  newVersionName: null,
  customName: null,
};
try {
  {
    const { desktop, pending } = setUp(root, "missing-download");
    const appImage = join(desktop, "OpenBot-0.91.0-x86_64.AppImage");
    writeFileSync(appImage, "old", { mode: 0o755 });
    const updater = new RecordingAppImageUpdater(join(pending, "OpenBot-0.92.0-x86_64.AppImage"), root);
    const result = updater.installOver(appImage);
    assert.notEqual(result.error, null, "a missing download must fail the install");
    assert.equal(readFileSync(appImage, "utf8"), "old", "the installed AppImage must stay");
    assert.deepEqual(readdirSync(desktop), ["OpenBot-0.91.0-x86_64.AppImage"], "no staged file may stay");
    assert.deepEqual(updater.started, []);
    report.missingDownload = { ...result, desktop: readdirSync(desktop), started: updater.started };
  }
  {
    const { desktop, pending } = setUp(root, "new-version-name");
    const appImage = join(desktop, "OpenBot-0.91.0-x86_64.AppImage");
    const download = join(pending, "OpenBot-0.92.0-x86_64.AppImage");
    writeFileSync(appImage, "old", { mode: 0o755 });
    writeFileSync(download, "new", { mode: 0o644 });
    const updater = new RecordingAppImageUpdater(download, root);
    const result = updater.installOver(appImage);
    const installed = join(desktop, "OpenBot-0.92.0-x86_64.AppImage");
    assert.equal(result.installed, true, result.error ?? "install did not finish");
    assert.deepEqual(readdirSync(desktop), ["OpenBot-0.92.0-x86_64.AppImage"]);
    assert.equal(readFileSync(installed, "utf8"), "new");
    assert.equal(statSync(installed).mode & 0o777, 0o755);
    assert.equal(existsSync(download), false, "the download must not stay in the cache");
    assert.deepEqual(updater.renamedTo, [installed]);
    assert.deepEqual(updater.started, [installed]);
    report.newVersionName = { ...result, desktop: readdirSync(desktop), started: updater.started };
  }
  {
    const { desktop, pending } = setUp(root, "custom-name");
    const appImage = join(desktop, "OpenBot.AppImage");
    const download = join(pending, "OpenBot-0.92.0-x86_64.AppImage");
    writeFileSync(appImage, "old", { mode: 0o755 });
    writeFileSync(download, "new", { mode: 0o644 });
    const updater = new RecordingAppImageUpdater(download, root);
    const result = updater.installOver(appImage);
    assert.equal(result.installed, true, result.error ?? "install did not finish");
    assert.deepEqual(readdirSync(desktop), ["OpenBot.AppImage"]);
    assert.equal(readFileSync(appImage, "utf8"), "new");
    assert.equal(statSync(appImage).mode & 0o777, 0o755);
    assert.deepEqual(updater.renamedTo, []);
    assert.deepEqual(updater.started, [appImage]);
    report.customName = { ...result, desktop: readdirSync(desktop), started: updater.started };
  }
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify({ passed: true, ...report }, null, 2)}\n`);
  process.stdout.write(`PASS ${join(OUT, "report.json")}\n`);
} finally {
  await rm(root, { recursive: true, force: true });
}
