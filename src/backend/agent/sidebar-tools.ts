import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  type SidebarLayoutAction,
  type SidebarPin,
  sidebarFolderAncestors,
  sidebarFolderParents,
} from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { z } from "zod";
import type { SidebarLayoutStore } from "../sidebar-layout-store";
import { openBotToolFailure, openBotToolResult } from "./routine-tools";
import { ToolOperationFailed, toolStep, toToolOperationFailed } from "./tool-operation";

const sectionId = z.string().min(1).max(INPUT_LIMITS.identifier);
const name = z.string().trim().min(1).max(INPUT_LIMITS.sidebarSectionName);
export const createSectionToolSchema = z.object({ name, parentId: sectionId.nullish() }).strict();
export const moveSectionToolSchema = z.object({ sectionId, parentId: sectionId.nullable() }).strict();
export const renameSectionToolSchema = z.object({ sectionId, name }).strict();
export const deleteSectionToolSchema = z.object({ sectionId }).strict();
export const assignAgentSectionToolSchema = z
  .object({
    agentId: z.string().min(1).max(INPUT_LIMITS.identifier),
    sectionId: z
      .string()
      .nullable()
      .refine((id) => id === null || sectionId.safeParse(id).success, "sectionId needs a section id, or null."),
  })
  .strict();

export const SIDEBAR_TOOL_NAMES: ReadonlySet<string> = new Set([
  "list_sections",
  "create_section",
  "move_section",
  "rename_section",
  "delete_section",
  "assign_agent_section",
]);

export type AgentSidebar = Pick<SidebarLayoutStore, "getSnapshot" | "mutate" | "withProfileAssignment" | "removeAgent">;

export type AgentSidebarUnpin = (personId: string, chat: SidebarPin) => Effect.Effect<void, unknown>;
export type SidebarChatUnpin = (chat: SidebarPin) => Effect.Effect<void, unknown>;

function targetSectionIds(action: SidebarLayoutAction | null): string[] {
  if (!action) return [];
  const sectionId = "sectionId" in action ? action.sectionId : null;
  const parentId = "parentId" in action ? action.parentId : null;
  return [sectionId, parentId].filter((id) => id !== null && id !== undefined);
}

export const handleSidebarTool = Effect.fn("SidebarTools.handle")(function* (
  tool: string,
  args: unknown,
  sidebar: AgentSidebar | null,
  agentIds: () => ReadonlySet<string>,
  channelIds: () => ReadonlySet<string>,
  unpin: SidebarChatUnpin | null,
) {
  let action: SidebarLayoutAction | null;
  let movedChat: SidebarPin | null = null;
  switch (tool) {
    case "list_sections":
      action = null;
      break;
    case "create_section": {
      const { name, parentId } = yield* toolStep(() => createSectionToolSchema.parse(args));
      action = { type: "create", name, ...(parentId ? { parentId } : {}) };
      break;
    }
    case "move_section":
      action = {
        type: "nest",
        ...(yield* toolStep(() => moveSectionToolSchema.parse(args))),
        beforeSectionId: null,
      };
      break;
    case "rename_section":
      action = { type: "rename", ...(yield* toolStep(() => renameSectionToolSchema.parse(args))) };
      break;
    case "delete_section":
      action = { type: "delete", ...(yield* toolStep(() => deleteSectionToolSchema.parse(args))) };
      break;
    case "assign_agent_section": {
      const assignment = yield* toolStep(() => assignAgentSectionToolSchema.parse(args));
      if (!agentIds().has(assignment.agentId) && !channelIds().has(assignment.agentId))
        return openBotToolFailure(
          "Unknown agent or channel. Use an id from openbot.list_agents or openbot.list_channels.",
        );
      action = { type: "assign", ...assignment };
      if (assignment.sectionId !== null)
        movedChat = { kind: channelIds().has(assignment.agentId) ? "channel" : "agent", id: assignment.agentId };
      break;
    }
    default:
      return null;
  }
  if (!sidebar) return yield* new ToolOperationFailed({ cause: new Error("Sidebar sections are unavailable.") });
  const current = sidebar.getSnapshot();
  const unknownSectionId = targetSectionIds(action).find(
    (targetId) => !current.sections.some((section) => section.id === targetId),
  );
  if (unknownSectionId !== undefined)
    return openBotToolFailure(
      `Unknown sidebar section "${unknownSectionId}". Use a sectionId from openbot.list_sections, not a section name.`,
    );
  if (action?.type === "nest") {
    const parents = sidebarFolderParents(current);
    if ((parents.get(action.sectionId) ?? null) === action.parentId) return openBotToolResult(current);
    if (
      action.parentId !== null &&
      [action.parentId, ...sidebarFolderAncestors(parents, action.parentId)].includes(action.sectionId)
    )
      return openBotToolFailure("A section cannot move into itself or into a section that it holds.");
  }
  const layout = action
    ? yield* sidebar.mutate(action, new Set([...agentIds(), ...channelIds()])).pipe(toToolOperationFailed)
    : current;
  if (unpin && movedChat) yield* unpin(movedChat).pipe(Effect.ignore({ log: "Warn" }));
  return openBotToolResult(layout);
});
