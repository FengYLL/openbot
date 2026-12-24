import {
  MEMBER_ACCOUNT_USAGE_CAPABILITY,
  MEMBER_ACCOUNT_USAGE_ROUTES,
} from "@openbot/contracts/team-protocol/member-account-usage-v1";
import { sourceText } from "@openbot/i18n/source";
import { agentAccountUse } from "../../backend/agent/agent-account-use";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { TeamApiAgents, TeamApiProviderAccounts } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson } from "./request-helpers";

export async function routeMemberAccountUsage(
  context: TeamApiRequestContext,
  agents: Pick<TeamApiAgents, "listAgents" | "getStatus">,
  providerAccounts: Pick<TeamApiProviderAccounts, "usage"> | undefined,
  hiddenAgentIds: ReadonlySet<string>,
): Promise<RouteOutcome> {
  const { method, url, capabilities, request, json } = context;
  if (method !== "POST" || url.pathname !== MEMBER_ACCOUNT_USAGE_ROUTES.list) return "unmatched";
  if (!providerAccounts || !capabilities.has(MEMBER_ACCOUNT_USAGE_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.providersUnsupported"));
  await readJson(request);
  const usable = agentAccountUse(
    agents.listAgents().filter((agent) => !hiddenAgentIds.has(agent.id)),
    agents.getStatus().providers,
  );
  const { limits } = await runCauseEffect(providerAccounts.usage());
  return json(200, {
    limits: limits.filter((limit) => limit.accountId !== undefined && usable(limit.id, limit.accountId)),
  });
}
