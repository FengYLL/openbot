import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";

const STORAGE_KEY = "openbot:channel-thread-draft-ids:v1";
const STORED_DRAFTS = 100;

function readDraftIds(): Record<string, string> {
  try {
    const value = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}");
    return isDynamicRecord(value)
      ? Object.fromEntries(Object.entries(value).flatMap(([key, id]) => (isString(id) ? [[key, id]] : [])))
      : {};
  } catch {
    return {};
  }
}

function writeDraftIds(ids: Record<string, string>): void {
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(Object.fromEntries(Object.entries(ids).slice(-STORED_DRAFTS))),
    );
  } catch {
    return;
  }
}

export function channelDraftId(parentChannelId: string): string {
  const { [parentChannelId]: known, ...others } = readDraftIds();
  const id = known ?? crypto.randomUUID();
  writeDraftIds({ ...others, [parentChannelId]: id });
  return id;
}

export function forgetChannelDraftId(parentChannelId: string): void {
  const { [parentChannelId]: _used, ...others } = readDraftIds();
  writeDraftIds(others);
}
