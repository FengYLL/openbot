import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, open, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { attachmentReferences, serializeAttachmentReference } from "@openbot/contracts/attachment-references";
import { redactText } from "@openbot/logging";
import { AttachmentFiles, type StoredAttachment } from "../src/backend/attachment-files";
import { runCauseEffect } from "../src/backend/effect-boundary";

const repository = resolve(import.meta.dirname, "..");
const directory = join(repository, ".openbot-build");
const artifact = join(directory, "attachment-collision-e2e.json");
const names = ["plain.txt", "File.txt", "file.txt", "File.txt", "ς.txt", "σ.txt", "ς.txt", "σ.txt"];
const storedNames = [
  ["🏝️ Offshore notes.md", "🏝️ Offshore notes.md"],
  ["Plain notes.md", "Plain notes.md"],
  ["Report (final), Q&A #2.md", "Report (final), Q&A #2.md"],
  ["👩\u200D👩\u200D👧 family.md", "👩\u200D👩\u200D👧 family.md"],
  [
    "\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F} Plan.md",
    "\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F} Plan.md",
  ],
  ["re\u0301sume\u0301.md", "r\u00E9sum\u00E9.md"],
  ["a\u{E0068}\u{E0069}b.md", "ab.md"],
  ["invoice\u202Egpj.md", "invoicegpj.md"],
  ['a<b>c|d?e*f:g"h.md', "a-b-c-d-e-f-g-h.md"],
  ["x$(id)`y`'z'%20.md", "x-(id)-y-z-20.md"],
  ["report[1].md", "report-1-.md"],
  ["Screenshot 3.45.12\u202FPM.md", "Screenshot 3.45.12 PM.md"],
  ["Price\u00A0list.md", "Price list.md"],
  ["会議\u3000メモ.md", "会議\u3000メモ.md"],
  ["con.md", process.platform === "win32" ? "_con.md" : "con.md"],
  ["notes.md..", "notes.md"],
  [`${"🏝️".repeat(80)}.md`, `${"🏝️".repeat(33)}.md`],
] as const;
const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

async function aliases(directory: string, a: string, b: string) {
  await mkdir(directory);
  await writeFile(join(directory, a), a, { flag: "wx" });
  try {
    await writeFile(join(directory, b), b, { flag: "wx" });
  } catch (reason) {
    if (reason instanceof Error && "code" in reason && reason.code === "EEXIST") return true;
    throw reason;
  }
  return false;
}

async function makeSource(root: string, name: string, index: number) {
  const parent = join(root, "sources", String(index));
  await mkdir(parent, { recursive: true });
  const path = join(parent, name);
  const bytes = Buffer.from(`source-${index}`);
  await writeFile(path, bytes);
  return { path, name, bytes, sha256: digest(bytes) };
}

async function verifyFile(
  files: AttachmentFiles,
  stored: StoredAttachment,
  source: Awaited<ReturnType<typeof makeSource>>,
  draft: boolean,
) {
  async function checkBytes(path: string) {
    const data = await readFile(path);
    assert.ok(data.equals(source.bytes), `The bytes changed for ${source.name}.`);
  }

  assert.equal(stored.sha256, source.sha256);
  await checkBytes(stored.path);
  if (draft) assert.equal(stored.name, source.name);
  else {
    assert.equal(stored.name, basename(stored.path));
    assert.equal(stored.size, source.bytes.length);
  }
  const resolved = await runCauseEffect(draft ? files.resolveDraft(stored) : files.resolveTransfer(stored));
  assert.ok(resolved);
  await checkBytes(resolved.path);
}

function manifestEntry({ id, name, size, kind, mimeType, previewKind, sha256 }: StoredAttachment) {
  return { id, name, relativePath: name, size, kind, mimeType, previewKind, sha256 };
}

async function checkFolder(path: string, expected: string[]) {
  const entries = await readdir(path);
  assert.deepEqual(entries.sort(), expected.toSorted());
}

async function transfer(root: string) {
  const sharedRoot = join(root, "shared");
  const files = new AttachmentFiles({ sharedRoot, userDataPath: join(root, "user-data") });
  await runCauseEffect(files.initialize());
  const filesystem = {
    asciiCollision: await aliases(join(sharedRoot, "ascii-probe"), "File.txt", "file.txt"),
    sigmaCollision: await aliases(join(sharedRoot, "sigma-probe"), "ς.txt", "σ.txt"),
  };
  const sources = await Promise.all(names.map((name, position) => makeSource(root, name, position)));
  const paths = sources.map(({ path }) => path);
  const drafts = await runCauseEffect(files.prepareDrafts(paths, []));
  assert.equal(drafts.length, names.length);
  for (const [position, source] of sources.entries()) {
    assert.equal(source.bytes.length, sources[0]?.bytes.length);
    const draft = drafts[position];
    assert.ok(draft);
    await verifyFile(files, draft, source, true);
  }
  const transferId = "collision-transfer";
  const metadata = {
    transferId,
    sender: { kind: "user" } as const,
    recipientAgentIds: ["recipient"],
    messageId: "collision-message",
    createdAt: new Date().toISOString(),
  };
  const committed = await runCauseEffect(
    files.commitMessageTransfer(
      transferId,
      metadata.sender,
      metadata.recipientAgentIds,
      metadata.messageId,
      metadata.createdAt,
      drafts.map(({ path }) => path),
    ),
  );
  assert.equal(committed.length, names.length);
  for (const key of ["name", "path", "sha256"] as const) {
    assert.equal(new Set(committed.map((item) => item[key])).size, names.length, key);
  }
  const filenames = committed.map(({ name }) => name);
  assert.deepEqual(filenames.slice(0, 4), ["plain.txt", "File.txt", "file-2.txt", "File-3.txt"]);
  const attachments = [];
  for (const [position, stored] of committed.entries()) {
    const source = sources[position];
    assert.ok(source);
    await verifyFile(files, stored, source, false);
    const { name, size, sha256 } = stored;
    attachments.push({ sourceName: source.name, name, size, sha256, resolved: true });
  }
  const folder = files.transferRoot(transferId);
  const index = ".openbot-transfer.json";
  await checkFolder(join(sharedRoot, "Transfers"), [transferId]);
  await checkFolder(folder, [...filenames, index]);
  const manifest = JSON.parse(await readFile(join(folder, index), "utf8"));
  assert.deepEqual(manifest, {
    ...metadata,
    kind: "message-transfer",
    version: 2,
    attachments: committed.map(manifestEntry),
  });
  return { status: "pass", filesystem, attachments, manifest };
}

async function checkStoredNames(root: string) {
  const files = new AttachmentFiles({ sharedRoot: join(root, "names-shared"), userDataPath: join(root, "names-data") });
  await runCauseEffect(files.initialize());
  const path = join(root, "source.md");
  const bytes = Buffer.from("# Source\n");
  await writeFile(path, bytes);
  const checked = [];
  for (const [given, expected] of storedNames) {
    const [draft] = await runCauseEffect(files.prepareDrafts([], [{ name: given, mimeType: "text/markdown", bytes }]));
    const handle = await open(path, "r");
    const [generated] = await runCauseEffect(files.stageGenerated({ sources: [{ path: given, handle }] })).finally(() =>
      handle.close(),
    );
    assert.ok(draft && generated);
    for (const stored of [draft, generated]) {
      assert.equal(stored.name, expected);
      assert.equal(basename(stored.path), expected);
      assert.equal(attachmentReferences(serializeAttachmentReference(stored.name, stored.id))[0]?.name, expected);
    }
    assert.ok(await runCauseEffect(files.resolveDraft(draft)));
    assert.ok(await runCauseEffect(files.resolveTransfer(generated)));
    const exported = await runCauseEffect(files.exportAttachment(generated));
    assert.ok(exported);
    const archiveName = basename(exported.relativePath);
    assert.ok(archiveName.endsWith(".md") && Buffer.byteLength(archiveName) <= 255);
    checked.push({ given, stored: expected, archiveNameBytes: Buffer.byteLength(archiveName) });
  }
  return checked;
}

await mkdir(directory, { recursive: true });
const root = await mkdtemp(join(tmpdir(), "openbot-attachment-collision-"));
try {
  const report = { ...(await transfer(root)), storedNames: await checkStoredNames(root) };
  const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", cwd: repository }).trim();
  const implementationSha256 = digest(await readFile(join(repository, "src/backend/attachment-files.ts")));
  await writeFile(artifact, `${JSON.stringify({ ...report, head, implementationSha256 }, null, 2)}\n`);
  process.stdout.write(`Attachment collision E2E passed. Report: ${artifact}\n`);
} catch (cause) {
  const error = redactText(cause instanceof Error ? cause.message : String(cause)).replaceAll(root, "[private-root]");
  await writeFile(artifact, `${JSON.stringify({ status: "fail", error }, null, 2)}\n`);
  process.stderr.write(`Attachment collision E2E failed: ${error}\n`);
  process.exitCode = 1;
} finally {
  await rm(root, { force: true, recursive: true });
}
