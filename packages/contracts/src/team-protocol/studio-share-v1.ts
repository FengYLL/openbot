import { STUDIO_SHARE_PROBLEMS, STUDIO_SHARE_URL_LIMIT } from "../game-studio";
import { adminRoute, boolean, count, fields, identifier, oneOf, string, variant } from "./admin-wire";

export const STUDIO_SHARE_CAPABILITY = "studio-share-v1";
export const STUDIO_SHARE_ROUTE = "/v1/studio-share";

export const STUDIO_SHARE_CODEC = adminRoute(
  variant({
    status: fields({ kind: oneOf("status"), agentId: identifier }),
    share: fields({ kind: oneOf("share"), agentId: identifier }),
    stop: fields({ kind: oneOf("stop"), agentId: identifier }),
  }),
  variant({
    shared: fields({
      kind: oneOf("shared"),
      url: string(STUDIO_SHARE_URL_LIMIT),
      expiresAt: count,
      current: boolean,
    }),
    private: fields({ kind: oneOf("private") }),
    refused: fields({ kind: oneOf("refused"), problem: oneOf(...STUDIO_SHARE_PROBLEMS) }),
    unavailable: fields({ kind: oneOf("unavailable") }),
  }),
);
