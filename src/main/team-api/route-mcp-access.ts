import { type AgentAccessRole, MCP_SERVERS_CAPABILITY, parseSetMcpAccessInput } from "@openbot/contracts/ipc";
import {
  GITHUB_AGENT_ACCESS_CAPABILITY,
  MCP_ACCESS_CAPABILITY,
  MCP_ACCESS_ROUTES,
} from "@openbot/contracts/team-protocol/mcp-access-v1";
import { sourceText } from "@openbot/i18n/source";
import { Effect, Result } from "effect";
import { mcpAccessIds, mcpAccessSnapshot } from "../mcp-access-store";
import type { TeamApiMcpAccess, TeamApiMcpServerOwners, TeamApiMcpServers } from "./dependencies";
import { HttpError } from "./http-error";
import { requireMcpAccess } from "./mcp-member-access";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireAdmin } from "./request-helpers";

export async function routeMcpAccess(
  context: TeamApiRequestContext,
  mcpServers: Pick<TeamApiMcpServers, "listMcpServers"> | undefined,
  access: TeamApiMcpAccess | undefined,
  owners: TeamApiMcpServerOwners | undefined,
  roles: () => readonly AgentAccessRole[],
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, request, json } = context;
  if (method !== "POST" || (url.pathname !== MCP_ACCESS_ROUTES.read && url.pathname !== MCP_ACCESS_ROUTES.set))
    return "unmatched";
  if (!mcpServers || !access || !capabilities.has(MCP_SERVERS_CAPABILITY) || !capabilities.has(MCP_ACCESS_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.mcpUnsupported"));
  requireMcpAccess(member, capabilities, owners);
  const body = await readJson(request);
  const coversGitHub = member.role !== "member" && capabilities.has(GITHUB_AGENT_ACCESS_CAPABILITY);
  const snapshot = () =>
    mcpAccessSnapshot(
      access,
      mcpAccessIds(mcpServers.listMcpServers(), coversGitHub),
      member,
      roles(),
      (mcpServerId) => owners?.addedBy(mcpServerId, member.id) ?? false,
    );
  if (url.pathname === MCP_ACCESS_ROUTES.read) return json(200, snapshot());
  requireAdmin(member);
  let change: ReturnType<typeof parseSetMcpAccessInput>;
  try {
    change = parseSetMcpAccessInput(body);
  } catch {
    throw new HttpError(400, "Invalid MCP access change.");
  }
  const existing = new Set(mcpAccessIds(mcpServers.listMcpServers(), coversGitHub));
  if (!existing.has(change.mcpServerId)) throw new HttpError(400, "Invalid MCP access change.");
  const saved = await Effect.runPromise(Effect.result(access.set(change, existing)));
  if (Result.isFailure(saved)) {
    if (saved.failure._tag === "McpAccessStale") throw new HttpError(409, sourceText("error.team.mcpAccessStale"));
    throw saved.failure.cause;
  }
  return json(200, snapshot());
}
