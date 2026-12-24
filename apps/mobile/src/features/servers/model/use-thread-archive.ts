import { type AgentTask, agentAccessRank } from "@openbot/contracts/ipc";
import { finishedThreads } from "@openbot/team-client/agent-tasks";
import { useToast } from "heroui-native";
import { useMemo, useRef } from "react";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import { useAgentAccessLevels } from "@/features/servers/model/use-server-roles";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { currentText } from "@/shared/lib/text";

export interface ThreadArchive {
  finished: AgentTask[];
  archive: (taskIds: string[]) => void;
}

export function useThreadArchive(
  serverId: string,
  agentId: string | undefined,
  tasks: readonly AgentTask[],
  reads: { reads: ReadonlyMap<string, { unreadCount: number }> | null; ready: boolean; failed: boolean },
): ThreadArchive | null {
  const { toast } = useToast();
  const { archiveAgentThreads, controlAgentTask } = useMobileWorkspaceActions();
  const supported = useMobileWorkspaceSelector((workspace) => workspace.canArchiveThreads(serverId));
  const access = useAgentAccessLevels(serverId);
  const level = agentId ? access.level(agentId) : null;
  const canChat = !access.limited || agentAccessRank(level ?? "none") >= agentAccessRank("chat");
  const unread = reads.reads;
  const finished = useMemo(
    () => finishedThreads(tasks, (task) => unread?.get(task.id)?.unreadCount ?? 0),
    [tasks, unread],
  );
  const busy = useRef(false);
  if (!agentId || !supported || !canChat || !reads.ready || reads.failed || finished.length === 0) return null;

  const restore = async (taskIds: readonly string[]) => {
    const failures: unknown[] = [];
    for (const taskId of taskIds)
      await controlAgentTask("reopen", { agentId, taskId }, serverId).catch((cause: unknown) => failures.push(cause));
    if (failures.length === 0) return;
    const text = currentText();
    const title = text.t("mobile.server.threads.error.reopen");
    showFailureAlert(failures[0], "team", title, text.errorMessage(failures[0], title));
  };
  const archive = async (taskIds: string[]) => {
    if (busy.current || taskIds.length === 0) return;
    busy.current = true;
    const text = currentText();
    try {
      const archived = await archiveAgentThreads({ agentId, taskIds }, serverId);
      toast.show({
        label: text.t("mobile.server.threads.archiveFinished.done", { count: archived.taskIds.length }),
        actionLabel: text.t("mobile.server.threads.archiveFinished.undo"),
        onActionPress: ({ hide }) => {
          hide();
          void restore(archived.taskIds);
        },
      });
    } catch (cause) {
      const title = text.t("mobile.server.threads.error.close");
      showFailureAlert(cause, "team", title, text.errorMessage(cause, title));
    } finally {
      busy.current = false;
    }
  };
  return { finished, archive: (taskIds) => void archive(taskIds) };
}
