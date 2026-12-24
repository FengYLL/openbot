import { SIGNED_OUT_CHANNEL_MEMBER_ID } from "@openbot/contracts/ipc";

export interface ReaderIdentity {
  memberId: string | null;
  formerMemberIds?: readonly string[] | undefined;
  accountUserId: string | null;
  onOwnComputer: boolean;
}

export function isReaderAuthor(authorId: string, reader: ReaderIdentity): boolean {
  if (authorId === SIGNED_OUT_CHANNEL_MEMBER_ID) return reader.onOwnComputer;
  if (reader.memberId !== null && authorId === reader.memberId) return true;
  if (reader.onOwnComputer && reader.formerMemberIds?.includes(authorId)) return true;
  return reader.accountUserId !== null && authorId === `local-user:${reader.accountUserId}`;
}
