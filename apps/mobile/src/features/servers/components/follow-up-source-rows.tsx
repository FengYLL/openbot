import {
  FOLLOW_UP_CONTROL_LIMITS,
  type FollowUpControls,
} from "@openbot/contracts/team-protocol/follow-up-controls-v1";
import { calendarIssueLabel, type FollowUpSourceDraft, sourceAgents } from "@openbot/team-client/follow-ups";
import { Typography } from "heroui-native";
import { View } from "react-native";
import { useUniwind } from "uniwind";
import { MenuButton } from "@/features/servers/components/menu-button";
import { SettingsNote, SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SettingsPicker } from "@/features/settings/components/settings-controls";
import { InlineAction } from "@/shared/components/states/state-views";
import { useText } from "@/shared/lib/text";

type Choice = { id: string; name: string };
type SourceOption = Choice & { agentIds?: readonly string[] | null };
type SourceRow = { id: string; agentId: string };

function SourceGroup({
  title,
  footer,
  add,
  agentLabel,
  options,
  agents,
  rows,
  limit,
  pending,
  onChange,
}: {
  title: string;
  footer: string | undefined;
  add: string;
  agentLabel: string;
  options: readonly SourceOption[];
  agents: readonly Choice[];
  rows: readonly SourceRow[];
  limit: number;
  pending: boolean;
  onChange: (rows: SourceRow[]) => void;
}) {
  const { t } = useText();
  const { theme } = useUniwind();
  const agentsFor = (id: string, chosenId?: string) =>
    sourceAgents(options.find((option) => option.id === id)?.agentIds, agents, chosenId);
  const left = options.filter((option) => !rows.some((row) => row.id === option.id) && agentsFor(option.id).length);
  return (
    <SettingsSection title={title} footer={footer}>
      {rows.flatMap(({ id, agentId }) => {
        const name = options.find((option) => option.id === id)?.name ?? title;
        const readers = agentsFor(id, agentId);
        const source = (
          <SettingsRow
            key={id}
            supportingText={readers.length === 1 ? agents.find((agent) => agent.id === agentId)?.name : undefined}
            trailing={
              <InlineAction
                danger
                label={t("common.remove")}
                accessibilityLabel={`${t("common.remove")} · ${name}`}
                disabled={pending}
                onPress={() => onChange(rows.filter((row) => row.id !== id))}
              />
            }
          >
            <Typography.Paragraph>{name}</Typography.Paragraph>
          </SettingsRow>
        );
        if (readers.length < 2) return [source];
        return [
          source,
          <SettingsRow
            key={`agent:${id}`}
            trailing={
              <SettingsPicker
                label={`${agentLabel} · ${name}`}
                dark={theme === "dark"}
                value={agentId}
                enabled={!pending}
                options={readers.map((agent) => ({ value: agent.id, label: agent.name }))}
                onChange={(next: string) => onChange(rows.map((row) => (row.id === id ? { id, agentId: next } : row)))}
              />
            }
          >
            <Typography.Paragraph>{agentLabel}</Typography.Paragraph>
          </SettingsRow>,
        ];
      })}
      {left.length && rows.length < limit ? (
        <View className="flex-row px-4 py-3">
          <MenuButton
            label={add}
            disabled={pending}
            actions={left.map((option) => ({ id: option.id, title: option.name }))}
            onAction={(id) => {
              const [first] = agentsFor(id);
              if (first) onChange([...rows, { id, agentId: first.id }]);
            }}
          />
        </View>
      ) : null}
    </SettingsSection>
  );
}

export function FollowUpSourceRows({
  controls,
  draft,
  mailboxes,
  agents,
  showMail,
  pending,
  onChange,
}: {
  controls: FollowUpControls;
  draft: FollowUpSourceDraft;
  mailboxes: readonly Choice[];
  agents: readonly Choice[];
  showMail: boolean;
  pending: boolean;
  onChange: (draft: FollowUpSourceDraft) => void;
}) {
  const { t, format } = useText();
  const readers = agents.filter((agent) => draft.mailboxes.some((source) => source.agentId === agent.id));
  const hasCalendars = controls.calendarAccounts.length > 0 || draft.calendars.length > 0;
  return (
    <>
      {showMail && mailboxes.length ? (
        <SourceGroup
          title={t("followUps.email")}
          footer={
            readers.length
              ? t("followUps.mailDetail", { agent: format.list(readers.map((agent) => agent.name)) })
              : undefined
          }
          add={t("followUps.addMailbox")}
          agentLabel={t("followUps.mailAgent")}
          options={mailboxes}
          agents={agents}
          rows={draft.mailboxes.map(({ mailboxId, agentId }) => ({ id: mailboxId, agentId }))}
          limit={FOLLOW_UP_CONTROL_LIMITS.mailboxes}
          pending={pending}
          onChange={(rows) =>
            onChange({ ...draft, mailboxes: rows.map(({ id, agentId }) => ({ mailboxId: id, agentId })) })
          }
        />
      ) : null}
      {hasCalendars ? (
        <SourceGroup
          title={t("followUps.calendar")}
          footer={t("followUps.calendarDetail")}
          add={t("followUps.addCalendar")}
          agentLabel={t("followUps.calendarAgent")}
          options={controls.calendarAccounts}
          agents={agents}
          rows={draft.calendars.map(({ calendarId, agentId }) => ({ id: calendarId, agentId }))}
          limit={FOLLOW_UP_CONTROL_LIMITS.calendars}
          pending={pending}
          onChange={(rows) =>
            onChange({ ...draft, calendars: rows.map(({ id, agentId }) => ({ calendarId: id, agentId })) })
          }
        />
      ) : (
        <SettingsSection title={t("followUps.calendar")}>
          <SettingsRow>
            <Typography.Paragraph>{t("followUps.calendarConnect")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      )}
      {draft.calendars.length && controls.calendarIssue ? (
        <SettingsNote>{t(calendarIssueLabel[controls.calendarIssue])}</SettingsNote>
      ) : null}
    </>
  );
}
