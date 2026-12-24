import type { AgentApproval } from "@openbot/contracts/ipc";
import { sourceTextValues } from "@openbot/i18n/source";

export interface SkillEditsApproval {
  skill: string;
  files: string[];
  replaceWith: string | null;
}

const SHOWN_FILES = 3;
const SEPARATOR = ", ";

export function skillEditsFileList(files: readonly string[]): string {
  const shown = files.slice(0, SHOWN_FILES).join(SEPARATOR);
  return files.length > SHOWN_FILES ? `${shown} (+${files.length - SHOWN_FILES})` : shown;
}

export function skillEditsApproval(
  approval: Pick<AgentApproval, "kind" | "command" | "permissions" | "reason">,
): SkillEditsApproval | null {
  const { kind, command, permissions, reason } = approval;
  if (kind !== "permissions" || command !== null || permissions !== null || !reason) return null;
  const replace = sourceTextValues(reason, "status.agent.skillReplaceEdits");
  const values = replace ?? sourceTextValues(reason, "status.agent.skillRemoveEdits");
  if (!values?.skill || !values.files) return null;
  return { skill: values.skill, files: values.files.split(SEPARATOR), replaceWith: replace?.version ?? null };
}
