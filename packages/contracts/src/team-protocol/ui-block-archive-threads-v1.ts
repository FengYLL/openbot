import { isDynamicRecord, isString } from "../runtime-values";
import { normalizeConversationUiBlock, type UiArchiveThread } from "../ui-blocks";
import { decodeTeamProtocolV2Json } from "./webrtc-framing";

export const TEAM_UI_BLOCK_ARCHIVE_THREADS_CAPABILITY = "ui-block-archive-threads-v1";
export const UI_BLOCK_ARCHIVE_THREADS_BYTES_LIMIT = 64 * 1024;

const MAXIMUM_DEPTH = 12;

type ArchiveThreads = Map<string, readonly UiArchiveThread[]>;

function blockKey(messageId: string, blockId: string): string {
  return `${messageId}\n${blockId}`;
}

function collect(value: unknown, into: ArchiveThreads, depth: number): void {
  if (depth > MAXIMUM_DEPTH) return;
  if (Array.isArray(value)) {
    for (const item of value) collect(item, into, depth + 1);
    return;
  }
  if (!isDynamicRecord(value)) return;
  if (isString(value.id) && value.uiBlock !== undefined) {
    const block = normalizeConversationUiBlock(value.uiBlock);
    if (block?.archiveThreads) into.set(blockKey(value.id, block.blockId), block.archiveThreads);
  }
  for (const child of Object.values(value)) collect(child, into, depth + 1);
}

function newestWithinLimit(source: unknown): ArchiveThreads {
  const collected: ArchiveThreads = new Map();
  collect(source, collected, 0);
  const kept: ArchiveThreads = new Map();
  let bytes = 0;
  for (const [key, threads] of [...collected].reverse()) {
    bytes += new TextEncoder().encode(JSON.stringify(threads)).byteLength;
    if (bytes > UI_BLOCK_ARCHIVE_THREADS_BYTES_LIMIT) break;
    kept.set(key, threads);
  }
  return kept;
}

function apply(value: unknown, archiveThreads: ArchiveThreads, depth: number): void {
  if (depth > MAXIMUM_DEPTH) return;
  if (Array.isArray(value)) {
    for (const item of value) apply(item, archiveThreads, depth + 1);
    return;
  }
  if (!isDynamicRecord(value)) return;
  const block = value.uiBlock;
  if (isString(value.id) && isDynamicRecord(block) && isString(block.blockId)) {
    const threads = archiveThreads.get(blockKey(value.id, block.blockId));
    if (threads) Object.assign(block, { archiveThreads: structuredClone(threads) });
  }
  for (const child of Object.values(value)) apply(child, archiveThreads, depth + 1);
}

export function addUiBlockArchiveThreads(target: unknown, source: unknown): void {
  const archiveThreads = newestWithinLimit(source);
  if (archiveThreads.size > 0) apply(target, archiveThreads, 0);
}

export function withUiBlockArchiveThreads(encoded: string, source: unknown): string {
  const archiveThreads = newestWithinLimit(source);
  if (archiveThreads.size === 0) return encoded;
  const value = decodeTeamProtocolV2Json(JSON.parse(encoded));
  apply(value, archiveThreads, 0);
  return JSON.stringify(value);
}
