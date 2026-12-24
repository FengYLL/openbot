import { playableMediaKind } from "@openbot/contracts/attachment-files";
import type { AttachmentSummary } from "@openbot/contracts/ipc";
import { MOBILE_ATTACHMENT_BYTES } from "@openbot/team-client/remote-peer";

export const showsAsImage = ({ kind, previewKind }: Pick<AttachmentSummary, "kind" | "previewKind">) =>
  kind === "image" || previewKind === "image";

export const isStackImage = (attachment: AttachmentSummary) =>
  showsAsImage(attachment) && attachment.size <= MOBILE_ATTACHMENT_BYTES;

const isStackFile = (attachment: AttachmentSummary) =>
  !showsAsImage(attachment) && playableMediaKind(attachment.mimeType) !== "audio";

const stacked = (attachments: AttachmentSummary[]) => (attachments.length > 1 ? attachments : []);

export function attachmentGroups(attachments: readonly AttachmentSummary[], visual: boolean) {
  const images = stacked(attachments.filter(isStackImage));
  const documents = visual ? [] : stacked(attachments.filter(isStackFile));
  const shown = new Set([...images, ...documents]);
  return { images, documents, single: attachments.filter((attachment) => !shown.has(attachment)) };
}
