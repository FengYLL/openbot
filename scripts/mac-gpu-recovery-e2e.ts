import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Schema } from "effect";
import { buildDesktopProbe, reportDesktopProbe, startDesktopProbe } from "./desktop-probe";

const OUT = join(resolve(import.meta.dirname, ".."), ".openbot-build", "mac-gpu-recovery-e2e");
const RUN_LIMIT_MS = 240_000;

if (process.platform !== "darwin") {
  process.stdout.write("SKIP: the graphics recovery is for macOS\n");
  process.exit(0);
}

const Play = Schema.Struct({ graphics: Schema.Boolean, waitHint: Schema.Boolean });
const decodeRun = Schema.decodeUnknownSync(
  Schema.Struct({
    first: Play,
    afterStops: Play,
    last: Play,
    secondsWithoutGraphics: Schema.Number,
    gpuStops: Schema.Number,
    gpuCompositing: Schema.String,
    page: Schema.String,
  }),
);
type Run = ReturnType<typeof decodeRun>;

await mkdir(OUT, { recursive: true });
const root = await mkdtemp(join(tmpdir(), "openbot-mac-gpu-"));
const bundle = join(root, "mac-gpu-recovery-electron.mjs");
const steps: ({ step: string } & Run)[] = [];
let error: string | undefined;

try {
  buildDesktopProbe("mac-gpu-recovery", bundle);
  const settled = await Promise.allSettled([
    check("without the recovery, 3D stays off", { recovery: "off", crashes: 4, waitMs: 150_000 }, (run) => {
      assert.equal(run.last.graphics, false);
      assert.equal(run.last.waitHint, false);
    }),
    check("with the recovery, 3D returns by itself", { recovery: "on", crashes: 4, waitMs: 180_000 }, (run) => {
      assert.equal(run.afterStops.graphics, false, "Chromium blocks 3D for pages for a short time");
      assert.equal(run.afterStops.waitHint, true, "the game test tells the agent to wait");
      assert.equal(run.last.graphics, true, "3D returns with no restart");
      assert.equal(run.last.waitHint, false);
      assert.equal(run.gpuCompositing, "enabled");
    }),
    check("after too many failures, the app draws on the CPU", { recovery: "on", crashes: 7, waitMs: 0 }, (run) => {
      assert.equal(run.gpuCompositing, "disabled_software");
      assert.equal(run.last.graphics, false);
      assert.equal(run.last.waitHint, false, "the game test does not promise 3D that does not return");
    }),
  ]);
  const failed = settled.flatMap((result) => (result.status === "rejected" ? [String(result.reason)] : []));
  if (failed.length > 0) error = failed.join("\n");
} catch (cause) {
  error = String(cause);
} finally {
  await rm(root, { recursive: true, force: true });
  await reportDesktopProbe(OUT, { passed: error === undefined, steps, error });
}

async function check(
  step: string,
  { recovery, crashes, waitMs }: { recovery: "on" | "off"; crashes: number; waitMs: number },
  verify: (run: Run) => void,
): Promise<void> {
  const name = `${recovery}-${crashes}`;
  const readyFile = join(root, `${name}.json`);
  const probe = startDesktopProbe({
    bundle,
    userData: join(root, name),
    readyFile,
    log: join(OUT, `${name}.log`),
    switches: [`--recovery=${recovery}`, `--crashes=${crashes}`, `--wait-for-graphics-ms=${waitMs}`],
  });
  const limit = setTimeout(() => probe.child.kill("SIGKILL"), RUN_LIMIT_MS);
  await probe.exited;
  clearTimeout(limit);
  assert.ok(existsSync(readyFile), `${step}: the app stopped before its report`);
  const run = decodeRun(JSON.parse(readFileSync(readyFile, "utf8")));
  steps.push({ step, ...run });
  assert.equal(run.first.graphics, true, `${step}: 3D works at the start`);
  assert.equal(run.gpuStops, crashes, `${step}: each GPU process stop is counted`);
  assert.equal(run.page, "OpenBot", `${step}: the app window still works`);
  verify(run);
}
