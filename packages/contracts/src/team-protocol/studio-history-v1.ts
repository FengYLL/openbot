import { STUDIO_VERSIONS_PAGE } from "../game-studio";
import { adminRoute, boolean, count, fields, identifier, list, oneOf, string, variant } from "./admin-wire";

export const STUDIO_HISTORY_CAPABILITY = "studio-history-v1";
export const STUDIO_HISTORY_ROUTE = "/v1/studio-history";

const revision = string(40);
const version = fields({ id: revision, number: count, savedAt: count }, { messageId: identifier, restoredFrom: count });
export const STUDIO_HISTORY_CODEC = adminRoute(
  variant({
    list: fields({ kind: oneOf("list"), agentId: identifier }, { before: revision }),
    preview: fields({ kind: oneOf("preview"), agentId: identifier, version: revision }),
    restore: fields({ kind: oneOf("restore"), agentId: identifier, version: revision, current: revision }),
  }),
  variant({
    versions: fields({
      kind: oneOf("versions"),
      items: list(version, STUDIO_VERSIONS_PAGE),
      older: boolean,
      canRestore: boolean,
      busy: boolean,
    }),
    empty: fields({ kind: oneOf("empty") }),
    restored: fields({ kind: oneOf("restored"), previous: revision, version: revision }),
    busy: fields({ kind: oneOf("busy") }),
    changed: fields({ kind: oneOf("changed") }),
    unavailable: fields({ kind: oneOf("unavailable") }),
  }),
);
