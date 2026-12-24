import {
  ATTENTION_LEVELS,
  type AttentionLevel,
  type FollowUpClearAction,
} from "@openbot/contracts/team-protocol/follow-up-controls-v1";
import type { FollowUpChange } from "@openbot/contracts/team-protocol/follow-ups-v1";
import {
  attentionDetail,
  attentionLabel,
  type FollowUpClearBatch,
  type FollowUpEventRow,
  type FollowUpGroup,
  type FollowUpMove,
  followUpClearBatches,
  followUpClearChange,
  followUpClearCount,
  followUpCleared,
  followUpControlsServer,
  followUpEventMove,
  followUpEventRows,
  followUpMeetingTime,
  followUpMove,
  followUpSnoozeText,
  snoozeUntil,
  unavailableReason,
} from "@openbot/team-client/follow-ups";
import { Typography } from "heroui-native";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { useUniwind } from "uniwind";
import { MenuButton } from "@/features/servers/components/menu-button";
import type { PersonalFollowUps } from "@/features/servers/model/use-follow-ups";
import { SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SettingsPicker } from "@/features/settings/components/settings-controls";
import { InlineAction } from "@/shared/components/states/state-views";
import { useText } from "@/shared/lib/text";

const HOUR = 3_600_000;

type MeetingAction = "done" | "dismiss" | "hour" | "unsnooze";
type ListProps = { groups: readonly FollowUpGroup[]; state: PersonalFollowUps };

export function useMinuteClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function AttentionSettings({ state }: { state: PersonalFollowUps }) {
  const { t } = useText();
  const { theme } = useUniwind();
  const { preferences, pending } = state;
  const servers = state.groups.map(followUpControlsServer);
  const several = state.groups.length > 1;
  if (!preferences.alerts || !servers.length) return null;
  return (
    <SettingsSection title={several ? t("followUps.attention") : undefined}>
      {servers.map((server) => {
        const label = several ? server.name : t("followUps.attention");
        const { controls } = server;
        if (!server.online)
          return (
            <SettingsRow key={server.id} value={t(unavailableReason(server))}>
              <Typography.Paragraph>{label}</Typography.Paragraph>
            </SettingsRow>
          );
        if (server.failed || state.controlsFailed(server.id))
          return (
            <SettingsRow
              key={server.id}
              onPress={state.retry}
              disclosure={false}
              value={t("common.retry")}
              supportingText={t("error.agent.followUpsRead")}
            >
              <Typography.Paragraph>{label}</Typography.Paragraph>
            </SettingsRow>
          );
        if (!controls)
          return (
            <SettingsRow key={server.id} value={t("common.loading")}>
              <Typography.Paragraph>{label}</Typography.Paragraph>
            </SettingsRow>
          );
        return (
          <SettingsRow
            key={server.id}
            supportingText={t(attentionDetail[controls.attention])}
            trailing={
              <SettingsPicker
                label={several ? `${t("followUps.attention")} · ${server.name}` : label}
                value={controls.attention}
                dark={theme === "dark"}
                enabled={!pending}
                options={ATTENTION_LEVELS.map((value) => ({ value, label: t(attentionLabel[value]) }))}
                onChange={(attention: AttentionLevel) =>
                  void state.controls(server.id, { kind: "attention", revision: controls.revision, attention })
                }
              />
            }
          >
            <Typography.Paragraph>{label}</Typography.Paragraph>
          </SettingsRow>
        );
      })}
    </SettingsSection>
  );
}

export function ClearFollowUps({ groups, state, now }: ListProps & { now: number }) {
  const { t, format } = useText();
  const old = followUpClearBatches(groups, "old", now);
  const all = followUpClearBatches(groups, "all", now);
  if (!all.length) return null;
  const total = (batches: readonly FollowUpClearBatch[]) => format.number(followUpClearCount(batches));
  async function clear(batches: readonly FollowUpClearBatch[], action: FollowUpClearAction) {
    for (const batch of batches)
      if (!(await state.controls(batch.serverId, followUpClearChange(batch, action)))) return;
  }
  function choose(id: string) {
    if (id === "old") void clear(old, "dismiss");
    if (id === "all") void clear(all, "dismiss");
    if (id === "done") void clear(all, "done");
  }
  return (
    <SettingsSection>
      <SettingsRow
        supportingText={old.length ? t("followUps.clearHint") : undefined}
        trailing={
          <MenuButton
            iconOnly
            label={t("followUps.clearItems")}
            disabled={state.pending}
            actions={[
              ...(old.length ? [{ id: "old", title: t("followUps.clearOld", { total: total(old) }) }] : []),
              { id: "all", title: t("followUps.clearAll", { total: total(all) }) },
              { id: "done", title: t("followUps.clearDone", { total: total(all) }) },
            ]}
            onAction={choose}
          />
        }
      >
        <Typography.Paragraph>{t("followUps.clearItems")}</Typography.Paragraph>
      </SettingsRow>
    </SettingsSection>
  );
}

export function ClearedFollowUps({ state, now }: { state: PersonalFollowUps; now: number }) {
  const { t, format } = useText();
  const cleared = followUpCleared(state.groups, now);
  if (!cleared) return null;
  async function restore(servers: NonNullable<typeof cleared>["servers"]) {
    for (const server of servers) if (!(await state.controls(server.serverId, server.change))) return;
  }
  return (
    <SettingsSection>
      <SettingsRow
        trailing={
          <InlineAction
            label={t("followUps.undo")}
            disabled={state.pending}
            onPress={() => void restore(cleared.servers)}
          />
        }
      >
        <Typography.Paragraph>{t("followUps.cleared", { total: format.number(cleared.count) })}</Typography.Paragraph>
      </SettingsRow>
    </SettingsSection>
  );
}

export function UpcomingMeetings({ groups, state, now }: ListProps & { now: number }) {
  const { t } = useText();
  const [lastMove, setLastMove] = useState<FollowUpMove | null>(null);
  const rows = followUpEventRows(groups, now);
  const recent = followUpEventMove(groups, lastMove);
  async function change({ serverId, event }: FollowUpEventRow, action: MeetingAction) {
    const settings = groups.find((group) => group.id === serverId)?.snapshot?.settings;
    if (!settings) return;
    const command: FollowUpChange =
      action === "hour"
        ? { kind: "snooze", id: event.id, until: snoozeUntil(settings, "hour") }
        : { kind: "item", id: event.id, action };
    if (await state.change(serverId, command)) setLastMove(followUpMove(serverId, command));
  }
  async function reopen(serverId: string, command: FollowUpChange) {
    if (await state.change(serverId, command)) setLastMove(null);
  }
  return (
    <>
      {recent ? (
        <SettingsSection>
          <SettingsRow
            supportingText={t(recent.event.state === "done" ? "common.done" : "followUps.dismissed")}
            trailing={
              <InlineAction
                label={t("followUps.reopen")}
                disabled={state.pending}
                onPress={() => void reopen(recent.serverId, recent.reverse)}
              />
            }
          >
            <Typography.Paragraph>{recent.event.title}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      ) : null}
      {rows.length ? (
        <SettingsSection title={t("followUps.comingUp")}>
          {rows.map((row) => (
            <Meeting
              key={row.key}
              row={row}
              now={now}
              pending={state.pending}
              showServer={state.groups.length > 1}
              change={(action) => void change(row, action)}
            />
          ))}
        </SettingsSection>
      ) : null}
    </>
  );
}

function Meeting({
  row,
  now,
  pending,
  showServer,
  change,
}: {
  row: FollowUpEventRow;
  now: number;
  pending: boolean;
  showServer: boolean;
  change: (action: MeetingAction) => void;
}) {
  const { t, format } = useText();
  const { event, timezone, agentName, serverName } = row;
  const date = (at: string) => followUpMeetingTime(at, timezone, t, format, now);
  const snoozable = !event.snoozedUntil && Date.parse(event.startAt) - now > 2 * HOUR;
  const details = [
    date(event.startAt),
    event.snoozedUntil ? followUpSnoozeText(event.snoozedUntil, timezone, t, format, now) : null,
    agentName,
    showServer ? serverName : null,
  ]
    .filter(Boolean)
    .join(" · ");
  function more(action: string) {
    if (action === "hour" || action === "unsnooze" || action === "dismiss") change(action);
  }
  return (
    <SettingsRow
      supportingText={details}
      trailing={
        <View className="flex-row items-center gap-2">
          <InlineAction
            label={t("common.done")}
            accessibilityLabel={`${t("common.done")} · ${event.title}`}
            disabled={pending}
            onPress={() => change("done")}
          />
          <MenuButton
            iconOnly
            label={`${t("followUps.more")} · ${event.title}`}
            disabled={pending}
            actions={[
              ...(snoozable ? [{ id: "hour", title: `${t("followUps.snooze")} · ${t("followUps.hour")}` }] : []),
              ...(event.snoozedUntil ? [{ id: "unsnooze", title: t("followUps.unsnooze") }] : []),
              { id: "dismiss", title: t("followUps.dismiss"), attributes: { destructive: true } },
            ]}
            onAction={more}
          />
        </View>
      }
    >
      <Typography.Paragraph>{event.title}</Typography.Paragraph>
      {event.reason === event.title ? null : (
        <Typography.Paragraph type="body-sm" className="text-grouped-secondary">
          {event.reason}
        </Typography.Paragraph>
      )}
    </SettingsRow>
  );
}
