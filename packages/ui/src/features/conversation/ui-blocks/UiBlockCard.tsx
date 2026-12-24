import type { UiBlockState } from "@openbot/contracts/ui-blocks";
import { Bubble, BubbleContent, Button, ChevronRight, Spinner } from "@openbot/ui";
import type { JSX } from "@solidjs/web";
import { children, createSignal, createUniqueId, Show, untrack } from "solid-js";
import { useText } from "../../../text";
import { useCardAccent } from "../CardAgent";
import { type ClosedUiBlockStatus, StatusMark } from "./card-status";
import { UiBlockActions } from "./UiBlockActions";

export interface UiBlockCardProps extends Pick<UiBlockState, "status"> {
  title?: JSX.Element | undefined;
  subtitle?: JSX.Element | undefined;
  outcome?: string | undefined;
  icon?: JSX.Element | undefined;
  report?: boolean | undefined;
  danger?: boolean | undefined;
  busy?: boolean | undefined;
  waiting?: boolean | undefined;
  waitingLabel?: string | undefined;
  outcomeIcon?: JSX.Element | undefined;
  error?: string | undefined;
  onSkip?: (() => void) | undefined;
  onOpen?: ((trigger: HTMLElement) => void) | undefined;
  openLabel?: string | undefined;
  actions?: JSX.Element | undefined;
  footerStart?: JSX.Element | undefined;
  class?: string | undefined;
  elementRef?: ((element: HTMLElement) => void) | undefined;
  children?: JSX.Element;
}

const outcomeKeys = {
  answered: "uiBlock.status.answered",
  expired: "uiBlock.outcome.expired",
  closed: "uiBlock.outcome.closed",
} as const;

function slot(read: () => JSX.Element) {
  const content = children(read);
  const present = () => content.toArray().some((node) => Boolean(node) || node === 0);
  return { content, present };
}

export function UiBlockCard(props: UiBlockCardProps) {
  const { t } = useText();
  const heading = slot(() => props.title);
  const subtitle = slot(() => props.subtitle);
  const icon = slot(() => props.icon);
  const outcomeIcon = slot(() => props.outcomeIcon);
  const body = slot(() => props.children);
  const footerStart = slot(() => props.footerStart);
  const actions = slot(() => props.actions);
  const cardAccent = useCardAccent();
  const titleId = createUniqueId();
  const detailsId = createUniqueId();
  const labelId = () => (heading.present() ? titleId : undefined);
  const [expanded, setExpanded] = createSignal(false);
  const pending = () => props.status === "pending";
  const recordStatus = (): ClosedUiBlockStatus | undefined =>
    props.status === "pending" || props.report ? undefined : props.status;
  const live = () => recordStatus() === undefined;
  const outcomeText = () => {
    if (props.outcome?.trim()) return props.outcome;
    const status = recordStatus();
    return status ? t(outcomeKeys[status]) : "";
  };
  const waiting = () => props.waiting === true && pending() && props.busy !== true;
  const openedPending = untrack(pending);
  const settled = () => openedPending && !pending();
  const hasDetails = () => !live() && (subtitle.present() || body.present());
  const detailsShown = () => live() || expanded();
  const footerShown = () => live() && (actions.present() || footerStart.present() || Boolean(props.onSkip));
  const sending = () => props.busy === true && live();
  return (
    <Bubble
      variant="muted"
      class={["ui-block-card", cardAccent.classes(), props.class]}
      style={cardAccent.style()}
      data-status={props.status}
      data-report={props.report ? "" : undefined}
      data-record={live() ? undefined : ""}
      data-expanded={hasDetails() && expanded() ? "" : undefined}
      data-danger={props.danger ? "" : undefined}
      data-settled={settled() ? "" : undefined}
      ref={(element: HTMLDivElement) => props.elementRef?.(element)}
    >
      <BubbleContent
        as="article"
        class="ui-block-content"
        aria-labelledby={labelId()}
        aria-busy={props.busy ? "true" : undefined}
      >
        <header class="ui-block-header">
          <span class="ui-block-mark">
            <Show when={recordStatus()} fallback={icon.content()} keyed>
              {(status) => (
                <Show when={outcomeIcon.present()} fallback={<StatusMark status={status} />}>
                  {outcomeIcon.content()}
                </Show>
              )}
            </Show>
          </span>
          <div class="ui-block-heading">
            <Show when={heading.present()}>
              <h3 id={titleId} class="ui-block-title">
                {heading.content()}
              </h3>
            </Show>
            <Show when={outcomeText()}>
              <span class="ui-block-outcome" role="status">
                {outcomeText()}
              </span>
            </Show>
            <Show when={waiting()}>
              <span class={props.waitingLabel ? "ui-block-aside" : "sr-only"} role="status">
                {props.waitingLabel ?? t("uiBlock.status.waiting")}
              </span>
            </Show>
            <Show when={live() && subtitle.present()}>
              <p class="ui-block-subtitle">{subtitle.content()}</p>
            </Show>
          </div>
          <Show when={live() && props.onOpen}>
            {(open) => (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                class="ui-block-open"
                aria-label={props.openLabel ?? t("chat.actionCard.open")}
                aria-describedby={labelId()}
                onClick={(event) => open()(event.currentTarget)}
              >
                <ChevronRight aria-hidden="true" />
              </Button>
            )}
          </Show>
          <Show when={hasDetails()}>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              class="ui-block-open"
              aria-label={t("update.provider.showDetails")}
              aria-describedby={labelId()}
              aria-expanded={expanded() ? "true" : "false"}
              aria-controls={expanded() ? detailsId : undefined}
              onClick={() => setExpanded((open) => !open)}
            >
              <ChevronRight aria-hidden="true" />
            </Button>
          </Show>
        </header>
        <Show when={detailsShown() && (body.present() || !live())}>
          <div class="ui-block-body" id={detailsId}>
            <Show when={!live() && subtitle.present()}>
              <p class="ui-block-subtitle">{subtitle.content()}</p>
            </Show>
            {body.content()}
          </div>
        </Show>
        <Show when={live() && props.error}>
          <p class="ui-block-error" role="alert">
            {props.error}
          </p>
        </Show>
        <Show when={footerShown()}>
          <footer class="ui-block-card-footer">
            <div class="ui-block-footer-note">
              {footerStart.content()}
              <Show when={sending()}>
                <span class="ui-block-sending" role="status">
                  <Spinner size="sm" />
                  {t("common.sending")}
                </span>
              </Show>
            </div>
            <UiBlockActions
              skip={
                <Show when={props.onSkip}>
                  {(skip) => (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      class="ui-block-skip"
                      aria-describedby={labelId()}
                      disabled={props.busy === true}
                      onClick={() => skip()()}
                    >
                      {t("uiBlock.skip")}
                    </Button>
                  )}
                </Show>
              }
            >
              {actions.content()}
            </UiBlockActions>
          </footer>
        </Show>
      </BubbleContent>
    </Bubble>
  );
}
