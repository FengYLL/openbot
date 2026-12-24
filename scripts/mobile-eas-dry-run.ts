#!/usr/bin/env bun
import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { type DynamicRecord, isDynamicRecord, isString } from "@openbot/contracts/runtime-values";

const run = promisify(execFile);
const ROOT = resolve(import.meta.dirname, "..");
const MOBILE = join(ROOT, "apps/mobile");
const EAS_JSON = join(MOBILE, "eas.json");
const EAS_CLI = "eas-cli@24.1.2";
const COMMAND_BUFFER = 256 * 1024 * 1024;
const TEAM_PREFIX = /\$\((?:AppIdentifierPrefix|TeamIdentifierPrefix)\)/gu;

function finish(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((done, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", (code) => done(code ?? 1));
  });
}

function missingEntitlements(wanted: DynamicRecord, granted: DynamicRecord, prefix: string): string[] {
  return Object.entries(wanted).flatMap(([key, value]) => {
    if (value === false) return [];
    const allowed = granted[key];
    if (allowed === undefined) return [key];
    if (!Array.isArray(value) || !Array.isArray(allowed)) return [];
    const patterns = allowed.filter(isString);
    return value
      .filter(isString)
      .map((entry) => entry.replace(TEAM_PREFIX, `${prefix}.`))
      .filter(
        (entry) =>
          !patterns.some((pattern) =>
            pattern.endsWith("*") ? entry.startsWith(pattern.slice(0, -1)) : pattern === entry,
          ),
      )
      .map((entry) => `${key} ${entry}`);
  });
}

interface SigningProfile {
  entitlements: DynamicRecord;
  prefix: string;
}

async function plistJson(path: string, key?: string): Promise<DynamicRecord> {
  const args = key ? ["-extract", key, "json", "-o", "-", path] : ["-convert", "json", "-o", "-", path];
  const parsed = JSON.parse((await run("plutil", args)).stdout);
  return isDynamicRecord(parsed) ? parsed : {};
}

async function targetEntitlements(project: string, target: string): Promise<DynamicRecord> {
  const { stdout } = await run(
    "xcodebuild",
    ["-project", project, "-target", target, "-configuration", "Release", "-showBuildSettings", "-json"],
    { maxBuffer: COMMAND_BUFFER },
  );
  const listed = JSON.parse(stdout);
  const [entry] = Array.isArray(listed) ? listed.filter(isDynamicRecord) : [];
  const settings = entry && isDynamicRecord(entry.buildSettings) ? entry.buildSettings : {};
  const file = settings.CODE_SIGN_ENTITLEMENTS;
  if (!isString(file) || file === "" || !isString(settings.SRCROOT)) return {};
  return plistJson(resolve(settings.SRCROOT, file));
}

async function signingProfile(target: string, profile: string, directory: string): Promise<SigningProfile> {
  const signed = join(directory, `${target}.mobileprovision`);
  const plain = join(directory, `${target}.plist`);
  await writeFile(signed, Buffer.from(profile, "base64"));
  writeFileSync(plain, (await run("security", ["cms", "-D", "-i", signed])).stdout);
  const prefix = (await run("plutil", ["-extract", "ApplicationIdentifierPrefix.0", "raw", "-o", "-", plain])).stdout;
  return { entitlements: await plistJson(plain, "Entitlements"), prefix: prefix.trim() };
}

function isIosBuild(input: unknown): boolean {
  return isDynamicRecord(input) && isDynamicRecord(input.job) && input.job.platform === "ios";
}

function iosCredentials(input: unknown): [string, string][] {
  const job = isDynamicRecord(input) && isDynamicRecord(input.job) ? input.job : {};
  const secrets = isDynamicRecord(job.secrets) ? job.secrets : {};
  const credentials = isDynamicRecord(secrets.buildCredentials) ? secrets.buildCredentials : {};
  return Object.entries(credentials).flatMap(([target, value]) =>
    isDynamicRecord(value) && isString(value.provisioningProfileBase64)
      ? [[target, value.provisioningProfileBase64]]
      : [],
  );
}

async function checkSigning(input: unknown, project: string): Promise<string[]> {
  const targets = iosCredentials(input);
  if (targets.length === 0) return ["EAS gave no provisioning profile."];
  const directory = await mkdtemp(join(tmpdir(), "openbot-profiles-"));
  try {
    const problems: string[] = [];
    for (const [target, profile] of targets) {
      const { entitlements, prefix } = await signingProfile(target, profile, directory);
      const missing = missingEntitlements(await targetEntitlements(project, target), entitlements, prefix);
      process.stdout.write(`Signing of ${target}: ${missing.length === 0 ? "ready" : missing.join(", ")}\n`);
      problems.push(
        ...missing.map(
          (name) =>
            `The provisioning profile of ${target} does not permit ${name}. Run \`bunx eas-cli credentials -p ios\` in apps/mobile and make a new profile.`,
        ),
      );
    }
    return problems;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function asBuildPlugin(encodedInput: string): Promise<number> {
  const workingdir = await mkdtemp(join(tmpdir(), "openbot-eas-dry-run-"));
  const input = JSON.parse(Buffer.from(encodedInput, "base64").toString("utf8"));
  const plugin = process.env.OPENBOT_EAS_PLUGIN ?? "";
  try {
    const code = await finish("npx", ["-y", plugin], process.cwd(), {
      ...process.env,
      EAS_LOCAL_BUILD_PLUGIN_PATH: undefined,
      EAS_LOCAL_BUILD_SKIP_NATIVE_BUILD: "1",
      EAS_LOCAL_BUILD_SKIP_CLEANUP: "1",
      EAS_LOCAL_BUILD_WORKINGDIR: workingdir,
    });
    const ios = join(workingdir, "build/apps/mobile/ios");
    const stoppedAtIosCompile = isIosBuild(input) && existsSync(join(ios, "Gymfile"));
    if (code !== 0 && !stoppedAtIosCompile) return code;
    if (!isIosBuild(input)) return 0;
    const project = join(ios, "OpenBot.xcodeproj");
    if (!existsSync(project)) throw new Error(`The dry run made no iOS project at ${project}.`);
    const problems = await checkSigning(input, project);
    for (const problem of problems) process.stdout.write(`::error::${problem}\n`);
    return problems.length > 0 ? 1 : 0;
  } finally {
    await rm(workingdir, { recursive: true, force: true });
  }
}

function withoutBuildNumbers(source: string): string {
  const config = JSON.parse(source);
  if (!isDynamicRecord(config) || !isDynamicRecord(config.build)) throw new Error("eas.json has no build profiles.");
  const build = Object.fromEntries(
    Object.entries(config.build).map(([name, profile]) => [
      name,
      isDynamicRecord(profile) && "autoIncrement" in profile ? { ...profile, autoIncrement: false } : profile,
    ]),
  );
  return `${JSON.stringify({ ...config, build }, null, 2)}\n`;
}

async function pluginVersion(): Promise<string> {
  const { stdout } = await run("npm", ["view", EAS_CLI, "dependencies.@expo/eas-build-job"]);
  const version = stdout.trim();
  if (!/^\d+\.\d+\.\d+$/u.test(version)) throw new Error(`${EAS_CLI} has no exact build job version.`);
  return `eas-cli-local-build-plugin@${version}`;
}

async function main(): Promise<number> {
  const [platform, profile = "production"] = process.argv.slice(2);
  if (platform !== "ios" && platform !== "android") throw new Error("Give ios or android, and a build profile.");
  if (!process.env.CI) throw new Error("The dry run changes eas.json while it runs. It runs only in CI.");
  const original = readFileSync(EAS_JSON, "utf8");
  writeFileSync(EAS_JSON, withoutBuildNumbers(original));
  try {
    return await finish(
      "bunx",
      [EAS_CLI, "build", "--platform", platform, "--profile", profile, "--local", "--non-interactive"],
      MOBILE,
      {
        ...process.env,
        EAS_LOCAL_BUILD_PLUGIN_PATH: import.meta.filename,
        OPENBOT_EAS_PLUGIN: await pluginVersion(),
        EAS_BUILD_DISABLE_BUNDLE_JAVASCRIPT_STEP: "1",
      },
    );
  } finally {
    writeFileSync(EAS_JSON, original);
  }
}

if (import.meta.main) {
  const pluginInput = process.env.EAS_LOCAL_BUILD_PLUGIN_INPUT;
  process.exitCode = pluginInput ? await asBuildPlugin(pluginInput) : await main();
}
