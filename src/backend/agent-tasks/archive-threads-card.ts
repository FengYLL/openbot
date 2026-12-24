import { normalizeUiBlockSpec, type UiBlockSpec } from "@openbot/contracts/ui-blocks";
import { sourceText } from "@openbot/i18n/source";
import type { AgentThreadRecord } from "../agent-threads/agent-thread-store";

export const ARCHIVE_THREADS_ACTION_ID = "archive";

export function archiveThreadsCardSpec(threads: readonly AgentThreadRecord[]): UiBlockSpec | null {
  return normalizeUiBlockSpec({
    type: "confirm",
    title: sourceText("status.agent.archiveThreads.title", { count: threads.length }),
    preview: threads.map((thread) => `- ${literalMarkdown(thread.title)}`).join("\n"),
    actions: [
      { id: ARCHIVE_THREADS_ACTION_ID, label: sourceText("status.agent.archiveThreads.archive"), style: "primary" },
      { id: "cancel", label: sourceText("status.provider.confirmCancel") },
    ],
  });
}

function literalMarkdown(text: string): string {
  return text.replace(/\s+/gu, " ").replace(/[\\`*_[\]<>#~$|]/gu, "\\$&");
}
