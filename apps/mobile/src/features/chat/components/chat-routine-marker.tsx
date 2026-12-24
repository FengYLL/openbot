import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import { cleanAgentMessageText } from "@openbot/team-client/agent-message-text";
import { routineRunDetails } from "@openbot/team-client/agent-tasks";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { Typography } from "heroui-native";
import { createContext, useContext, useState } from "react";
import { View } from "react-native";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import type { RoutineMarker, RoutineMarkerEvent, RoutineRunGroup } from "@/features/chat/model/chat-messages";
import { useThreadWaits } from "@/features/workspace/components/use-live-workspace";
import { useMobileWorkspaceActions } from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { loadNewestTaskConversation } from "@/features/workspace/model/task-cache";
import { InlineAction } from "@/shared/components/states/state-views";
import { useText } from "@/shared/lib/text";
import {
  CalendarCheck,
  CalendarClock,
  CalendarPlus,
  CalendarX2,
  CirclePause,
  CircleX,
  Clock3,
  LoaderCircle,
  type OpenBotIcon,
  TriangleAlert,
} from "@/shared/ui/icons";
import {
  ACTIVITY_ICON_SIZE,
  type ActivityColors,
  ChatActivityLine,
  ExpandChevron,
  useActivityColors,
} from "./chat-activity-line";
import { ChatFoldItem, ChatFoldPanel, useChatFold } from "./chat-fold";
import { ChatMarkdown } from "./chat-markdown";
import { Spinner } from "./chat-subagents";

const ROUTINE_MARKER_ICONS: Record<RoutineMarkerEvent, OpenBotIcon> = {
  created: CalendarPlus,
  updated: CalendarClock,
  deleted: CalendarX2,
  queued: Clock3,
  running: LoaderCircle,
  "needs-attention": TriangleAlert,
  succeeded: CalendarCheck,
  failed: CircleX,
  interrupted: CirclePause,
  cancelled: CirclePause,
};

export interface RoutineGroupsState {
  collapse: boolean;
  toggled: Map<string, boolean>;
}

export const RoutineGroupsContext = createContext<RoutineGroupsState>({ collapse: true, toggled: new Map() });

function routineGroupOpen({ collapse, toggled }: RoutineGroupsState, id: string): boolean {
  return toggled.get(id) ?? !collapse;
}

export function routineGroupKind(state: RoutineGroupsState, group: RoutineRunGroup): string {
  if (state.toggled.has(group.id)) return `routine-run-group:toggled:${group.id}`;
  return routineGroupOpen(state, group.id) ? `routine-run-group:${group.runs.length}` : "routine-run-group";
}

function markerColor(event: RoutineMarkerEvent, colors: ActivityColors) {
  if (event === "running") return colors.running;
  if (event === "failed" || event === "needs-attention") return colors.danger;
  return colors.muted;
}

function MarkerIcon({ event, colors }: { event: RoutineMarkerEvent; colors: ActivityColors }) {
  if (event === "running") return <Spinner color={colors.running} size={ACTIVITY_ICON_SIZE} />;
  const Icon = ROUTINE_MARKER_ICONS[event];
  return <Icon size={ACTIVITY_ICON_SIZE} color={markerColor(event, colors)} />;
}

interface RoutineChat {
  canReadRuns: boolean;
  canControlRuns: boolean;
  serverId: string;
  agentId: string;
  openRoutine: ((routineId: string) => void) | undefined;
}

export const RoutineOpenContext = createContext<RoutineChat | null>(null);

const OPENABLE_ROUTINE_EVENTS: ReadonlySet<RoutineMarkerEvent> = new Set(["created", "updated"]);

export function RoutineMarkerRow({ message }: { message: RoutineMarker }) {
  const { t } = useText();
  const colors = useActivityColors();
  const chat = useContext(RoutineOpenContext);
  const openRoutine = chat?.openRoutine;
  const { open, toggle } = useChatFold(`answers:${message.id}`, false);
  if (message.card && chat) return <RoutineRunRow message={message} card={message.card} chat={chat} />;
  const answers = message.quietAnswers ?? [];
  const showRoutine =
    openRoutine && OPENABLE_ROUTINE_EVENTS.has(message.event) ? () => openRoutine(message.routineId) : null;
  const line = (
    <ChatActivityLine
      icon={<MarkerIcon event={message.event} colors={colors} />}
      label={t(message.label)}
      name={message.routineName}
      accessibilityLabel={`${t(message.label)}, ${message.routineName}`}
      {...(answers.length > 0
        ? {
            accessibilityState: { expanded: open },
            onPress: toggle,
            trailing: <ExpandChevron open={open} />,
          }
        : showRoutine
          ? { onPress: showRoutine }
          : {})}
    />
  );
  if (answers.length === 0) return line;
  return (
    <View>
      {line}
      <ChatFoldPanel open={open} className="gap-2 ps-5 pe-1 pt-1">
        {answers.map((answer) => (
          <ChatFoldItem key={answer.id}>
            <ChatMarkdown body={answer.body} color={colors.name} compact finished agentReply />
          </ChatFoldItem>
        ))}
      </ChatFoldPanel>
    </View>
  );
}

function RoutineRunRow({
  message,
  card,
  chat,
}: {
  message: RoutineMarker;
  card: NonNullable<RoutineMarker["card"]>;
  chat: RoutineChat;
}) {
  const { agentId, serverId } = chat;
  const { t, format, errorMessage } = useText();
  const colors = useActivityColors();
  const scope = useQueryScope();
  const queryClient = useQueryClient();
  const { loadAgentTasks, loadArchivedRoutineTask, loadAgentTaskConversation, controlAgentTask, stopRoutineRun } =
    useMobileWorkspaceActions();
  const available = chat.canReadRuns;
  const { open: expanded, toggle } = useChatFold(`run:${card.runId}`, false);
  const [stopping, setStopping] = useState(false);
  const [opening, setOpening] = useState(false);
  const recent = useQuery({
    queryKey: queryKeys.agentTasks(scope, serverId, agentId),
    enabled: available && expanded,
    queryFn: () => loadAgentTasks(agentId, serverId),
    select: (data) => ({
      task: data.tasks.find((item) => item.routineId === message.routineId),
      full: data.tasks.length >= INPUT_LIMITS.agentTasks,
    }),
  }).data;
  const target = { routineId: message.routineId };
  const archived = useQuery({
    queryKey: queryKeys.archivedRoutineTask(scope, serverId, agentId, target),
    enabled: available && expanded && !!recent?.full && !recent.task,
    retry: false,
    queryFn: () => loadArchivedRoutineTask(agentId, target, serverId),
  });
  const task = recent?.task ?? archived.data;
  const taskId = task?.id;
  const waits = useThreadWaits(serverId);
  const running = message.event === "running" || message.event === "needs-attention";
  const pending =
    chat.canControlRuns && running && task
      ? waits.find((wait) => wait.threadId === task.threadId && wait.agentId === agentId)
      : undefined;
  const request = pending?.reason;
  const prompt = pending?.questions?.[0];
  const needsAttention = chat.canControlRuns && (message.event === "needs-attention" || !!request);
  const canStop = chat.canControlRuns && (running || message.event === "queued");
  const threadKey = queryKeys.agentTaskConversation(scope, serverId, taskId ?? "");
  const details = useQuery({
    queryKey: threadKey,
    enabled: available && !!taskId && expanded,
    retry: false,
    queryFn: () =>
      loadNewestTaskConversation(queryClient, threadKey, () =>
        loadAgentTaskConversation({ agentId, taskId: taskId ?? "" }, serverId),
      ),
    select: (snapshot) => routineRunDetails(snapshot.messages, card.runId),
  }).data;
  const stop = async () => {
    if (!canStop || stopping) return;
    setStopping(true);
    try {
      await stopRoutineRun({ agentId, routineId: message.routineId, runId: card.runId }, serverId);
    } catch (error) {
      const title = t("mobile.server.threads.error.stop");
      showFailureAlert(error, "team", title, errorMessage(error, title));
    } finally {
      setStopping(false);
    }
  };
  const time = format.date(new Date(card.createdAt), { hour: "2-digit", minute: "2-digit" });
  const action =
    request === "question"
      ? t("mobile.agent.list.waiting.action.question")
      : request === "takeover"
        ? t("mobile.agent.list.waiting.action.takeover")
        : needsAttention
          ? t("mobile.agent.list.waiting.action.approval")
          : t("mobile.chat.routine.openThread");
  const open = async () => {
    if (!taskId || opening) return;
    setOpening(true);
    try {
      if (task?.state === "closed" && chat.canControlRuns)
        await controlAgentTask("reopen", { agentId, taskId }, serverId);
      const focus =
        running || message.event === "queued"
          ? {}
          : details?.messageId
            ? { messageId: details.messageId }
            : { routineRunId: card.runId };
      router.push({ pathname: "/task/[taskId]", params: { agentId, serverId, taskId, ...focus } });
    } catch (error) {
      const title = t("mobile.server.threads.error.reopen");
      showFailureAlert(error, "team", title, errorMessage(error, title));
    } finally {
      setOpening(false);
    }
  };
  const question = prompt?.question && !prompt.isSecret ? prompt.question : null;
  const progress = running && !needsAttention ? task?.progress : null;
  const answer = message.event === "succeeded" || message.event === "failed" ? details?.answer : undefined;
  const canOpen = available && !!taskId;
  const showsStop = available && canStop;
  const keepsActions = showsStop || (canOpen && needsAttention);
  const hasStatus = Boolean(question || progress);
  const actions = (
    <View className="flex-row flex-wrap items-center gap-4">
      {canOpen && (expanded || needsAttention || !keepsActions) ? (
        <InlineAction label={action} disabled={opening} onPress={() => void open()} />
      ) : null}
      {showsStop ? (
        <InlineAction danger label={t("mobile.workflow.run.stop")} disabled={stopping} onPress={() => void stop()} />
      ) : null}
    </View>
  );
  return (
    <View>
      <ChatActivityLine
        icon={<MarkerIcon event={message.event} colors={colors} />}
        label={t(message.label)}
        name={message.routineName}
        meta={time}
        accessibilityLabel={`${message.routineName}, ${t(message.label)}, ${time}`}
        {...(available && (taskId || recent?.full || !recent)
          ? {
              accessibilityState: { expanded },
              onPress: toggle,
              trailing: <ExpandChevron open={expanded} />,
            }
          : {})}
      />
      {hasStatus ? (
        <View className="gap-1 ps-6 pe-1 pb-1">
          {question ? (
            <Typography.Paragraph type="body-sm" numberOfLines={3}>
              {question}
            </Typography.Paragraph>
          ) : null}
          {progress ? (
            <Typography.Paragraph type="body-xs" numberOfLines={2} style={{ color: colors.name }}>
              {progress}
            </Typography.Paragraph>
          ) : null}
        </View>
      ) : null}
      <ChatFoldPanel
        open={expanded && (details !== undefined || (canOpen && !keepsActions))}
        className={keepsActions ? "gap-1 ps-6 pe-1 pb-1" : "gap-1 ps-6 pe-1"}
      >
        {details ? (
          <ChatFoldItem>
            <View className="gap-1">
              <Typography.Paragraph type="body-xs" numberOfLines={3} style={{ color: colors.muted }}>
                {details.instruction.replace(/\s+/gu, " ").trim()}
              </Typography.Paragraph>
              {details.steps.map((step) => (
                <Typography.Paragraph key={step.id} type="body-xs" numberOfLines={1} style={{ color: colors.dim }}>
                  {step.text}
                </Typography.Paragraph>
              ))}
              {answer ? (
                <ChatMarkdown body={cleanAgentMessageText(answer)} color={colors.name} compact finished agentReply />
              ) : null}
            </View>
          </ChatFoldItem>
        ) : null}
        {canOpen && !keepsActions ? <ChatFoldItem index={1}>{actions}</ChatFoldItem> : null}
      </ChatFoldPanel>
      {keepsActions ? <View className="ps-6 pe-1">{actions}</View> : null}
    </View>
  );
}

export function RoutineRunGroupRow({ group }: { group: RoutineRunGroup }) {
  const { t, format } = useText();
  const colors = useActivityColors();
  const groupsState = useContext(RoutineGroupsContext);
  const { open, toggle } = useChatFold(`runs:${group.id}`, routineGroupOpen(groupsState, group.id), (next) =>
    groupsState.toggled.set(group.id, next),
  );
  const lead = group.runs.find((run) => run.event === "failed") ?? group.runs.at(-1);
  const title = group.routineName ?? t("mobile.chat.routine.group.title");
  const count = group.runs.length;
  return (
    <View>
      <ChatActivityLine
        icon={<MarkerIcon event={lead?.event ?? "updated"} colors={colors} />}
        name={title}
        accessibilityState={{ expanded: open }}
        accessibilityLabel={[
          title,
          lead?.event === "failed" ? t(lead.label) : null,
          t("mobile.chat.routine.group.count", { count }),
        ]
          .filter(Boolean)
          .join(", ")}
        onPress={toggle}
        trailing={
          <>
            <View className="min-w-5 items-center rounded-full bg-control px-1.5">
              <Typography.Paragraph
                type="body-xs"
                className="font-medium"
                maxFontSizeMultiplier={1.4}
                style={{ color: colors.muted, fontVariant: ["tabular-nums"] }}
              >
                {format.number(count)}
              </Typography.Paragraph>
            </View>
            <ExpandChevron open={open} />
          </>
        }
      />
      <ChatFoldPanel open={open} className="ps-5">
        {group.runs.map((run, index) => (
          <ChatFoldItem key={run.id} index={index}>
            <RoutineMarkerRow message={run} />
          </ChatFoldItem>
        ))}
      </ChatFoldPanel>
    </View>
  );
}
