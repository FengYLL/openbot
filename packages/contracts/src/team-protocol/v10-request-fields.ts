import { isDynamicRecord } from "../runtime-values";
import { agentFirstRequest } from "./agent-first-request-v1";
import { decodeAgentQuietStart } from "./agent-quiet-start-v1";
import { decodeApprovalAnswerScope } from "./approval-request-scope-v1";
import { isAgentCreateRoute } from "./current";

export function requestFieldsV10(method: string, path: string, value: unknown) {
  const fields = {
    ...decodeApprovalAnswerScope(method, path, value),
    ...decodeAgentQuietStart(method, path, value),
    ...(isAgentCreateRoute(method, path) && isDynamicRecord(value) ? agentFirstRequest(value) : undefined),
  };
  return Object.keys(fields).length ? fields : undefined;
}
