import type { AttachmentSummary } from "@openbot/contracts/ipc";
import { TEAM_PROTOCOL_V2_MAX_FILE_BYTES } from "@openbot/contracts/team-protocol/v2";
import { MOBILE_ATTACHMENT_BYTES, type RemoteLargeDownload } from "@openbot/team-client/remote-peer";
import { create } from "zustand";
import { useLowPowerReduces } from "@/features/low-power/model/low-power-mode";
import { useLargeFilePreference } from "@/features/settings/model/large-files";
import type { MobileText } from "@/shared/lib/text";

export const MOBILE_LARGE_FILE_BYTES = TEAM_PROTOCOL_V2_MAX_FILE_BYTES;

export type AttachmentDownload = "download" | "ask" | "desktop";

const useRequestedFiles = create<{ keys: ReadonlySet<string>; stopped: ReadonlySet<string> }>(() => ({
  keys: new Set(),
  stopped: new Set(),
}));

const fileKey = (serverId: string, attachmentId: string) => `${serverId}\n${attachmentId}`;

const without = (keys: ReadonlySet<string>, key: string): ReadonlySet<string> =>
  new Set([...keys].filter((other) => other !== key));

function downloadOf(size: number, automatic: boolean, requested: boolean): AttachmentDownload {
  if (size <= MOBILE_ATTACHMENT_BYTES) return "download";
  if (size > MOBILE_LARGE_FILE_BYTES) return "desktop";
  return automatic || requested ? "download" : "ask";
}

function useAutomaticDownload(): boolean {
  const automatic = useLargeFilePreference((state) => state.automatic);
  const lowPower = useLowPowerReduces("files");
  return automatic && !lowPower;
}

export function useAttachmentDownload(serverId: string, attachment: AttachmentSummary) {
  const automatic = useAutomaticDownload();
  const requested = useRequestedFiles((state) => state.keys.has(fileKey(serverId, attachment.id)));
  return {
    download: downloadOf(attachment.size, automatic, requested),
    request: () => requestLargeFile(serverId, attachment.id),
  };
}

export function requestLargeFile(serverId: string, attachmentId: string) {
  const key = fileKey(serverId, attachmentId);
  const current = useRequestedFiles.getState();
  if (current.keys.has(key) && !current.stopped.has(key)) return;
  useRequestedFiles.setState(({ keys, stopped }) => ({ keys: new Set(keys).add(key), stopped: without(stopped, key) }));
}

export function stopRequestedFile(serverId: string, attachmentId: string) {
  const key = fileKey(serverId, attachmentId);
  useRequestedFiles.setState(({ keys, stopped }) => ({ keys: without(keys, key), stopped: new Set(stopped).add(key) }));
}

export function useStoppedFile(serverId: string, attachmentId: string): boolean {
  return useRequestedFiles((state) => state.stopped.has(fileKey(serverId, attachmentId)));
}

export function useUnrequestedLargeFiles(serverId: string, attachments: readonly AttachmentSummary[]) {
  const automatic = useAutomaticDownload();
  const keys = useRequestedFiles((state) => state.keys);
  return attachments.filter(({ id, size }) => downloadOf(size, automatic, keys.has(fileKey(serverId, id))) === "ask");
}

export function largeDownloadOf(attachment: AttachmentSummary): RemoteLargeDownload | undefined {
  return attachment.size > MOBILE_ATTACHMENT_BYTES
    ? { maxBytes: attachment.size, mimeType: attachment.mimeType || "application/octet-stream" }
    : undefined;
}

export function savedDownloadOf(attachment: AttachmentSummary, file: string): RemoteLargeDownload {
  return { maxBytes: attachment.size, mimeType: attachment.mimeType || "application/octet-stream", file };
}

export function fileLimitText({ t, format }: Pick<MobileText, "t" | "format">, bytes: number) {
  return t("format.fileSize.megabytes", { size: format.number(Math.round(bytes / 1024 ** 2)) });
}
