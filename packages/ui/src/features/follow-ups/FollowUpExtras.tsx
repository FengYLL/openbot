import { ATTENTION_LEVELS, type FollowUpClearAction } from "@openbot/contracts/team-protocol/follow-up-controls-v1";
import type { FollowUpChange } from "@openbot/contracts/team-protocol/follow-ups-v1";
import {
  attentionDetail,
  attentionLabel,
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
} from "@openbot/team-client/follow-ups";
import {
  Button,
  buttonVariants,
  CalendarClock,
  Check,
  ChevronDown,
  DropdownMenu,
  Ellipsis,
  IconButton,
  RotateCcw,
} from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { PreferenceSelect } from "./AssistancePanel";
import type { FollowUpSettingsAction } from "./FollowUpsPanel";
import { ServerStatus } from "./PersonalFollowUpSettings";

export function AttentionSettings(props: FollowUpSettingsAction & { selectMount: HTMLElement | undefined }) {
  const { t } = useText();
  const servers = createMemo(() => props.groups.map(followUpControlsServer));
  const several = () => props.groups.length > 1;
  const titled = () => several() || servers().some((server) => !server.online);
  onSettled(() => props.viewDetails("settings"));
  return (
    <Show when={servers().length && props.preferences.alerts}>
      <section class="follow-up-settings-rows" aria-label={t("followUps.attention")}>
        <Show when={titled()}>
          <h3 class="follow-up-attention-title">{t("followUps.attention")}</h3>
        </Show>
        <For each={servers()} keyed={(server) => server.id}>
          {(server) => (
            <Show
              when={server().online && !server().failed && server().controls}
              fallback={<ServerStatus server={server()} multiple={several()} retry={props.retryServer} />}
            >
              {(controls) => (
                <PreferenceSelect
                  label={several() ? server().name : t("followUps.attention")}
                  description={t(attentionDetail[controls().attention])}
                  options={[...ATTENTION_LEVELS]}
                  value={controls().attention}
                  disabled={props.pending}
                  format={(level) => t(attentionLabel[level])}
                  mount={props.selectMount}
                  onChange={(attention) =>
                    void props.controls(server().id, {
                      kind: "attention",
                      revision: controls().revision,
                      attention,
                    })
                  }
                />
              )}
            </Show>
          )}
        </For>
      </section>
    </Show>
  );
}

type ListProps = Pick<FollowUpSettingsAction, "controls" | "change" | "pending"> & {
  groups: readonly FollowUpGroup[];
};

export function ClearFollowUps(props: ListProps) {
  const { t, format } = useText();
  const old = createMemo(() => followUpClearBatches(props.groups, "old"));
  const all = createMemo(() => followUpClearBatches(props.groups, "all"));
  const total = (batches: ReturnType<typeof old>) => format.number(followUpClearCount(batches));
  async function clear(batches: ReturnType<typeof old>, action: FollowUpClearAction) {
    for (const batch of batches) {
      if (!(await props.controls(batch.serverId, followUpClearChange(batch, action)))) return;
    }
  }
  return (
    <Show when={all().length}>
      <DropdownMenu.Root placement="bottom-end" gutter={4}>
        <DropdownMenu.Trigger class={buttonVariants({ variant: "ghost", size: "sm" })} disabled={props.pending}>
          {t("followUps.clearItems")}
          <ChevronDown aria-hidden="true" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content class="follow-up-clear-menu">
            <Show when={old().length}>
              <DropdownMenu.Item onSelect={() => void clear(old(), "dismiss")}>
                {t("followUps.clearOld", { total: total(old()) })}
              </DropdownMenu.Item>
            </Show>
            <DropdownMenu.Item onSelect={() => void clear(all(), "dismiss")}>
              {t("followUps.clearAll", { total: total(all()) })}
            </DropdownMenu.Item>
            <DropdownMenu.Item onSelect={() => void clear(all(), "done")}>
              {t("followUps.clearDone", { total: total(all()) })}
            </DropdownMenu.Item>
            <Show when={old().length}>
              <DropdownMenu.Separator />
              <p class="follow-up-clear-hint">{t("followUps.clearHint")}</p>
            </Show>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </Show>
  );
}

export function ClearedFollowUps(props: ListProps & { now: number }) {
  const { t, format } = useText();
  const cleared = createMemo(() => followUpCleared(props.groups, props.now));
  async function restore(servers: NonNullable<ReturnType<typeof cleared>>["servers"]) {
    for (const server of servers) await props.controls(server.serverId, server.change);
  }
  return (
    <Show when={cleared()}>
      {(result) => (
        <div class="follow-up-result" role="status">
          <span>{t("followUps.cleared", { total: format.number(result().count) })}</span>
          <Button size="sm" variant="outline" disabled={props.pending} onClick={() => void restore(result().servers)}>
            <RotateCcw /> {t("followUps.undo")}
          </Button>
        </div>
      )}
    </Show>
  );
}

export function UpcomingMeetings(props: ListProps & { now: number }) {
  const { t, format } = useText();
  const rows = createMemo(() => followUpEventRows(props.groups, props.now));
  const [lastMove, setLastMove] = createSignal<FollowUpMove | null>(null);
  const recent = createMemo(() => followUpEventMove(props.groups, lastMove()));
  const when = (time: string, timezone: string) => followUpMeetingTime(time, timezone, t, format, props.now);
  const snoozable = (row: FollowUpEventRow) =>
    !row.event.snoozedUntil && Date.parse(row.event.startAt) - props.now > 2 * 3_600_000;
  async function change(row: FollowUpEventRow, action: "done" | "dismiss" | "unsnooze" | "hour") {
    const settings = props.groups.find((group) => group.id === row.serverId)?.snapshot?.settings;
    if (!settings) return;
    const command =
      action === "hour"
        ? ({ kind: "snooze", id: row.event.id, until: snoozeUntil(settings, "hour") } as const)
        : ({ kind: "item", id: row.event.id, action } as const);
    if (await props.change(row.serverId, command)) setLastMove(followUpMove(row.serverId, command));
  }
  async function reopen(serverId: string, command: FollowUpChange) {
    if (await props.change(serverId, command)) setLastMove(null);
  }
  return (
    <>
      <Show when={recent()}>
        {(result) => (
          <div class="follow-up-result" role="status">
            <div>
              <span class="follow-up-note">
                {t(result().event.state === "done" ? "common.done" : "followUps.dismissed")}
              </span>
              <div dir="auto">{result().event.title}</div>
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={props.pending}
              onClick={() => void reopen(result().serverId, result().reverse)}
            >
              <RotateCcw /> {t("followUps.reopen")}
            </Button>
          </div>
        )}
      </Show>
      <Show when={rows().length}>
        <h4 class="follow-up-note">{t("followUps.comingUp")}</h4>
        <div class="follow-up-previews">
          <For each={rows()} keyed={(row) => row.key}>
            {(row) => (
              <article class="follow-up-meeting" aria-label={row().event.title}>
                <CalendarClock aria-hidden="true" />
                <div class="follow-up-meeting-text">
                  <bdi>{row().event.title}</bdi>
                  <Show when={row().event.reason !== row().event.title}>
                    <p dir="auto">{row().event.reason}</p>
                  </Show>
                  <div class="follow-up-meta">
                    <Show when={row().event.snoozedUntil}>
                      {(time) => (
                        <time datetime={time()}>
                          {followUpSnoozeText(time(), row().timezone, t, format, props.now)}
                        </time>
                      )}
                    </Show>
                    <Show when={row().agentName}>{(name) => <bdi>{name()}</bdi>}</Show>
                    <Show when={props.groups.length > 1}>
                      <bdi>{row().serverName}</bdi>
                    </Show>
                  </div>
                </div>
                <time datetime={row().event.startAt}>{when(row().event.startAt, row().timezone)}</time>
                <div class="follow-up-meeting-actions">
                  <IconButton
                    variant="ghost"
                    label={`${t("common.done")} · ${row().event.title}`}
                    disabled={props.pending}
                    onClick={() => void change(row(), "done")}
                  >
                    <Check />
                  </IconButton>
                  <DropdownMenu.Root placement="bottom-end" gutter={4}>
                    <DropdownMenu.Trigger
                      aria-label={`${t("followUps.more")} · ${row().event.title}`}
                      class={buttonVariants({ variant: "ghost", size: "icon" })}
                      disabled={props.pending}
                    >
                      <Ellipsis aria-hidden="true" />
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Portal>
                      <DropdownMenu.Content>
                        <Show when={snoozable(row())}>
                          <DropdownMenu.Item onSelect={() => void change(row(), "hour")}>
                            {t("followUps.snooze")} · {t("followUps.hour")}
                          </DropdownMenu.Item>
                        </Show>
                        <Show when={row().event.snoozedUntil}>
                          <DropdownMenu.Item onSelect={() => void change(row(), "unsnooze")}>
                            {t("followUps.unsnooze")}
                          </DropdownMenu.Item>
                        </Show>
                        <DropdownMenu.Item onSelect={() => void change(row(), "dismiss")}>
                          {t("followUps.dismiss")}
                        </DropdownMenu.Item>
                      </DropdownMenu.Content>
                    </DropdownMenu.Portal>
                  </DropdownMenu.Root>
                </div>
              </article>
            )}
          </For>
        </div>
      </Show>
    </>
  );
}
