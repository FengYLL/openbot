import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import type {
  CreateLocalSkillInput,
  InstalledSkill,
  LocalSkillRevisionInput,
  MarketplaceSkillDetail,
  ReviseLocalSkillInput,
  SetEnabledSkillInput,
  SkillConversationEvent,
  UninstallSkillInput,
} from "@openbot/contracts/ipc";
import { GITHUB_SKILL_ID_MAX_LENGTH } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { Effect, Result } from "effect";
import { z } from "zod";
import type { ToolApprovalDecision } from "./attention-registry";
import { ToolOperationFailed, toolStep } from "./tool-operation";

const sourcePath = z.string().min(1).max(INPUT_LIMITS.path);
const skillId = z.string().regex(/^local-skill-[\da-f-]{36}$/u);
const revision = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const createSkillSchema = z.object({ sourcePath }).strict();
const reviseSkillSchema = z.object({ skillId, expectedRevision: revision, sourcePath }).strict();
export const readSkillSchema = z.object({ skillId, revision: revision.optional() }).strict();
const targetAgentId = z
  .string()
  .trim()
  .min(1)
  .max(INPUT_LIMITS.identifier)
  .describe("Stable id of the agent to change, from list_agents. Omit it to change your own agent.")
  .optional();
const installedSkillId = z.string().trim().min(1).max(GITHUB_SKILL_ID_MAX_LENGTH);
export const installLocalSkillSchema = z.object({ agentId: targetAgentId, skillId, revision }).strict();
const setSkillEnabledSchema = z
  .object({ agentId: targetAgentId, skillId: installedSkillId, enabled: z.boolean() })
  .strict();
const uninstallSkillSchema = z.object({ agentId: targetAgentId, skillId: installedSkillId }).strict();

export interface UnreadableLocalSkill {
  skillId: string;
  error: string;
}

export interface LocalSkillListing {
  skills: MarketplaceSkillDetail[];
  unreadable: UnreadableLocalSkill[];
}

export interface LocalSkillEdits {
  name: string;
  files: string[];
  fingerprint: string;
}

export interface SkillEditsQuestion {
  agentId: string;
  name: string;
  files: readonly string[];
  fingerprint: string;
  replaceWith: number | null;
}

export type AskAboutSkillEdits = (
  question: SkillEditsQuestion,
) => Effect.Effect<ToolApprovalDecision, ToolOperationFailed>;

interface SkillToolCaller {
  callerId?: string;
}

export interface LocalSkillTools {
  create(input: CreateLocalSkillInput & SkillToolCaller): Effect.Effect<MarketplaceSkillDetail, ToolOperationFailed>;
  revise(input: ReviseLocalSkillInput & SkillToolCaller): Effect.Effect<MarketplaceSkillDetail, ToolOperationFailed>;
  list(): Effect.Effect<LocalSkillListing, ToolOperationFailed>;
  get(
    input: LocalSkillRevisionInput & SkillToolCaller,
  ): Effect.Effect<MarketplaceSkillDetail & { archivePath: string }, ToolOperationFailed>;
  install(
    input: LocalSkillRevisionInput & SkillToolCaller & { agentId: string; revision: number; replaceModified?: boolean },
  ): Effect.Effect<InstalledSkill, ToolOperationFailed>;
  edits(input: LocalSkillRevisionInput & { agentId: string }): Effect.Effect<LocalSkillEdits, ToolOperationFailed>;
  listInstalled(agentId: string): Effect.Effect<InstalledSkill[], ToolOperationFailed>;
  setEnabled(input: SetEnabledSkillInput): Effect.Effect<InstalledSkill, ToolOperationFailed>;
  uninstall(input: UninstallSkillInput): Effect.Effect<void, ToolOperationFailed>;
}

export const LOCAL_SKILL_TOOL_DEFINITIONS = [
  {
    name: "create_skill",
    description:
      "Create a reusable local skill from a folder inside your workspace after the user asks to create a skill. Follow openbot-skill-creator. Saves to the shared local library and installs for you. Does not publish or execute scripts.",
    shape: createSkillSchema.shape,
  },
  {
    name: "revise_skill",
    description:
      "Publish a local skill revision from a workspace folder when asked. expectedRevision is the version you read. Installs for you only. Never edit installed copies: it blocks updates.",
    shape: reviseSkillSchema.shape,
  },
  {
    name: "list_local_skills",
    description: "List shared skills stored on this computer, including their current revisions.",
    shape: {},
  },
  {
    name: "read_local_skill",
    description: "Read a local skill's instructions, file list and revision before using or revising it.",
    shape: readSkillSchema.shape,
  },
  {
    name: "install_local_skill",
    description:
      "Install a selected local skill revision for yourself or another local agent when the user asks to add or update it. Omit agentId for yourself. Preserves disabled state. If its files were changed, the owner first approves a card.",
    shape: installLocalSkillSchema.shape,
  },
  {
    name: "set_skill_enabled",
    description:
      "Turn an installed skill on or off for yourself or another local agent. Omit agentId for yourself. Get the skillId from read_agent. Refuses to turn off a skill whose files were changed.",
    shape: setSkillEnabledSchema.shape,
  },
  {
    name: "uninstall_skill",
    description:
      "Remove an installed skill from yourself or another local agent when the user asks. Omit agentId for yourself. Get the skillId from read_agent. If its files were changed, the owner first approves a card. Cannot remove a workspace folder skill. The local library keeps the skill.",
    shape: uninstallSkillSchema.shape,
  },
];

function skillToolSummary(skill: MarketplaceSkillDetail) {
  return {
    id: skill.id,
    slug: skill.slug,
    name: skill.name,
    description: skill.description,
    version: skill.version,
    updatedAt: skill.updatedAt,
  };
}

const LISTED_SKILL_FILES = 200;

function skillToolDetail(skill: MarketplaceSkillDetail) {
  return {
    ...skillToolSummary(skill),
    files: skill.files.slice(0, LISTED_SKILL_FILES),
    ...(skill.files.length > LISTED_SKILL_FILES ? { moreFiles: skill.files.length - LISTED_SKILL_FILES } : {}),
    instructions: skill.instructions,
    ...(skill.examplePrompt ? { examplePrompt: skill.examplePrompt } : {}),
  };
}

const skillEditsFailure = (message: string) => new ToolOperationFailed({ cause: new Error(message) });

const withSkillEdits = Effect.fn("SkillTools.withEdits")(function* <A>(input: {
  api: LocalSkillTools;
  target: { agentId: string; skillId: string; revision?: number };
  refusal: string;
  ask: AskAboutSkillEdits | undefined;
  run: (discardEdits: boolean) => Effect.Effect<A, ToolOperationFailed>;
}): Effect.fn.Return<A, ToolOperationFailed> {
  const { api, target, refusal, ask, run } = input;
  const first = yield* Effect.result(run(false));
  if (Result.isSuccess(first)) return first.success;
  const { cause } = first.failure;
  if (!(cause instanceof Error) || cause.message !== refusal) return yield* first.failure;
  if (!ask)
    return yield* skillEditsFailure(
      "This skill has local changes, and only the owner can discard them. Do not retry in this turn and do not change the installed files. Tell the user to ask for this in your OpenBot chat, or to open Skills in the agent's settings and select Update or Uninstall there.",
    );
  const shown = yield* api.edits(target);
  if (shown.files.length === 0) return yield* first.failure;
  const decision = yield* ask({
    agentId: target.agentId,
    name: shown.name,
    files: shown.files,
    fingerprint: shown.fingerprint,
    replaceWith: target.revision ?? null,
  });
  if (decision === "cancel")
    return yield* skillEditsFailure("Nobody answered the card, so the installed skill and its local changes stay.");
  if (decision !== "accept")
    return yield* skillEditsFailure(
      "The user selected Keep my edits, so the installed skill and its local changes stay. Do not replace or remove it another way, and do not ask again for this request.",
    );
  const current = yield* api.edits(target);
  if (current.fingerprint !== shown.fingerprint)
    return yield* skillEditsFailure(
      "The installed skill changed while the card was open, so nothing was replaced or removed. Call this tool again once: the user then sees a new card.",
    );
  return yield* run(true);
});

export const runLocalSkillTool = Effect.fn("SkillTools.run")(function* (
  api: LocalSkillTools,
  agentId: string,
  tool: string,
  args: unknown,
  targetAgent: (agentId: string | undefined) => string,
  onChanged?: (event: SkillConversationEvent) => void,
  askAboutEdits?: AskAboutSkillEdits,
) {
  switch (tool) {
    case "create_skill": {
      const input = yield* toolStep(() => createSkillSchema.parse(args));
      const skill = yield* api.create({ agentId, callerId: agentId, ...input });
      onChanged?.({ action: "created", skillId: skill.id, revision: skill.version, skillName: skill.name });
      return skillToolDetail(skill);
    }
    case "revise_skill": {
      const input = yield* toolStep(() => reviseSkillSchema.parse(args));
      const skill = yield* api.revise({ agentId, callerId: agentId, ...input });
      onChanged?.({ action: "revised", skillId: skill.id, revision: skill.version, skillName: skill.name });
      return skillToolDetail(skill);
    }
    case "read_local_skill": {
      const input = yield* toolStep(() => readSkillSchema.parse(args));
      const skill = yield* api.get({
        callerId: agentId,
        skillId: input.skillId,
        ...(input.revision === undefined ? {} : { revision: input.revision }),
      });
      return { ...skillToolDetail(skill), archivePath: skill.archivePath };
    }
    case "install_local_skill": {
      const input = yield* toolStep(() => installLocalSkillSchema.parse(args));
      const target = yield* toolStep(() => targetAgent(input.agentId));
      const skill = yield* withSkillEdits({
        api,
        target: { agentId: target, skillId: input.skillId, revision: input.revision },
        refusal: sourceText("error.skill.replaceModified"),
        ask: askAboutEdits,
        run: (replaceModified) => api.install({ ...input, agentId: target, callerId: agentId, replaceModified }),
      });
      onChanged?.({
        action: "installed",
        skillId: skill.skillId,
        revision: skill.installedVersion,
        skillName: skill.name,
      });
      return skill;
    }
    case "list_local_skills": {
      const { skills, unreadable } = yield* api.list();
      const listed = skills.map(skillToolSummary);
      return unreadable.length ? { skills: listed, unreadable } : listed;
    }
    case "set_skill_enabled": {
      const input = yield* toolStep(() => setSkillEnabledSchema.parse(args));
      const target = yield* toolStep(() => targetAgent(input.agentId));
      return yield* api.setEnabled({ ...input, agentId: target });
    }
    case "uninstall_skill": {
      const input = yield* toolStep(() => uninstallSkillSchema.parse(args));
      const target = yield* toolStep(() => targetAgent(input.agentId));
      const installed = yield* api.listInstalled(target);
      if (!installed.some((skill) => skill.skillId === input.skillId && skill.origin !== "workspace")) {
        return yield* new ToolOperationFailed({ cause: new Error(sourceText("error.skill.notFound")) });
      }
      yield* withSkillEdits({
        api,
        target: { agentId: target, skillId: input.skillId },
        refusal: sourceText("error.skill.removeModified"),
        ask: askAboutEdits,
        run: (removeModified) => api.uninstall({ agentId: target, skillId: input.skillId, removeModified }),
      });
      return { agentId: target, skillId: input.skillId, removed: true };
    }
    default:
      return yield* new ToolOperationFailed({ cause: new Error("Unknown local skill tool.") });
  }
});
