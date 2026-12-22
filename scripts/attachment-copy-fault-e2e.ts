import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { redactText } from "@openbot/logging";

const repository = resolve(import.meta.dirname, "..");
const directory = join(repository, ".openbot-build");
const artifact = join(directory, "attachment-copy-fault-e2e.json");
const electron = String(createRequire(import.meta.url)("electron"));

await mkdir(directory, { recursive: true });
const root = await mkdtemp(join(tmpdir(), "openbot-attachment-copy-fault-"));
try {
  const child = join(root, "child.mjs");
  const reportPath = join(root, "report.json");
  execFileSync(
    process.execPath,
    [
      "build",
      join(import.meta.dirname, "attachment-copy-fault-e2e-child.ts"),
      "--target=node",
      "--format=esm",
      "--external=electron",
      `--outfile=${child}`,
    ],
    { cwd: repository, stdio: "pipe" },
  );
  const result = spawnSync(electron, [child, join(root, "data"), reportPath], {
    encoding: "utf8",
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    timeout: 60_000,
  });
  if (result.status !== 0) throw new Error(result.stderr || result.error?.message || "The child process failed.");
  const report = JSON.parse(await readFile(reportPath, "utf8"));
  const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", cwd: repository }).trim();
  const implementation = await readFile(join(repository, "src/backend/attachment-files.ts"));
  const implementationSha256 = createHash("sha256").update(implementation).digest("hex");
  await writeFile(artifact, `${JSON.stringify({ ...report, head, implementationSha256 }, null, 2)}\n`);
  process.stdout.write(`Attachment copy fault E2E passed. Report: ${artifact}\n`);
} catch (cause) {
  const error = redactText(cause instanceof Error ? cause.message : String(cause)).replaceAll(root, "[private-root]");
  await writeFile(artifact, `${JSON.stringify({ status: "fail", error }, null, 2)}\n`);
  process.stderr.write(`Attachment copy fault E2E failed: ${error}\n`);
  process.exitCode = 1;
} finally {
  await rm(root, { force: true, recursive: true });
}
