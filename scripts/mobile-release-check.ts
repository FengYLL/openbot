import { execFile } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs, promisify } from "node:util";
import { isOneOf } from "@openbot/contracts/runtime-values";
import { appVersion, versionState } from "./mobile-release-steps";
import { appleAppId, MOBILE_APP_ID, playTracks, StoreApiError, testFlightState } from "./mobile-store-api";
import {
  MOBILE_CHANGELOG,
  MOBILE_STORE_NAMES,
  MOBILE_STORES,
  MOBILE_VERSION_FILES,
  type MobileStore,
  releaseNotesProblems,
  SKIPPED,
} from "./release-notes";

const run = promisify(execFile);
const ROOT = resolve(import.meta.dirname, "..");
const MOBILE = join(ROOT, "apps/mobile");
const WIDGETS = join(ROOT, "node_modules/expo-widgets/scripts");
const STORE_TIMEOUT_MS = 45 * 60_000;
const STORE_INTERVAL_MS = 30_000;
const WEAR_VERSION_CODE_BASE = 100_000_000;
const COMMAND_BUFFER = 256 * 1024 * 1024;
const PLAY_TRACKS = {
  internal: { phone: ["internal", "qa"], wear: ["wear:internal", "wear:qa"] },
  alpha: { phone: ["alpha"], wear: ["wear:alpha"] },
} as const;

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    platform: { type: "string" },
    track: { type: "string", default: "internal" },
    wear: { type: "boolean", default: false },
    build: { type: "string" },
    "expect-version": { type: "string" },
  },
});

function report(line: string): void {
  process.stdout.write(`${line}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
}

function stores(): readonly MobileStore[] {
  if (options.platform === "all") return MOBILE_STORES;
  if (isOneOf(MOBILE_STORES, options.platform)) return [options.platform];
  throw new Error("Give --platform ios, android or all.");
}

function playTrack(kind: "phone" | "wear"): readonly string[] {
  if (options.track !== "internal" && options.track !== "alpha") throw new Error("Give --track internal or alpha.");
  return PLAY_TRACKS[options.track][kind];
}

function checkVersion(): string[] {
  const version = appVersion();
  const wanted = options["expect-version"];
  const changelog = readFileSync(join(ROOT, MOBILE_CHANGELOG), "utf8");
  const problems = releaseNotesProblems(changelog, version, { storeReview: true });
  if (wanted && wanted !== version) {
    problems.push(`${MOBILE_VERSION_FILES[0]} has version ${version}, but this release is for ${wanted}.`);
  }
  const packageVersion = JSON.parse(readFileSync(join(ROOT, MOBILE_VERSION_FILES[1]), "utf8")).version;
  if (packageVersion !== version) problems.push(`${MOBILE_VERSION_FILES.join(" and ")} must have the same version.`);
  if (problems.length > 0) return problems;
  const { dates } = versionState(changelog, version);
  for (const store of stores()) {
    const state = dates[store];
    if (state === SKIPPED) problems.push(`${version} is marked as skipped on ${MOBILE_STORE_NAMES[store]}.`);
    else if (state !== undefined) {
      problems.push(
        `${version} is already out on ${MOBILE_STORE_NAMES[store]}. Prepare a new version first: bun run mobile:release:patch.`,
      );
    }
  }
  if (problems.length === 0) report(`Version ${version}: the notes are ready.`);
  return problems;
}

async function checkApple(): Promise<string[]> {
  await appleAppId();
  report(`App Store Connect: the key works and sees ${MOBILE_APP_ID}.`);
  return [];
}

async function checkPlay(): Promise<string[]> {
  const tracks = await playTracks();
  const kinds = options.wear ? (["phone", "wear"] as const) : (["phone"] as const);
  const missing = kinds.filter((kind) => !playTrack(kind).some((name) => tracks.has(name)));
  if (missing.length === 0) report(`Google Play: the key works and the ${options.track} track exists.`);
  return missing.map(
    (kind) =>
      `Google Play has no ${playTrack(kind).join(" or ")} track. It has ${[...tracks.keys()].join(", ")}. Add it in Play Console, or release without it.`,
  );
}

async function checkBundles(): Promise<string[]> {
  const problems: string[] = [];
  for (const store of stores()) {
    const directory = await mkdtemp(join(tmpdir(), "openbot-mobile-bundle-"));
    const steps = [
      {
        name: "widget bundle",
        output: join(directory, "widgets.bundle"),
        command: "node",
        args: [join(WIDGETS, "build-bundle.mjs"), MOBILE, store, join(directory, "widgets.bundle")],
      },
      {
        name: "widget layouts",
        output: join(directory, "widgets.json"),
        command: "node",
        args: [join(WIDGETS, "build-layout-registry.mjs"), MOBILE, store, join(directory, "widgets.json")],
      },
      {
        name: "app bundle",
        output: join(directory, "export/metadata.json"),
        command: join(ROOT, "node_modules/.bin/expo"),
        args: ["export", "--platform", store, "--output-dir", join(directory, "export")],
      },
    ];
    try {
      for (const { name, output, command, args } of steps) {
        const startedAt = Date.now();
        try {
          await run(command, args, {
            cwd: MOBILE,
            maxBuffer: COMMAND_BUFFER,
            env: {
              ...process.env,
              EXPO_PUBLIC_APP_ENV: "production",
              NODE_ENV: "production",
              EXPO_NO_BUNDLE_SPLITTING: "1",
            },
          });
          if (!existsSync(output) || statSync(output).size === 0) throw new Error(`${name} wrote no file.`);
          report(`${MOBILE_STORE_NAMES[store]} ${name}: ${Math.round((Date.now() - startedAt) / 1000)} s.`);
        } catch (error) {
          problems.push(
            `${MOBILE_STORE_NAMES[store]} ${name}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
  return problems;
}

async function storeState(store: MobileStore, version: string, build: string, appId: string): Promise<string> {
  if (store === "ios") return (await testFlightState(appId, version, build)) ?? "NOT_LISTED";
  const tracks = await playTracks();
  const versionCode = options.wear ? String(WEAR_VERSION_CODE_BASE + Number(build)) : build;
  const release = playTrack(options.wear ? "wear" : "phone")
    .flatMap((name) => tracks.get(name) ?? [])
    .find(({ versionCodes }) => versionCodes.includes(versionCode));
  return release?.status ?? "NOT_LISTED";
}

async function waitForStore(): Promise<string[]> {
  const [store, ...others] = stores();
  const { build } = options;
  if (!store || others.length > 0 || !build || !/^\d+$/u.test(build)) {
    throw new Error("Give --platform ios or android, and --build with the build number.");
  }
  const version = appVersion();
  const name = options.wear ? "Wear OS" : MOBILE_STORE_NAMES[store];
  const appId = store === "ios" ? await appleAppId() : "";
  const deadline = Date.now() + STORE_TIMEOUT_MS;
  let state = "";
  while (Date.now() < deadline) {
    try {
      state = await storeState(store, version, build, appId);
    } catch (error) {
      if (error instanceof StoreApiError && error.status >= 400 && error.status < 500 && error.status !== 429)
        throw error;
      state = error instanceof Error ? error.message : String(error);
    }
    process.stdout.write(`${new Date().toISOString()} ${name} build ${build}: ${state}\n`);
    if (state === "VALID" || state === "completed" || state === "draft") {
      const place = store === "ios" ? "TestFlight" : `Google Play (${options.track}, ${state})`;
      report(`OpenBot ${version} for ${name}, build ${build}, is on ${place}.`);
      return [];
    }
    if (state === "INVALID" || state === "FAILED" || state === "halted") {
      return [`${name} refused build ${build}: ${state}.`];
    }
    await new Promise((done) => setTimeout(done, STORE_INTERVAL_MS));
  }
  return [`${name} build ${build} is not ready after 45 minutes. Last state: ${state}.`];
}

const COMMANDS: Record<string, () => string[] | Promise<string[]>> = {
  version: checkVersion,
  apple: checkApple,
  play: checkPlay,
  bundle: checkBundles,
  wait: waitForStore,
};

const command = COMMANDS[positionals[0] ?? ""];
if (!command) throw new Error(`Give one of: ${Object.keys(COMMANDS).join(", ")}.`);
const problems = await command();
for (const problem of problems) {
  report(`- ${problem}`);
  if (process.env.GITHUB_ACTIONS) process.stdout.write(`::error::${problem.replaceAll("\n", "%0A")}\n`);
}
process.exitCode = problems.length > 0 ? 1 : 0;
