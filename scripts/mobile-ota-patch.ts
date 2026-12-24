import { spawnSync } from "node:child_process";

const MAGIC = "BSDIFF40";
const HEADER_BYTES = 32;
const NUMBER_BYTES = 8;
const MATCH_WINDOW = 8;
const INDEX_BITS = 24;
const MAX_CANDIDATES = 32;
const MIN_GAIN = 8;
const MAX_STREAM_BYTES = 1024 * 1024 * 1024;

interface Match {
  length: number;
  position: number;
}

function bytesView(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function indexSlot(view: DataView, at: number): number {
  const mixed = Math.imul(view.getUint32(at, true), 0x9e3779b1) ^ Math.imul(view.getUint32(at + 4, true), 0x85ebca6b);
  return Math.imul(mixed ^ (mixed >>> 15), 0x2c1b3c6d) >>> (32 - INDEX_BITS);
}

function matchFinder(base: Uint8Array, target: Uint8Array): (at: number) => Match {
  const baseView = bytesView(base);
  const targetView = bytesView(target);
  const first = new Int32Array(1 << INDEX_BITS).fill(-1);
  const next = new Int32Array(base.length);
  for (let at = base.length - MATCH_WINDOW; at >= 0; at -= 1) {
    const slot = indexSlot(baseView, at);
    next[at] = first[slot] ?? -1;
    first[slot] = at;
  }
  return (at) => {
    const best: Match = { length: 0, position: 0 };
    if (at + MATCH_WINDOW > target.length) return best;
    let candidate = first[indexSlot(targetView, at)] ?? -1;
    for (let count = 0; candidate >= 0 && count < MAX_CANDIDATES; count += 1) {
      if (base[candidate + best.length] === target[at + best.length]) {
        const limit = Math.min(base.length - candidate, target.length - at);
        let length = 0;
        while (length < limit && base[candidate + length] === target[at + length]) length += 1;
        if (length > best.length) {
          best.length = length;
          best.position = candidate;
        }
      }
      candidate = next[candidate] ?? -1;
    }
    return best;
  };
}

function bestExtension(limit: number, equalAt: (distance: number) => boolean): number {
  let equal = 0;
  let bestScore = 0;
  let best = 0;
  for (let length = 1; length <= limit; length += 1) {
    if (equalAt(length - 1)) equal += 1;
    const score = equal * 2 - length;
    if (score > bestScore) {
      bestScore = score;
      best = length;
    }
  }
  return best;
}

function bestSplit(overlap: number, leftEqual: (at: number) => boolean, rightEqual: (at: number) => boolean): number {
  let score = 0;
  let bestScore = 0;
  let best = 0;
  for (let at = 0; at < overlap; at += 1) {
    if (leftEqual(at)) score += 1;
    if (rightEqual(at)) score -= 1;
    if (score > bestScore) {
      bestScore = score;
      best = at + 1;
    }
  }
  return best;
}

function differences(base: Uint8Array, target: Uint8Array) {
  const findMatch = matchFinder(base, target);
  const control: number[] = [];
  const diff = new Uint8Array(target.length);
  const extra = new Uint8Array(target.length);
  let diffLength = 0;
  let extraLength = 0;
  let scan = 0;
  let match: Match = { length: 0, position: 0 };
  let targetStart = 0;
  let baseStart = 0;
  let offset = 0;
  while (scan < target.length) {
    scan += match.length;
    let counted = scan;
    let alignedEqual = 0;
    for (; scan < target.length; scan += 1) {
      match = findMatch(scan);
      for (; counted < scan + match.length; counted += 1) {
        if (base[counted + offset] === target[counted]) alignedEqual += 1;
      }
      if (match.length > 0 && match.length === alignedEqual) break;
      if (match.length > alignedEqual + MIN_GAIN) break;
      if (counted === scan) counted += 1;
      else if (base[scan + offset] === target[scan]) alignedEqual -= 1;
    }
    const atEnd = scan >= target.length;
    if (match.length === alignedEqual && !atEnd) continue;

    const { position } = match;
    let forward = bestExtension(
      Math.min(scan - targetStart, base.length - baseStart),
      (at) => base[baseStart + at] === target[targetStart + at],
    );
    let backward = atEnd
      ? 0
      : bestExtension(
          Math.min(scan - targetStart, position),
          (at) => base[position - 1 - at] === target[scan - 1 - at],
        );
    const overlap = targetStart + forward - (scan - backward);
    if (overlap > 0) {
      const left = forward - overlap;
      const split = bestSplit(
        overlap,
        (at) => target[targetStart + left + at] === base[baseStart + left + at],
        (at) => target[scan - backward + at] === base[position - backward + at],
      );
      forward = left + split;
      backward -= split;
    }
    for (let at = 0; at < forward; at += 1) {
      diff[diffLength + at] = (target[targetStart + at] ?? 0) - (base[baseStart + at] ?? 0);
    }
    diffLength += forward;
    const added = target.subarray(targetStart + forward, scan - backward);
    extra.set(added, extraLength);
    extraLength += added.length;
    control.push(forward, added.length, position - backward - (baseStart + forward));
    targetStart = scan - backward;
    baseStart = position - backward;
    offset = position - scan;
  }
  return { control, diff: diff.subarray(0, diffLength), extra: extra.subarray(0, extraLength) };
}

function writeNumber(view: DataView, at: number, value: number): void {
  const size = Math.abs(value);
  view.setUint32(at, size % 2 ** 32, true);
  view.setUint32(at + 4, Math.floor(size / 2 ** 32), true);
  if (value < 0) view.setUint8(at + 7, view.getUint8(at + 7) | 0x80);
}

function readNumber(view: DataView, at: number): number {
  const high = view.getUint32(at + 4, true);
  const size = (high & 0x7fffffff) * 2 ** 32 + view.getUint32(at, true);
  return high >= 0x80000000 ? -size : size;
}

function bzip2(mode: "-9c" | "-dc", input: Uint8Array): Uint8Array {
  const result = spawnSync("bzip2", [mode], { input, maxBuffer: MAX_STREAM_BYTES });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`bzip2 ${mode} stopped with ${result.status ?? result.signal}.`);
  return result.stdout;
}

export function createPatch(base: Uint8Array, target: Uint8Array): Uint8Array {
  const { control, diff, extra } = differences(base, target);
  const controlBytes = new Uint8Array(control.length * NUMBER_BYTES);
  const controlView = bytesView(controlBytes);
  control.forEach((value, index) => {
    writeNumber(controlView, index * NUMBER_BYTES, value);
  });
  const controlStream = bzip2("-9c", controlBytes);
  const diffStream = bzip2("-9c", diff);
  const header = new Uint8Array(HEADER_BYTES);
  header.set(new TextEncoder().encode(MAGIC));
  const headerView = bytesView(header);
  writeNumber(headerView, 8, controlStream.length);
  writeNumber(headerView, 16, diffStream.length);
  writeNumber(headerView, 24, target.length);
  return new Uint8Array(Buffer.concat([header, controlStream, diffStream, bzip2("-9c", extra)]));
}

export function applyPatch(base: Uint8Array, patch: Uint8Array): Uint8Array {
  if (patch.length < HEADER_BYTES || new TextDecoder().decode(patch.subarray(0, MAGIC.length)) !== MAGIC) {
    throw new Error("The patch has no BSDIFF40 header.");
  }
  const header = bytesView(patch);
  const diffStart = HEADER_BYTES + readNumber(header, 8);
  const extraStart = diffStart + readNumber(header, 16);
  const size = readNumber(header, 24);
  if (diffStart < HEADER_BYTES || extraStart < diffStart || extraStart > patch.length) {
    throw new Error("The patch header is not valid.");
  }
  if (size < 0 || size > MAX_STREAM_BYTES) throw new Error("The patch header has a size that is not valid.");
  const control = bytesView(bzip2("-dc", patch.subarray(HEADER_BYTES, diffStart)));
  const diff = bzip2("-dc", patch.subarray(diffStart, extraStart));
  const extra = bzip2("-dc", patch.subarray(extraStart));
  const target = new Uint8Array(size);
  let written = 0;
  let diffAt = 0;
  let extraAt = 0;
  let baseAt = 0;
  for (let at = 0; written < size; at += 3 * NUMBER_BYTES) {
    if (at + 3 * NUMBER_BYTES > control.byteLength) throw new Error("The patch ends too early.");
    const changed = readNumber(control, at);
    const added = readNumber(control, at + NUMBER_BYTES);
    if (
      changed < 0 ||
      added < 0 ||
      written + changed + added > size ||
      diffAt + changed > diff.length ||
      extraAt + added > extra.length
    ) {
      throw new Error("The patch has a control block that is not valid.");
    }
    for (let index = 0; index < changed; index += 1) {
      target[written + index] = (diff[diffAt + index] ?? 0) + (base[baseAt + index] ?? 0);
    }
    target.set(extra.subarray(extraAt, extraAt + added), written + changed);
    written += changed + added;
    diffAt += changed;
    extraAt += added;
    baseAt += changed + readNumber(control, at + 2 * NUMBER_BYTES);
  }
  return target;
}
