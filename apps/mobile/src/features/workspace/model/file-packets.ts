import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { TEAM_PROTOCOL_V2_CHANNELS } from "@openbot/contracts/team-protocol/webrtc-framing";
import { WebRtcPacketText } from "@openbot/team-client/webrtc-packet-text";

interface NativeChannel {
  readonly _reactTag: string;
  addEventListener(type: "close", listener: () => void): void;
}

const fileChannelTags = new Set<string>();

export function keepFilePacketsAsText(event: unknown): void {
  if (!isDynamicRecord(event) || event.type !== "binary") return;
  if (!isString(event.reactTag) || !isString(event.data) || !fileChannelTags.has(event.reactTag)) return;
  Object.assign(event, { type: "text", data: new WebRtcPacketText(event.data) });
}

export function trackFileChannel(label: string, channel: NativeChannel): void {
  if (label !== TEAM_PROTOCOL_V2_CHANNELS.files) return;
  const tag = channel._reactTag;
  fileChannelTags.add(tag);
  channel.addEventListener("close", () => fileChannelTags.delete(tag));
}
