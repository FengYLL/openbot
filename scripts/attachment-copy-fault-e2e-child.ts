import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import fsPromises, { chmod, type FileHandle, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";

const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const MEBIBYTE = 1024 * 1024;

type Fault = (source: string, target: string) => Promise<void>;

const realCopyFile = fsPromises.copyFile;
let fault: Fault | null = null;
let damagedCopies = 0;

fsPromises.copyFile = async (source, target, mode) => {
  await realCopyFile(source, target, mode);
  if (!fault) return;
  damagedCopies += 1;
  await fault(String(source), String(target));
};
syncBuiltinESMExports();

const { AttachmentFiles } = await import("../src/backend/attachment-files");
const { runCauseEffect } = await import("../src/backend/effect-boundary");

async function overwrite(target: string, bytes: Uint8Array) {
  const { mode } = await stat(target);
  await chmod(target, 0o600);
  await writeFile(target, bytes);
  await chmod(target, mode);
}

const faults: Record<string, Fault | null> = {
  none: null,
  zeroFirstHalf: async (_source, target) => {
    const bytes = await readFile(target);
    await overwrite(target, Buffer.concat([Buffer.alloc(bytes.length), bytes]));
  },
  onlyZeros: async (_source, target) => overwrite(target, Buffer.alloc((await stat(target)).size)),
  empty: (_source, target) => overwrite(target, Buffer.alloc(0)),
  sourceGrew: (source) => writeFile(source, "one more line", { flag: "a" }),
};

async function run(root: string) {
  const sharedRoot = join(root, "shared");
  const files = new AttachmentFiles({ sharedRoot, userDataPath: join(root, "user-data") });
  await runCauseEffect(files.initialize());

  async function makeSource(size: number, mode: number) {
    const parent = join(root, "sources", randomUUID());
    await mkdir(parent, { recursive: true });
    const path = join(parent, "report.pdf");
    await writeFile(path, Buffer.concat([Buffer.from("%PDF-1.7\n"), randomBytes(size)]));
    await chmod(path, mode);
    return path;
  }

  const send = (path: string, id: string) =>
    runCauseEffect(
      files.commitMessageTransfer(id, { kind: "user" }, ["recipient"], id, new Date().toISOString(), [path]),
    );
  const routes = {
    draft: async (path: string) => (await runCauseEffect(files.prepareDrafts([path], [])))[0],
    transfer: async (path: string) => (await send(path, randomUUID()))[0],
    generated: (path: string) =>
      runCauseEffect(files.storeGenerated({ sourcePath: path, kind: "image", mimeType: "application/pdf" })),
  };

  const cases = [];
  for (const [faultName, nextFault] of Object.entries(faults))
    for (const [routeName, route] of Object.entries(routes))
      for (const [size, mode] of [
        [1000, 0o755],
        [5 * MEBIBYTE, 0o600],
      ] as const) {
        const source = await makeSource(size, mode);
        const before = await stat(source);
        fault = nextFault;
        const stored = await route(source).finally(() => {
          fault = null;
        });
        assert.ok(stored);
        const label = `${faultName} ${routeName} ${size}`;
        const expected = await readFile(source);
        const actual = await readFile(stored.path);
        assert.ok(actual.equals(expected), `The copy is damaged: ${label}`);
        assert.equal(stored.size, expected.length, label);
        assert.equal(stored.sha256, digest(expected), label);
        assert.equal((await stat(stored.path)).mode, before.mode, label);
        cases.push({ fault: faultName, route: routeName, size: expected.length, copyMatchesSource: true });
      }
  assert.equal(damagedCopies, (Object.keys(faults).length - 1) * Object.keys(routes).length * 2);

  const large = await makeSource(60 * MEBIBYTE, 0o600);
  fault = faults.zeroFirstHalf ?? null;
  const largeCopy = await routes.transfer(large).finally(() => {
    fault = null;
  });
  assert.equal(largeCopy?.size, (await stat(large)).size);

  const source = await makeSource(1000, 0o600);
  const handle = await fsPromises.open(source, "r");
  const prototype = Object.getPrototypeOf(handle);
  await handle.close();
  const realWrite = prototype.write;
  prototype.write = function (this: FileHandle, buffer: Uint8Array, ...rest: unknown[]) {
    return realWrite.call(this, Buffer.alloc(buffer.byteLength), ...rest);
  };
  const attach = async () => {
    const opened = await fsPromises.open(source, "r");
    return runCauseEffect(files.stageGenerated({ sources: [{ path: source, handle: opened }] })).finally(() =>
      opened.close(),
    );
  };
  const refusalOf = (operation: Promise<unknown>) =>
    operation.then(
      () => "",
      (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)),
    );
  const generatedRoot = join(sharedRoot, "Transfers", "generated");
  const generatedBefore = await readdir(generatedRoot);
  const refusedId = randomUUID();
  fault = faults.zeroFirstHalf ?? null;
  const refusals = [await refusalOf(send(source, refusedId)), await refusalOf(attach())];
  fault = null;
  prototype.write = realWrite;
  for (const refusal of refusals) assert.match(refusal, /attachmentCopyFailed|could not copy/u);
  const left = (await readdir(join(sharedRoot, "Transfers"))).filter((name) => name.includes(refusedId));
  assert.deepEqual(left, []);
  assert.deepEqual(await readdir(generatedRoot), generatedBefore);
  const [attached] = await attach();
  assert.ok(attached);
  assert.ok((await readFile(attached.path)).equals(await readFile(source)));
  assert.equal(attached.sha256, digest(await readFile(source)));
  return {
    status: "pass",
    cases,
    largeFileRepaired: true,
    secondDamagedCopyRefused: true,
    damagedAgentFileRefused: true,
  };
}

const [root, reportPath] = process.argv.slice(2);
assert.ok(root && reportPath);
const report = await run(root);
await writeFile(
  reportPath,
  JSON.stringify({ ...report, electron: process.versions.electron, platform: process.platform }),
);
