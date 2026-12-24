import type { StudioShareInput, StudioShareProblem, StudioShareResult } from "@openbot/contracts/game-studio";
import { ConfirmDialog, CopyButton, Input, Share2, toast } from "@openbot/ui";
import { createSignal, onCleanup, Show, untrack } from "solid-js";
import { useText } from "../../text";

export type ShareGame = (kind: StudioShareInput["kind"], id: string) => Promise<StudioShareResult>;

const RENEW_BEFORE = 10 * 24 * 60 * 60 * 1000;
const PROBLEM_TEXT = {
  empty: "app.gameStudio.shareEmpty",
  busy: "app.gameStudio.busyVersion",
  large: "app.gameStudio.shareLarge",
  secret: "app.gameStudio.shareSecret",
  limit: "app.gameStudio.shareLimit",
  signIn: "app.gameStudio.shareSignIn",
  failed: "app.gameStudio.shareFailed",
} as const satisfies Record<StudioShareProblem, string>;

type SharedLink = Extract<StudioShareResult, { kind: "shared" }>;

export function ShareGameDialog(props: {
  project: { id: string; name: string };
  onShare: ShareGame;
  onClose: () => void;
}) {
  const { t, format } = useText();
  const [link, setLink] = createSignal<SharedLink>();
  const [problem, setProblem] = createSignal<StudioShareProblem>();
  const [work, setWork] = createSignal<StudioShareInput["kind"] | null>("status");
  let closed = false;
  onCleanup(() => {
    closed = true;
  });

  async function request(kind: StudioShareInput["kind"]) {
    const result = await props
      .onShare(kind, props.project.id)
      .catch((): StudioShareResult => ({ kind: "refused", problem: "failed" }));
    if (closed) return;
    setWork(null);
    if (result.kind === "shared") setLink(result);
    else if (result.kind === "private") setLink(undefined);
    else setProblem(result.kind === "refused" ? result.problem : "failed");
  }
  function run(kind: StudioShareInput["kind"]) {
    setWork(kind);
    setProblem(undefined);
    return request(kind);
  }
  untrack(() => void request("status"));

  const ending = () => (link()?.expiresAt ?? 0) - Date.now() < RENEW_BEFORE;
  const outdated = () => !!link() && (!link()?.current || ending());
  const error = () => {
    const current = problem();
    return current ? t(PROBLEM_TEXT[current]) : undefined;
  };
  const note = (shared: SharedLink) => {
    if (!shared.current) return t("app.gameStudio.shareOld");
    const date = format.date(shared.expiresAt, { dateStyle: "long" });
    return t(ending() ? "app.gameStudio.shareEnding" : "app.gameStudio.shareUntil", { date });
  };
  const confirmLabel = () => {
    if (!link()) return t("app.gameStudio.shareMake");
    return t(outdated() ? "app.gameStudio.shareUpdate" : "common.done");
  };
  const stop = () => (link() ? () => void run("stop") : undefined);
  return (
    <ConfirmDialog
      open
      tone="default"
      icon={<Share2 />}
      dismissWhilePending
      hideCancel={!!link() && !outdated()}
      cancelLabel={t(link() ? "common.close" : "common.cancel")}
      pending={work() !== null}
      pendingLabel={work() === "share" ? t("app.gameStudio.shareMaking") : undefined}
      title={t("app.gameStudio.shareTitle", { name: props.project.name })}
      description={link() ? undefined : t("app.gameStudio.shareIntro")}
      error={error()}
      secondaryLabel={t("app.gameStudio.shareStop")}
      onSecondary={stop()}
      confirmLabel={confirmLabel()}
      onCancel={props.onClose}
      onConfirm={() => (link() && !outdated() ? props.onClose() : run("share"))}
    >
      <Show when={link()}>
        {(shared) => (
          <div class="studio-share">
            <div class="studio-share-link">
              <Input
                readonly
                value={shared().url}
                aria-label={t("app.gameStudio.shareLink")}
                onFocus={(event) => event.currentTarget.select()}
              />
              <CopyButton
                variant="outline"
                size="default"
                value={shared().url}
                label={t("billing.referral.link.copy")}
                onCopyError={() => toast.error(t("billing.referral.link.copyFailed"))}
              />
            </div>
            <p>{note(shared())}</p>
          </div>
        )}
      </Show>
    </ConfirmDialog>
  );
}
