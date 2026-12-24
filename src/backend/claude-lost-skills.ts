import { stat } from "node:fs/promises";
import type { DynamicRecord } from "@openbot/contracts/runtime-values";
import { readTranscriptLines } from "./claude-history";
import { getArray, getString, isRecord } from "./protocol";

const LOST_SKILL_LIMIT = 20;

const SKILL_RECORD = /"compact_boundary"|"invoked_skills"|"commandName"|<command-message>/;

const TYPED_SKILL = /^<command-message>[^<]*<\/command-message>\s*<command-name>\/([^<\s]+)<\/command-name>/;

function skillRecord(line: string): DynamicRecord | null {
  if (!SKILL_RECORD.test(line)) return null;
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  return isRecord(entry) && entry.isSidechain !== true ? entry : null;
}

function openedSkill(entry: DynamicRecord): string | null {
  const result = entry.toolUseResult;
  if (isRecord(result))
    return result.success === true && result.status !== "forked" ? getString(result, "commandName") : null;
  return TYPED_SKILL.exec(getString(entry.message, "content") ?? "")?.[1] ?? null;
}

function restoredSkills(entry: DynamicRecord): string[] {
  if (getString(entry.attachment, "type") !== "invoked_skills") return [];
  return getArray(entry.attachment, "skills").flatMap((skill) => getString(skill, "name") ?? []);
}

export async function claudeSkillsLostAtCompaction(
  transcript: string,
  processStartedAt: number,
  signal: AbortSignal,
): Promise<string[]> {
  const { size } = await stat(transcript);
  const openedBefore = new Set<string>();
  const knownToProcess = new Set<string>();
  for await (const { line } of readTranscriptLines(transcript, signal, 0, size)) {
    const entry = skillRecord(line);
    if (!entry) continue;
    if (entry.type === "system" && entry.subtype === "compact_boundary") {
      openedBefore.clear();
      knownToProcess.clear();
      continue;
    }
    for (const name of restoredSkills(entry)) knownToProcess.add(name);
    const skill = openedSkill(entry);
    if (skill === null) continue;
    if (Date.parse(getString(entry, "timestamp") ?? "") >= processStartedAt) knownToProcess.add(skill);
    else {
      openedBefore.delete(skill);
      openedBefore.add(skill);
    }
  }
  return [...openedBefore].filter((skill) => !knownToProcess.has(skill)).slice(-LOST_SKILL_LIMIT);
}

export function lostSkillsNote(skills: readonly string[]): string {
  return `OpenBot note, not a message from the user. You opened these skills earlier in this conversation, and the compaction removed their instructions: ${skills.join(", ")}. Before you continue work that one of them covers, open it again with the Skill tool, and do not repeat steps that are already done. If a skill is not available now, continue without it. Do not mention this note.`;
}
