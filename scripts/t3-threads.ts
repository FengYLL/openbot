export const T3_STATE_FILE = ".t3/userdata/statev2.sqlite";

const PAYLOAD = "payload_json";

export const OPEN_T3_THREAD_CONDITION = [
  "deleted_at is null and archived_at is null",
  `and coalesce(json_extract(${PAYLOAD}, '$.lineage.relationshipToParent'), '') <> 'subagent'`,
  `and coalesce(json_extract(${PAYLOAD}, '$.lineage.sideChat'), 0) <> 1`,
  `and coalesce(json_extract(${PAYLOAD}, '$.settledOverride'), '') <> 'settled'`,
  `and (coalesce(json_extract(${PAYLOAD}, '$.settledOverride'), '') <> '' or json_extract(${PAYLOAD}, '$.settledAt') is null)`,
].join(" ");
