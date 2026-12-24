import { decodeTeamProtocolV2FileChunk } from "@openbot/contracts/team-protocol/v2";
import { base64ToBytes } from "./base64";
import { FRAME_HEADER_BYTES, readWholeBinaryFrame } from "./webrtc-framing";

const CHUNK_HEADER_BYTES = 10;
const TRANSFER_ID_BYTES = 36;
const PAYLOAD_START_BYTES = FRAME_HEADER_BYTES + CHUNK_HEADER_BYTES + TRANSFER_ID_BYTES;
const PAYLOAD_START_CHARACTERS = (PAYLOAD_START_BYTES / 3) * 4;
const HEADER_CHARACTERS = PAYLOAD_START_CHARACTERS + 4;

export class WebRtcPacketText {
  constructor(readonly base64: string) {}

  bytes(): ArrayBuffer {
    const bytes = base64ToBytes(this.base64);
    return bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;
  }
}

export class EncodedFileChunk {
  constructor(
    readonly transferId: string,
    readonly offset: number,
    readonly size: number,
    readonly base64: string,
  ) {}
}

function byteLength(base64: string): number {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return (base64.length / 4) * 3 - padding;
}

export function readFileChunkText({ base64 }: WebRtcPacketText): EncodedFileChunk | null {
  if (base64.length <= PAYLOAD_START_CHARACTERS || base64.length % 4 !== 0) return null;
  const packetBytes = byteLength(base64);
  const frame = readWholeBinaryFrame(base64ToBytes(base64.slice(0, HEADER_CHARACTERS)), packetBytes);
  if (!frame || frame[1] !== TRANSFER_ID_BYTES) return null;
  const { transferId, offset } = decodeTeamProtocolV2FileChunk(frame);
  return new EncodedFileChunk(
    transferId,
    offset,
    packetBytes - PAYLOAD_START_BYTES,
    base64.slice(PAYLOAD_START_CHARACTERS),
  );
}

export function joinedPartText(parts: readonly (Uint8Array | string)[]): string | null {
  const text: string[] = [];
  for (const [index, part] of parts.entries()) {
    if (typeof part !== "string" || (index < parts.length - 1 && part.endsWith("="))) return null;
    text.push(part);
  }
  return text.length > 0 ? text.join("") : null;
}
