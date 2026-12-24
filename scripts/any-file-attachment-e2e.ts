import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { open, readFile, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  assertSupportedAttachmentName,
  isOpenableAttachmentName,
  isSupportedAttachmentNameFor,
} from "@openbot/contracts/attachment-files";
import {
  legacyTeamCapabilities,
  TEAM_ANY_FILE_ATTACHMENTS_CAPABILITY,
  TEAM_CURRENT_CAPABILITIES,
  TEAM_PROTOCOL_V9_ONLY_CAPABILITIES,
  teamCapabilitiesForProtocol,
} from "@openbot/contracts/team-protocol/current";
import { TEAM_PROTOCOL_V9_CAPABILITY_LIMIT } from "@openbot/contracts/team-protocol/v9";
import { plugin } from "bun";
import { Effect } from "effect";
import { digest, runAttachmentCase } from "./attachment-e2e-fixture";

const profile = new TextEncoder().encode("client\ndev tun\nproto udp\nremote vpn.example.com 1195\n");
const binary = new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01, 0xff, 0xfe, 0x00]);
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function ftyp(...brands: string[]): Uint8Array {
  const [major = "", ...compatible] = brands;
  const box = Buffer.alloc(16 + compatible.length * 4);
  box.writeUInt32BE(box.length, 0);
  box.write("ftyp", 4, "latin1");
  box.write(major, 8, "latin1");
  for (const [index, brand] of compatible.entries()) box.write(brand, 16 + index * 4, "latin1");
  return new Uint8Array(Buffer.concat([box, Buffer.alloc(16)]));
}
const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
const JOINED_SERVER = "joined-server";
type IpcListener = (event: { senderFrame: { url: string } }, payload: unknown) => Promise<unknown>;

async function checkJoinedServerUploads(sources: string) {
  const listeners = new Map<string, IpcListener>();
  const picker: { filePaths: string[] } = { filePaths: [] };
  delete process.env.ELECTRON_RENDERER_URL;
  plugin({
    name: "any-file-attachment-electron-boundary",
    setup(build) {
      build.module("electron", () => ({
        loader: "object",
        exports: {
          app: {},
          BrowserWindow: class {},
          dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: picker.filePaths }) },
          ipcMain: { handle: (channel: string, listener: IpcListener) => listeners.set(channel, listener) },
          protocol: {},
          shell: {},
        },
      }));
    },
  });
  const { attachmentIpcHandlers } = await import("../src/main/ipc/attachment-handlers");
  const received: { name: string; sha256: string }[] = [];
  const stub = <Methods extends object>(methods: Methods) => Object.assign(Object.create(null), methods);
  const { agentAttachments, attachmentImports } = attachmentIpcHandlers(
    stub({
      getMainWindow: () => null,
      translate: (key: string) => key,
      remoteServers: {
        supportsCapability: () => true,
        uploadAttachment: (name: string, _mimeType: string, bytes: Uint8Array) =>
          Effect.sync(() => received.push({ name, sha256: digest(bytes) })),
      },
    }),
  );
  agentAttachments.chooseAttachments("choose");
  attachmentImports.importAttachments("import");
  const invoke = (channel: string, payload: unknown) => {
    const listener = listeners.get(channel);
    assert.ok(listener);
    return Promise.resolve(
      listener({ senderFrame: { url: "openbot-app://app/" } }, { serverId: JOINED_SERVER, payload }),
    );
  };
  const choose = (paths: string[]) => {
    picker.filePaths = paths;
    return invoke("choose", { filter: "all" });
  };
  const importFiles = (paths: string[], data: { name: string; mimeType: string; bytes: Uint8Array }[] = []) =>
    invoke("import", { paths, data });
  const sized = async (name: string, size: number) => {
    const path = join(sources, name);
    await writeFile(path, "");
    await truncate(path, size);
    return path;
  };

  const small = join(sources, "small.bin");
  await writeFile(small, binary);
  const empty = await sized("empty.bin", 0);
  const veryLarge = await sized("large.bin", GIB);
  const parts = await Promise.all(["a.bin", "b.bin", "c.bin"].map((name) => sized(name, 90 * MIB)));
  const missing = join(sources, "missing.bin");
  const fileTooLarge = { message: "A file exceeds the 100 MB limit." };
  const totalTooLarge = { message: "Attachments exceed the 250 MB total limit." };

  const peakBefore = process.resourceUsage().maxRSS;
  for (const send of [choose, importFiles]) {
    await assert.rejects(send([small, veryLarge]), fileTooLarge);
    await assert.rejects(send([...parts, veryLarge]), fileTooLarge);
    await assert.rejects(send(parts), totalTooLarge);
    await assert.rejects(send([veryLarge, missing]), /ENOENT/u);
    await assert.rejects(send([sources]), /EISDIR/u);
  }
  const refusedPeakMiB = Math.round((process.resourceUsage().maxRSS - peakBefore) / 1024);
  assert.ok(refusedPeakMiB < 100, `Refused files used ${refusedPeakMiB} MiB of memory.`);
  const pasted = { name: "pasted.bin", mimeType: "", bytes: new Uint8Array(90 * MIB) };
  await assert.rejects(importFiles(parts.slice(1), [pasted]), totalTooLarge);
  if (process.platform !== "win32") {
    const pipe = join(sources, "pipe");
    execFileSync("mkfifo", [pipe]);
    await assert.rejects(choose([pipe]), { message: "Only regular files can be attached: pipe" });
  }
  assert.deepEqual(received, []);

  await choose([small, empty]);
  await importFiles([small], [{ name: "profile.ovpn", mimeType: "", bytes: profile }]);
  const byName = (left: { name: string }, right: { name: string }) => left.name.localeCompare(right.name);
  assert.deepEqual(
    received.sort(byName),
    [
      { name: "small.bin", sha256: digest(binary) },
      { name: "empty.bin", sha256: digest(new Uint8Array()) },
      { name: "small.bin", sha256: digest(binary) },
      { name: "profile.ovpn", sha256: digest(profile) },
    ].sort(byName),
  );
  return { refusedPeakMiB, received };
}

const heif = ftyp("mif1", "mif1", "heic");
const avif = ftyp("avif", "mif1", "miaf");

await runAttachmentCase("any-file", async ({ files, sources }) => {
  const picked = [
    { name: "FWSRV01-UDP4-1195-config.ovpn", bytes: profile },
    { name: "firmware.bin", bytes: binary },
    { name: "kubeconfig", bytes: profile },
  ];
  const paths: string[] = [];
  for (const file of picked) {
    const path = join(sources, file.name);
    await writeFile(path, file.bytes);
    paths.push(path);
  }
  const drafts = await Effect.runPromise(files.prepareDrafts(paths, []));
  const sent = await Effect.runPromise(
    files.commitMessageTransfer(
      "any-file-transfer",
      { kind: "user" },
      ["recipient"],
      "any-file-message",
      new Date().toISOString(),
      drafts.map((draft) => draft.path),
    ),
  );
  assert.equal(sent.length, picked.length);
  for (const [index, file] of picked.entries()) {
    const inbound = sent[index];
    assert.ok(inbound);
    assert.equal(inbound.name, file.name);
    assert.equal(inbound.kind, "file");
    assert.equal(inbound.mimeType, "application/octet-stream");
    assert.equal(inbound.previewKind, "none");
    assert.equal(inbound.sha256, digest(file.bytes));
    assert.deepEqual(await readFile(inbound.path), Buffer.from(file.bytes));
    assert.equal(isOpenableAttachmentName(file.name), false);
  }

  const uploads = [
    { name: "IMG_0001.HEIC", mimeType: "image/heic", bytes: png, kind: "file", stored: "application/octet-stream" },
    {
      name: "office.ovpn",
      mimeType: "application/x-openvpn-profile",
      bytes: profile,
      kind: "file",
      stored: "application/octet-stream",
    },
    { name: "song.ogg", mimeType: "audio/ogg", bytes: binary, kind: "file", stored: "audio/ogg" },
    { name: "screenshot.png", mimeType: "image/png", bytes: png, kind: "image", stored: "image/png" },
    { name: "IMG_0002.jpeg", mimeType: "image/jpeg", bytes: heif, kind: "file", stored: "application/octet-stream" },
    { name: "photo.avif", mimeType: "image/avif", bytes: avif, kind: "image", stored: "image/avif" },
    {
      name: "late-brand.avif",
      mimeType: "image/avif",
      bytes: ftyp("mif1", "miaf", "MA1B", "MA1A", "mif1", "avif"),
      kind: "image",
      stored: "image/avif",
    },
  ];
  const uploaded = await Effect.runPromise(
    files.prepareDrafts(
      [],
      uploads.map(({ name, mimeType, bytes }) => ({ name, mimeType, bytes })),
    ),
  );
  const uploadedSent = await Effect.runPromise(
    files.commitMessageTransfer(
      "upload-transfer",
      { kind: "user" },
      ["recipient"],
      "upload-message",
      new Date().toISOString(),
      uploaded.map((draft) => draft.path),
    ),
  );
  for (const [index, upload] of uploads.entries()) {
    const draft = uploaded[index];
    const sentUpload = uploadedSent[index];
    assert.ok(draft && sentUpload);
    assert.equal(draft.name, upload.name);
    assert.equal(draft.kind, upload.kind, upload.name);
    assert.equal(draft.mimeType, upload.stored, upload.name);
    assert.equal(sentUpload.kind, draft.kind, upload.name);
    assert.equal(sentUpload.mimeType, draft.mimeType, upload.name);
    assert.equal(sentUpload.previewKind, draft.previewKind, upload.name);
  }

  const [voice] = await Effect.runPromise(
    files.prepareDrafts([], [{ name: "voice.webm", mimeType: "audio/webm", bytes: binary }], {
      voiceRecording: true,
    }),
  );
  assert.equal(voice?.mimeType, "audio/webm");

  const agentFile = join(sources, "main.tf");
  await writeFile(agentFile, profile);
  const handle = await open(agentFile, "r");
  const generated = await Effect.runPromise(
    files.stageGenerated({ sources: [{ path: agentFile, handle }], ownerAgentId: "agent" }),
  ).finally(() => handle.close());
  const [outbound] = generated;
  assert.ok(outbound);
  assert.equal(outbound.name, "main.tf");
  assert.equal(outbound.kind, "file");
  assert.equal(outbound.mimeType, "application/octet-stream");

  const oldHost = { eml: true, media: true, zip: true, mp4: true, svg: true, anyFile: false };
  assert.equal(isSupportedAttachmentNameFor("office.ovpn", oldHost), false);
  assert.equal(isSupportedAttachmentNameFor("kubeconfig", oldHost), false);
  assert.equal(isSupportedAttachmentNameFor("notes.txt", oldHost), true);
  assert.throws(() => assertSupportedAttachmentName("office.ovpn"), /office\.ovpn is not supported\./u);
  const newHost = { ...oldHost, anyFile: true };
  assert.equal(isSupportedAttachmentNameFor("office.ovpn", newHost), true);
  assert.equal(isSupportedAttachmentNameFor("kubeconfig", newHost), true);
  assert.equal(isSupportedAttachmentNameFor("logo.svg", { ...newHost, svg: false }), false);
  assert.equal(legacyTeamCapabilities(TEAM_CURRENT_CAPABILITIES).includes(TEAM_ANY_FILE_ATTACHMENTS_CAPABILITY), false);
  assert.equal(TEAM_PROTOCOL_V9_ONLY_CAPABILITIES.has(TEAM_ANY_FILE_ATTACHMENTS_CAPABILITY), true);
  assert.equal(teamCapabilitiesForProtocol(8).includes(TEAM_ANY_FILE_ATTACHMENTS_CAPABILITY), false);
  assert.equal(teamCapabilitiesForProtocol(9).includes(TEAM_ANY_FILE_ATTACHMENTS_CAPABILITY), true);
  assert.ok(teamCapabilitiesForProtocol(8).length <= 128);
  assert.ok(teamCapabilitiesForProtocol(9).length <= TEAM_PROTOCOL_V9_CAPABILITY_LIMIT);

  const joinedServerUploads = await checkJoinedServerUploads(sources);

  return {
    status: "pass",
    joinedServerUploads,
    picked: sent.map((item) => ({
      name: item.name,
      kind: item.kind,
      mimeType: item.mimeType,
      previewKind: item.previewKind,
      sha256: item.sha256,
    })),
    uploads: uploads.map((upload, index) => ({
      name: upload.name,
      sent: upload.mimeType,
      stored: uploaded[index]?.mimeType,
      kind: uploaded[index]?.kind,
      sentMimeType: uploadedSent[index]?.mimeType,
    })),
    voice: voice?.mimeType,
    outbound: { name: outbound.name, kind: outbound.kind, mimeType: outbound.mimeType },
  };
});
