const LIST_HIDDEN_KEY = "openbot:studio-list-hidden:v1";

function read(key: string) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {}
}

export function studioSelectionKey(serverId: string | undefined, accountId: string | undefined) {
  return serverId ? `openbot:studio-project:v1:${JSON.stringify([accountId, serverId])}` : undefined;
}

export function readStudioSelection(key: string | undefined) {
  return (key && read(key)) || null;
}

export function writeStudioSelection(key: string, projectId: string | null) {
  write(key, projectId);
}

export function readStudioListHidden() {
  return read(LIST_HIDDEN_KEY) === "true";
}

export function writeStudioListHidden(hidden: boolean) {
  write(LIST_HIDDEN_KEY, hidden ? "true" : null);
}
