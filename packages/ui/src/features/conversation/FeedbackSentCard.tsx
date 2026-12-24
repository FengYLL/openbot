import { type FeedbackOutcome, feedbackIssueUrl } from "@openbot/contracts/feedback";
import type { WithdrawFeedbackStatus } from "@openbot/contracts/ipc";
import type { AppTextKey } from "@openbot/i18n";
import { Button, ExternalLink, MessageSquareText, Pencil, Trash2 } from "@openbot/ui";
import { createSignal, createUniqueId, Show } from "solid-js";
import { useText } from "../../text";
import { UiBlockActions } from "./ui-blocks/UiBlockActions";
import { UiBlockCard } from "./ui-blocks/UiBlockCard";

const WITHDRAW_FAILURES = {
  signedOut: "chat.feedbackSent.removeSignedOut",
  notYours: "chat.feedbackSent.removeNotYours",
  unavailable: "chat.feedbackSent.removeUnavailable",
  limited: "chat.feedbackSent.removeLimited",
  notFound: "chat.feedbackSent.removeNotFound",
  moved: "chat.feedbackSent.removeMoved",
} as const satisfies Record<Exclude<WithdrawFeedbackStatus, "withdrawn">, AppTextKey>;

const CARD_TITLE = {
  sent: "chat.feedbackSent.title",
  known: "chat.feedbackKnown.title",
  done: "chat.feedbackDone.title",
  withdrawn: "chat.feedbackWithdrawn.title",
} as const satisfies Record<string, AppTextKey>;

type Step = "closed" | "choosing" | "confirming";

export function FeedbackSentCard(props: {
  title: string;
  number: number;
  url: string;
  withdrawn?: boolean | undefined;
  outcome?: FeedbackOutcome | null | undefined;
  onOpenLink?: ((url: string) => void) | undefined;
  onFix?: (() => void) | undefined;
  onWithdraw?: (() => Promise<WithdrawFeedbackStatus>) | undefined;
  onAskRemove?: (() => void) | undefined;
}) {
  const { t } = useText();
  const panelId = createUniqueId();
  const [step, setStep] = createSignal<Step>("closed");
  const [removing, setRemoving] = createSignal(false);
  const [removed, setRemoved] = createSignal(false);
  const [composerFilled, setComposerFilled] = createSignal(false);
  const [failure, setFailure] = createSignal<AppTextKey | null>(null);
  const withdrawn = () => props.withdrawn === true || removed();
  const state = () => {
    if (withdrawn()) return "withdrawn";
    return props.outcome?.kind ?? "sent";
  };
  const original = () => (props.outcome?.kind === "known" ? props.outcome.original : null);
  const linkNumber = () => original() ?? props.number;
  const linkUrl = () => {
    const issue = original();
    return issue === null ? props.url : feedbackIssueUrl(issue);
  };
  const body = () => {
    const outcome = props.outcome;
    if (withdrawn()) return t("chat.feedbackWithdrawn.body");
    if (outcome?.kind === "known")
      return outcome.original === null
        ? t("chat.feedbackKnown.body")
        : t("chat.feedbackKnown.issueBody", { number: String(outcome.original) });
    if (outcome?.kind === "done")
      return outcome.version === null
        ? t("chat.feedbackDone.body")
        : t("chat.feedbackDone.versionBody", { version: outcome.version });
    return t("chat.feedbackSent.body");
  };
  const canChange = () => props.onFix !== undefined && (props.onWithdraw ?? props.onAskRemove) !== undefined;

  const fillComposer = (fill: () => void) => {
    fill();
    setStep("closed");
    setComposerFilled(true);
  };

  const chooseRemove = () => {
    setFailure(null);
    if (props.onWithdraw) setStep("confirming");
    else if (props.onAskRemove) fillComposer(props.onAskRemove);
  };

  const remove = async () => {
    const withdraw = props.onWithdraw;
    if (!withdraw || removing()) return;
    setRemoving(true);
    setFailure(null);
    try {
      const status = await withdraw();
      if (status === "withdrawn") {
        setRemoved(true);
        setStep("closed");
      } else setFailure(WITHDRAW_FAILURES[status]);
    } catch {
      setFailure("chat.feedbackSent.removeFailed");
    } finally {
      setRemoving(false);
    }
  };

  return (
    <UiBlockCard
      class="approval-card feedback-sent"
      status="pending"
      report
      icon={<MessageSquareText />}
      title={t(CARD_TITLE[state()])}
      subtitle={
        <Show when={props.title || !withdrawn()}>
          <span class="feedback-sent-title">{props.title}</span>{" "}
          <Show when={!withdrawn()}>
            <a
              class="feedback-sent-link"
              href={linkUrl()}
              target="_blank"
              rel="noreferrer"
              onClick={(event) => {
                if (!props.onOpenLink) return;
                event.preventDefault();
                props.onOpenLink(linkUrl());
              }}
              aria-label={t("chat.feedbackSent.openNamed", { number: String(linkNumber()) })}
            >
              #{linkNumber()}
              <ExternalLink aria-hidden="true" />
            </a>
          </Show>
        </Show>
      }
      actions={
        <Show when={!withdrawn() && canChange() && step() !== "confirming"}>
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={step() === "closed" ? "false" : "true"}
            aria-controls={step() === "closed" ? undefined : panelId}
            onClick={() => {
              setFailure(null);
              setComposerFilled(false);
              setStep(step() === "closed" ? "choosing" : "closed");
            }}
          >
            {step() === "closed" ? t("chat.feedbackSent.fixOrRemove") : t("common.cancel")}
          </Button>
        </Show>
      }
    >
      <p class="feedback-sent-outcome">{body()}</p>
      <Show when={composerFilled() && !withdrawn()}>
        <p class="feedback-sent-note" role="status">
          {t("chat.feedbackSent.composerFilled")}
        </p>
      </Show>
      <Show when={step() !== "closed" && !withdrawn()}>
        <div class="feedback-sent-panel ui-block-wide" id={panelId}>
          <Show
            when={step() === "confirming"}
            fallback={
              <>
                <Button
                  variant="ghost"
                  class="feedback-sent-choice"
                  onClick={() => {
                    props.onFix?.();
                    setStep("closed");
                  }}
                >
                  <Pencil aria-hidden="true" />
                  <span class="feedback-sent-choice-text">
                    <span class="feedback-sent-choice-title">{t("chat.feedbackSent.fixChoice")}</span>
                    <span class="feedback-sent-choice-hint">{t("chat.feedbackSent.fixChoiceHint")}</span>
                  </span>
                </Button>
                <Button variant="ghost" class="feedback-sent-choice" onClick={chooseRemove}>
                  <Trash2 aria-hidden="true" />
                  <span class="feedback-sent-choice-text">
                    <span class="feedback-sent-choice-title">{t("chat.feedbackSent.removeChoice")}</span>
                    <span class="feedback-sent-choice-hint">{t("chat.feedbackSent.removeChoiceHint")}</span>
                  </span>
                </Button>
              </>
            }
          >
            <div class="feedback-sent-confirm">
              <p>{t("chat.feedbackSent.removeConfirm")}</p>
              <Show when={failure()}>
                {(key) => (
                  <p class="feedback-sent-error" role="alert">
                    {t(key())}
                  </p>
                )}
              </Show>
              <UiBlockActions>
                <Button variant="ghost" size="sm" disabled={removing()} onClick={() => setStep("choosing")}>
                  {t("chat.feedbackSent.keep")}
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  loading={removing()}
                  loadingLabel={t("chat.feedbackSent.removing")}
                  onClick={() => void remove()}
                >
                  {t("chat.feedbackSent.remove")}
                </Button>
              </UiBlockActions>
            </div>
          </Show>
        </div>
      </Show>
    </UiBlockCard>
  );
}
