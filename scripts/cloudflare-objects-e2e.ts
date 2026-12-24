import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { build, type Metafile } from "esbuild";
import type { Unstable_RawConfig } from "wrangler";
import {
  bindBuiltMainToObjects,
  builtConfigPath,
  deployObjectsWorker,
  OBJECT_CLASSES,
  objectSecrets,
  objectsWorkerConfig,
  objectsWrangler,
  type WranglerRun,
} from "./auth-api-objects-worker";
import { assertApiFiles } from "./cloudflare-api-packages";

const root = resolve(import.meta.dirname, "..");
const output = join(root, ".openbot-build/cloudflare-objects-e2e");
mkdirSync(output, { recursive: true });
const api = mkdtempSync(join(output, "api-"));
const config = builtConfigPath(api);
const entry = join(api, "src/objects-entry.ts");
const built: Unstable_RawConfig = {
  name: "test-account",
  compatibility_date: "2026-01-01",
  durable_objects: { bindings: OBJECT_CLASSES.map((class_name) => ({ name: class_name, class_name })) },
};
const bundle = objectsWrangler(root, api, { ...process.env, WRANGLER_SEND_METRICS: "false" });
const version = { version_id: "00000000-0000-4000-8000-000000000001", percentage: 100 };
let versions = [version];
let activeTag: string | undefined;
let deployments = 0;
const checks: { name: string; deployed: boolean }[] = [];
const run: WranglerRun = async (args, label) => {
  if (args[0] === "deployments") {
    if (!versions.length) throw new Error("Cannot read the deployment.");
    return JSON.stringify({ versions });
  }
  if (args[0] === "versions") {
    assert.equal(args[2], version.version_id);
    return JSON.stringify({ annotations: { "workers/tag": activeTag } });
  }
  assert.equal(args[0], "deploy");
  if (args.includes("--dry-run")) return bundle(args, label);
  const path = args[args.indexOf("--config") + 1];
  assert.ok(path);
  const worker: Unstable_RawConfig = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(worker.name, "test-account-objects");
  assert.ok(worker.migrations?.some((migration) => migration.tag === "objects-transfer-v1"));
  assert.ok(args.includes("--secrets-file"));
  if (args.includes("--var")) {
    assert.ok(!args.includes("--tag"));
    activeTag = undefined;
  } else {
    assert.ok(args.includes("--tag"));
    activeTag = args[args.indexOf("--tag") + 1];
    assert.ok(activeTag && !activeTag.includes("test-secret"));
  }
  deployments++;
  return "";
};

async function check(name: string, deployed: boolean, secret = "test-secret", args = ["--message", name]) {
  const count = deployments;
  writeFileSync(config, JSON.stringify(built));
  const secrets = objectSecrets((key) => (key.startsWith("APNS_") ? undefined : secret));
  await deployObjectsWorker(api, secrets, run, args);
  assert.equal(deployments - count, Number(deployed), name);
  bindBuiltMainToObjects(api);
  const main: Unstable_RawConfig = JSON.parse(readFileSync(config, "utf8"));
  const bindings = main.durable_objects?.bindings;
  assert.equal(bindings?.length, OBJECT_CLASSES.length);
  assert.ok(bindings?.every((binding) => binding.script_name === "test-account-objects"));
  checks.push({ name, deployed });
}

function writeWorker(status: number) {
  const classes = OBJECT_CLASSES.map((name) => `export class ${name} {}`);
  writeFileSync(
    entry,
    [...classes, `export default { fetch: () => new Response(null, {status:${status}}) }`].join("\n"),
  );
}

async function readImports(worker: string, configPath: string, workerEntry: string): Promise<Metafile> {
  const metadata = join(api, `${worker}-metadata.json`);
  await bundle(
    ["deploy", "--dry-run", "--config", configPath, "--outdir", join(api, `${worker}-bundle`), "--metafile", metadata],
    `Read the imports of ${worker}`,
  );
  const metafile: Metafile = JSON.parse(readFileSync(metadata, "utf8"));
  const files = Object.keys(metafile.inputs).map((name) => resolve(dirname(configPath), name));
  assert.ok(files.includes(join(root, workerEntry)), `${worker} has no ${workerEntry}`);
  assertApiFiles(worker, files);
  return metafile;
}

async function checkBuildConfigImports() {
  const config = "apps/auth-api/vite.config.ts";
  const { metafile } = await build({
    absWorkingDir: root,
    entryPoints: [config],
    bundle: true,
    format: "esm",
    metafile: true,
    platform: "node",
    write: false,
    plugins: [
      {
        name: "external-packages",
        setup({ onResolve }) {
          onResolve({ filter: /^[^./]/ }, ({ kind, path }) =>
            kind === "entry-point" || path.startsWith("@openbot/") ? undefined : { external: true },
          );
        },
      },
    ],
  });
  const files = Object.keys(metafile.inputs);
  assert.ok(files.includes(config));
  assertApiFiles("The account build configuration", files);
}

async function checkObjectImports() {
  const worker = objectsWorkerConfig({ ...built, compatibility_flags: ["nodejs_compat"] }, join(root, "apps/auth-api"));
  const path = join(api, "objects.json");
  writeFileSync(path, JSON.stringify(worker));
  const { outputs } = await readImports("objects", path, "apps/auth-api/src/objects-entry.ts");
  const inputs = Object.values(outputs).flatMap((output) =>
    Object.entries(output.inputs).flatMap(([name, data]) => (data.bytesInOutput ? [name.replaceAll("\\", "/")] : [])),
  );
  assert.ok(inputs.some((name) => name.endsWith("apps/auth-api/src/objects-entry.ts")));
  const unrelated = [
    "packages/contracts/src/ipc-endpoints.ts",
    "packages/contracts/src/agent-providers.ts",
    "packages/i18n/src/messages/en/source.ts",
  ];
  assert.deepEqual(
    inputs.filter((name) => unrelated.some((path) => name.endsWith(path))),
    [],
  );
  return { inputs: inputs.length, excluded: unrelated };
}

function selectDeployments(hold: string) {
  const { status, stdout } = spawnSync("bun", [join(root, "scripts/cloudflare-deploy-targets.ts")], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, CLOUDFLARE_DEPLOY_HOLD: hold },
  });
  return { status, selected: stdout.trim().split("\n") };
}

function checkDeployHold() {
  const deployAll = { status: 0, selected: ["api=true", "landing=true", "web=true"] };
  const holds = [
    { hold: "", expected: deployAll },
    { hold: "openbot-auth-api", expected: { status: 0, selected: ["api=false", "landing=true", "web=true"] } },
    { hold: "openbot-auth-api-objects", expected: { status: 0, selected: ["api=false", "landing=true", "web=true"] } },
    {
      hold: "openbot-landing, openbot-web",
      expected: { status: 0, selected: ["api=true", "landing=false", "web=false"] },
    },
    { hold: "openbot-unknown", expected: { status: 1, selected: [""] } },
  ];
  for (const { hold, expected } of holds) assert.deepEqual(selectDeployments(hold), expected, hold);
  return holds;
}

try {
  const holds = checkDeployHold();
  mkdirSync(join(api, "dist/server"), { recursive: true });
  mkdirSync(join(api, "src"));
  await checkBuildConfigImports();
  const imports = await checkObjectImports();
  await readImports(
    "email-relay",
    join(root, "apps/auth-api/wrangler.email-relay.jsonc"),
    "apps/auth-api/src/email-relay-entry.ts",
  );
  await readImports("site-router", join(root, "apps/site-router/wrangler.jsonc"), "apps/site-router/src/index.ts");
  writeWorker(404);
  await check("First deployment without a tag", true);
  await check("Same bundle with a different commit", false);
  writeWorker(403);
  await check("Changed code", true);
  built.vars = { ROUTE: "changed" };
  await check("Changed configuration", true);
  await check("Rotated secret", true, "rotated-test-secret");
  versions = [
    { ...version, percentage: 50 },
    { ...version, percentage: 50 },
  ];
  await check("Split deployment", true, "rotated-test-secret");
  versions = [version];
  await check("Extra deployment option", true, "rotated-test-secret", ["--var", "ROUTE:other"]);
  await check("Return to standard options", true, "rotated-test-secret");
  versions = [];
  await check("Deployment status unavailable", true, "rotated-test-secret");
  writeFileSync(join(output, "report.json"), `${JSON.stringify({ checks, deployments, imports, holds }, null, 2)}\n`);
  process.stdout.write("Objects Worker deployment checks passed.\n");
} finally {
  rmSync(api, { recursive: true, force: true });
}
