import {
  CHANNEL_CHATS_CAPABILITY,
  type ChannelSideThread,
  canAdministerServer,
  channelThreadTitle,
  parseChannelThreadCommand,
  type TeamRole,
} from "@openbot/contracts/ipc";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import {
  CHANNEL_THREADS_CAPABILITY,
  CHANNEL_THREADS_PAGE_SIZE,
  CHANNEL_THREADS_ROUTES,
} from "@openbot/contracts/team-protocol/channel-threads-v1";
import { sourceText } from "@openbot/i18n/source";
import type { ChannelService } from "../../backend/channel-service";
import { runCauseEffect } from "../../backend/effect-boundary";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson } from "./request-helpers";
import { channelVisible, requireVisibleChannel } from "./route-channels";

export async function routeChannelThreads(
  context: TeamApiRequestContext,
  channels: ChannelService | undefined,
  hiddenAgentIds: ReadonlySet<string>,
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, request, json } = context;
  if (method !== "POST" || !Object.values(CHANNEL_THREADS_ROUTES).some((path) => path === url.pathname))
    return "unmatched";
  if (!channels || !capabilities.has(CHANNEL_CHATS_CAPABILITY) || !capabilities.has(CHANNEL_THREADS_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.channelsUnsupported"));
  const body = await readJson(request);
  if (url.pathname === CHANNEL_THREADS_ROUTES.list)
    return json(200, channelThreadPage(visibleChannelThreads(channels, member, hiddenAgentIds), body));
  const command = threadCommand(body);
  requireVisibleChannel(
    channels,
    command.type === "create" ? command.channelId : command.threadId,
    canAdministerServer(member.role) ? new Set() : hiddenAgentIds,
  );
  if (command.type === "delete" && !canAdministerServer(member.role))
    throw new HttpError(403, sourceText("error.team.membersCannotDeleteChannels"));
  await runCauseEffect(channels.threadCommand(command, { id: member.id, name: member.name ?? "Team member" }));
  return json(200, {});
}

export function channelThreadPage(visible: readonly ChannelSideThread[], body: unknown) {
  const after = isDynamicRecord(body) && isString(body.after) ? body.after : null;
  const rest = visible
    .filter((thread) => after === null || thread.id > after)
    .sort((left, right) => (left.id < right.id ? -1 : 1));
  const threads = rest.slice(0, CHANNEL_THREADS_PAGE_SIZE);
  const last = threads.at(-1);
  return { threads, ...(last && rest.length > threads.length ? { next: last.id } : {}) };
}

function threadCommand(body: unknown) {
  if (
    isDynamicRecord(body) &&
    (body.type === "create" || body.type === "rename") &&
    !(isString(body.title) && channelThreadTitle(body.title))
  )
    throw new HttpError(400, sourceText("error.backend.threadTitleRequired"));
  try {
    return parseChannelThreadCommand(body);
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : "Invalid channel thread command.");
  }
}

export function visibleChannelThreads(
  channels: Pick<ChannelService, "store">,
  member: { id: string; role: TeamRole | null },
  hiddenAgentIds: ReadonlySet<string>,
): ChannelSideThread[] {
  const hidden: ReadonlySet<string> = canAdministerServer(member.role) ? new Set() : hiddenAgentIds;
  return channels.store
    .sideThreads(member.id, false, hidden)
    .filter((thread) => channelVisible(channels, thread.parentChannelId, hidden))
    .map((thread) => {
      const author = thread.lastMessage?.author;
      return author?.kind === "agent" && hidden.has(author.id)
        ? { ...thread, lastMessage: channels.store.latestPreviewWithoutAgents(thread.id, hidden) }
        : thread;
    });
}
