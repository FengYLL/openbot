import { isDynamicRecord, isString } from "../runtime-values";
import {
  type AdminDecoder,
  adminRoute,
  boolean,
  count,
  empty,
  fields,
  identifier,
  list,
  nullable,
  type OptionalRouteCodec,
  oneOf,
  string,
} from "./admin-wire";

export const CHANNEL_THREADS_CAPABILITY = "channel-threads-v1";
export const CHANNEL_THREADS_ROUTES = {
  list: "/v1/channel-threads/list",
  command: "/v1/channel-threads/command",
} as const;

export const CHANNEL_THREADS_PAGE_SIZE = 500;
const MEMBER_LIMIT = 500;

const title = string(80);
const thread = fields({
  id: identifier,
  parentChannelId: identifier,
  title,
  archived: boolean,
  createdAt: string(80),
  updatedAt: string(80),
  unreadCount: count,
  activeTasks: count,
  openTasks: count,
  lastMessage: nullable(
    fields(
      { authorName: string(200), text: string(160), at: string(80) },
      {
        author: fields({ kind: oneOf("member", "agent", "coordinator"), id: identifier }),
        status: oneOf("streaming", "completed", "failed", "interrupted"),
      },
    ),
  ),
  threads: list(fields({ agentId: identifier, threadId: identifier }), MEMBER_LIMIT),
});

const target = { operationId: identifier, threadId: identifier };
const commands: ReadonlyMap<string, AdminDecoder> = new Map([
  ["create", fields({ type: oneOf("create"), ...target, channelId: identifier, title })],
  ["rename", fields({ type: oneOf("rename"), ...target, title })],
  ["archive", fields({ type: oneOf("archive"), ...target })],
  ["restore", fields({ type: oneOf("restore"), ...target })],
  ["delete", fields({ type: oneOf("delete"), ...target })],
]);
const command: AdminDecoder = (value) => {
  const decode = isDynamicRecord(value) && isString(value.type) ? commands.get(value.type) : undefined;
  if (!decode) throw new Error("Invalid channel thread command.");
  return decode(value);
};

export const CHANNEL_THREADS_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [
    CHANNEL_THREADS_ROUTES.list,
    adminRoute(
      fields({}, { after: identifier }),
      fields({ threads: list(thread, CHANNEL_THREADS_PAGE_SIZE) }, { next: identifier }),
    ),
  ],
  [CHANNEL_THREADS_ROUTES.command, adminRoute(command, empty)],
]);
