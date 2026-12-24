import { isIdentifier } from "../ipc-bounded-values";
import { copyJsonArray } from "../json-value";
import { isDynamicRecord } from "../runtime-values";
import type { TeamProtocolV8BaseJsonValue } from "./v8-base";

export const AGENT_WORKING_LIST_CAPABILITY = "agent-working-list-v1";

function v1Entries(entries: unknown, sending: boolean): TeamProtocolV8BaseJsonValue {
  if (!Array.isArray(entries)) throw new Error("Invalid working agents.");
  const json: TeamProtocolV8BaseJsonValue[] = copyJsonArray(entries);
  const projected = json.map((entry) =>
    isDynamicRecord(entry) && entry.botId !== undefined ? { botId: entry.botId } : entry,
  );
  return sending ? projected.filter((entry) => isDynamicRecord(entry) && isIdentifier(entry.botId)) : projected;
}

export function withRuntimeSnapshotWorkingAgents(
  projected: TeamProtocolV8BaseJsonValue,
  source: unknown,
  sending = false,
): TeamProtocolV8BaseJsonValue {
  if (!isDynamicRecord(projected) || projected.type !== "runtime-snapshot" || !isDynamicRecord(source)) {
    return projected;
  }
  const snapshot = projected.snapshot;
  const fromSnapshot = source.snapshot;
  if (!isDynamicRecord(snapshot) || !isDynamicRecord(fromSnapshot) || fromSnapshot.workingAgents === undefined) {
    return projected;
  }
  return {
    ...projected,
    snapshot: { ...snapshot, workingAgents: v1Entries(fromSnapshot.workingAgents, sending) },
  };
}
