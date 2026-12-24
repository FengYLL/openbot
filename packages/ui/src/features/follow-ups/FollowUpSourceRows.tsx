import type { FollowUpControls } from "@openbot/contracts/team-protocol/follow-up-controls-v1";
import { FOLLOW_UP_CONTROL_LIMITS } from "@openbot/contracts/team-protocol/follow-up-controls-v1";
import { calendarIssueLabel, type FollowUpSourceDraft, sourceAgents } from "@openbot/team-client/follow-ups";
import {
  Button,
  buttonVariants,
  DropdownMenu,
  IconButton,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
  Plus,
  SearchSelect,
  X,
} from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { createMemo, createUniqueId, For, Show } from "solid-js";

type Choice = { id: string; name: string };
type SourceOption = Choice & { agentIds?: readonly string[] | null };
type SourceRow = { id: string; agentId: string };

function SourceGroup(props: {
  title: string;
  detail: string | undefined;
  issue?: string | undefined;
  connect?: (() => void) | undefined;
  add: string;
  agentLabel: string;
  options: readonly SourceOption[];
  agents: readonly Choice[];
  rows: readonly SourceRow[];
  limit: number;
  mount: HTMLElement | undefined;
  onChange: (rows: SourceRow[]) => void;
}) {
  const { t } = useText();
  const titleId = createUniqueId();
  const agentsFor = (id: string, chosenId?: string) =>
    sourceAgents(props.options.find((option) => option.id === id)?.agentIds, props.agents, chosenId);
  const left = createMemo(() =>
    props.options.filter((option) => !props.rows.some((row) => row.id === option.id) && agentsFor(option.id).length),
  );
  const name = (id: string) => props.options.find((option) => option.id === id)?.name ?? props.title;
  const agent = (id: string) => props.agents.find((entry) => entry.id === id) ?? null;
  const assign = (id: string, agentId: string) =>
    props.onChange(props.rows.map((row) => (row.id === id ? { id, agentId } : row)));
  function add(id: string | undefined) {
    const first = id && agentsFor(id)[0];
    if (first && id) props.onChange([...props.rows, { id, agentId: first.id }]);
  }
  return (
    <section class="follow-up-source-group" aria-labelledby={titleId}>
      <div class="follow-up-source-row">
        <ItemContent>
          <ItemTitle id={titleId}>{props.title}</ItemTitle>
          <Show when={props.detail}>{(detail) => <ItemDescription>{detail()}</ItemDescription>}</Show>
        </ItemContent>
        <Show
          when={props.options.length || props.rows.length}
          fallback={
            <Show when={props.connect}>
              {(connect) => (
                <Button type="button" size="sm" variant="outline" onClick={() => connect()()}>
                  {t("agent.error.openMarketplace")}
                </Button>
              )}
            </Show>
          }
        >
          <Show when={left().length > 0 && props.rows.length < props.limit}>
            <Show
              when={left().length > 1}
              fallback={
                <Button type="button" size="sm" variant="outline" onClick={() => add(left()[0]?.id)}>
                  <Plus aria-hidden="true" /> {props.add}
                </Button>
              }
            >
              <DropdownMenu.Root placement="bottom-end" gutter={4}>
                <DropdownMenu.Trigger type="button" class={buttonVariants({ variant: "outline", size: "sm" })}>
                  <Plus aria-hidden="true" /> {props.add}
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal mount={props.mount ?? document.body}>
                  <DropdownMenu.Content>
                    <For each={left()} keyed={(option) => option.id}>
                      {(option) => (
                        <DropdownMenu.Item onSelect={() => add(option().id)}>
                          <bdi>{option().name}</bdi>
                        </DropdownMenu.Item>
                      )}
                    </For>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            </Show>
          </Show>
        </Show>
      </div>
      <Show when={props.issue}>
        {(issue) => (
          <p class="follow-up-source-issue" role="status">
            {issue()}
          </p>
        )}
      </Show>
      <Show when={props.rows.length}>
        <div class="follow-up-previews">
          <For each={props.rows} keyed={(row) => row.id}>
            {(row) => (
              <div class="follow-up-source-row">
                <ItemContent>
                  <ItemTitle>
                    <bdi>{name(row().id)}</bdi>
                  </ItemTitle>
                  <Show when={agentsFor(row().id, row().agentId).length === 1 && agent(row().agentId)}>
                    {(only) => (
                      <ItemDescription>
                        <bdi>{only().name}</bdi>
                      </ItemDescription>
                    )}
                  </Show>
                </ItemContent>
                <ItemActions>
                  <Show when={agentsFor(row().id, row().agentId).length > 1}>
                    <SearchSelect
                      class="settings-modal-select settings-modal-link-select"
                      size="sm"
                      placement="bottom-end"
                      mount={props.mount}
                      aria-label={`${props.agentLabel} · ${name(row().id)}`}
                      options={[...agentsFor(row().id, row().agentId)]}
                      value={agent(row().agentId)}
                      label={(entry) => entry.name}
                      optionValue={(entry) => `id:${entry.id}`}
                      onChange={(entry) => assign(row().id, entry.id)}
                    />
                  </Show>
                  <IconButton
                    type="button"
                    variant="ghost"
                    label={`${t("common.remove")} · ${name(row().id)}`}
                    onClick={() => props.onChange(props.rows.filter((entry) => entry.id !== row().id))}
                  >
                    <X />
                  </IconButton>
                </ItemActions>
              </div>
            )}
          </For>
        </div>
      </Show>
    </section>
  );
}

export function FollowUpSourceRows(props: {
  controls: FollowUpControls;
  draft: FollowUpSourceDraft;
  mailboxes: readonly Choice[];
  agents: readonly Choice[];
  showMail: boolean;
  mount: HTMLElement | undefined;
  openApps: () => void;
  onChange: (draft: FollowUpSourceDraft) => void;
}) {
  const { t, format } = useText();
  const mailRows = () => props.draft.mailboxes.map(({ mailboxId, agentId }) => ({ id: mailboxId, agentId }));
  const calendarRows = () => props.draft.calendars.map(({ calendarId, agentId }) => ({ id: calendarId, agentId }));
  const mailDetail = () => {
    const used = props.agents.filter((agent) => props.draft.mailboxes.some((source) => source.agentId === agent.id));
    return used.length ? t("followUps.mailDetail", { agent: format.list(used.map((agent) => agent.name)) }) : undefined;
  };
  const issue = () => {
    const value = props.draft.calendars.length ? props.controls.calendarIssue : null;
    return value ? t(calendarIssueLabel[value]) : undefined;
  };
  return (
    <>
      <Show when={props.showMail && props.mailboxes.length > 0}>
        <SourceGroup
          title={t("followUps.email")}
          detail={mailDetail()}
          add={t("followUps.addMailbox")}
          agentLabel={t("followUps.mailAgent")}
          options={props.mailboxes}
          agents={props.agents}
          rows={mailRows()}
          limit={FOLLOW_UP_CONTROL_LIMITS.mailboxes}
          mount={props.mount}
          onChange={(rows) =>
            props.onChange({ ...props.draft, mailboxes: rows.map(({ id, agentId }) => ({ mailboxId: id, agentId })) })
          }
        />
      </Show>
      <SourceGroup
        title={t("followUps.calendar")}
        detail={t(
          props.controls.calendarAccounts.length || props.draft.calendars.length
            ? "followUps.calendarDetail"
            : "followUps.calendarConnect",
        )}
        issue={issue()}
        connect={props.openApps}
        add={t("followUps.addCalendar")}
        agentLabel={t("followUps.calendarAgent")}
        options={props.controls.calendarAccounts}
        agents={props.agents}
        rows={calendarRows()}
        limit={FOLLOW_UP_CONTROL_LIMITS.calendars}
        mount={props.mount}
        onChange={(rows) =>
          props.onChange({ ...props.draft, calendars: rows.map(({ id, agentId }) => ({ calendarId: id, agentId })) })
        }
      />
    </>
  );
}
