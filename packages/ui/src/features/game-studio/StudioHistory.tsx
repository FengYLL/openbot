import type { StudioHistoryInput, StudioHistoryResult, StudioVersion } from "@openbot/contracts/game-studio";
import { ArrowLeft, Button, IconButton, RotateCcw } from "@openbot/ui";
import { createEffect, createMemo, createSignal, For, onCleanup, onSettled, Show } from "solid-js";
import controller from "../../assets/game-studio/controller.webp";
import type { AgentMessage } from "../../data";
import { useText } from "../../text";
import { ChatVisual } from "../conversation/ChatVisual";

type HistoryPage = Extract<StudioHistoryResult, { kind: "versions" }>;
type Preview = Extract<StudioHistoryResult, { kind: "web" | "unavailable" | "empty" }> | { kind: "page"; src: string };

export function StudioHistory(props: {
  agentId: string;
  messages: readonly AgentMessage[];
  busy: boolean;
  restoring: boolean;
  onRead: (input: Exclude<StudioHistoryInput, { kind: "restore" }>) => Promise<StudioHistoryResult>;
  preparePreview?: ((html: string) => Promise<{ src: string; release: () => void } | null>) | undefined;
  onRestore: (selected: StudioVersion, current: StudioVersion) => Promise<StudioHistoryResult>;
  onClose: () => void;
  isAppShortcut: (event: KeyboardEvent) => boolean;
}) {
  const { t, format } = useText();
  const [page, setPage] = createSignal<HistoryPage>();
  const [loading, setLoading] = createSignal(true);
  const [failed, setFailed] = createSignal(false);
  const [selection, setSelection] = createSignal<StudioVersion>();
  const [preview, setPreview] = createSignal<Preview>();
  const [notice, setNotice] = createSignal("");
  const current = () => page()?.items[0];
  const earlier = () => (selection()?.id === current()?.id ? undefined : selection());
  const busy = () => props.busy || page()?.busy === true;
  const canRestore = () => page()?.canRestore && !!earlier() && preview()?.kind !== "empty";
  const footerOpen = () => !!notice() || failed() || canRestore() || (page()?.canRestore && busy());
  const previewNotice = (kind: "empty" | "unavailable") =>
    t(kind === "empty" ? "app.gameStudio.emptyVersion" : "app.gameStudio.webFailed");
  const requests = createMemo(
    () => new Map(props.messages.filter((item) => item.author === "you").map((item) => [item.id, item.body])),
  );
  const label = (entry: StudioVersion) => t("app.gameStudio.version", { number: entry.number });
  function description(entry: StudioVersion) {
    if (entry.restoredFrom) return t("app.gameStudio.restored", { number: entry.restoredFrom });
    const request = entry.messageId ? requests().get(entry.messageId)?.trim() : undefined;
    if (request === t("app.gameStudio.issuePrompt")) return t("app.gameStudio.issue");
    return request;
  }
  const savedAt = (entry: StudioVersion) => {
    const today = new Date(entry.savedAt).toDateString() === new Date().toDateString();
    return format.date(entry.savedAt, {
      ...(today ? {} : { month: "short", day: "numeric" }),
      hour: "numeric",
      minute: "2-digit",
    });
  };
  let readId = 0;
  let previewId = 0;
  let disposed = false;
  let release: (() => void) | undefined;
  onCleanup(() => {
    disposed = true;
    release?.();
  });

  async function select(entry: StudioVersion, latestId = current()?.id) {
    const ticket = ++previewId;
    release?.();
    release = undefined;
    setSelection(entry);
    setPreview(undefined);
    if (entry.id === latestId) return;
    const value = await props
      .onRead({ kind: "preview", agentId: props.agentId, version: entry.id })
      .catch(() => undefined);
    if (disposed || ticket !== previewId) return;
    if (value?.kind === "web" && props.preparePreview) {
      const page = await props.preparePreview(value.html).catch(() => undefined);
      if (disposed || ticket !== previewId) {
        page?.release();
        return;
      }
      if (page === undefined) {
        setPreview({ kind: "unavailable" });
        return;
      }
      if (page) {
        release = page.release;
        setPreview({ kind: "page", src: page.src });
        return;
      }
    }
    setPreview(value?.kind === "web" || value?.kind === "empty" ? value : { kind: "unavailable" });
  }

  async function load(before?: string) {
    const ticket = ++readId;
    setLoading(true);
    setFailed(false);
    const value = await props
      .onRead({ kind: "list", agentId: props.agentId, ...(before ? { before } : {}) })
      .catch(() => undefined);
    if (disposed || ticket !== readId) return;
    setLoading(false);
    if (value?.kind !== "versions") {
      setFailed(true);
      return;
    }
    const items = before ? [...(page()?.items ?? []), ...value.items] : value.items;
    setPage({ ...value, items });
    if (!before && items[0]) void select(items[0], items[0].id);
  }

  createEffect(
    () => props.busy,
    (working, previous) => {
      if (readId === 0 || (previous === true && !working)) void load();
    },
  );

  async function restore() {
    const target = selection();
    const latest = current();
    if (!target || !latest || !canRestore() || busy() || props.restoring || loading() || !preview()) return;
    setNotice("");
    const result = await props.onRestore(target, latest);
    if (disposed || result.kind === "restored") return;
    if (result.kind === "changed") {
      setNotice(t("app.gameStudio.changedVersion"));
      await load();
    } else if (result.kind === "busy") {
      await load();
    } else setNotice(t("app.gameStudio.restoreFailed"));
  }

  const close = () => {
    if (!props.restoring) props.onClose();
  };
  const closeOnEscape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    close();
  };
  let panel: HTMLElement | undefined;
  onSettled(() => panel?.focus({ preventScroll: true }));
  return (
    <>
      <section
        ref={panel}
        class="studio-versions"
        tabindex={-1}
        aria-label={t("app.gameStudio.history")}
        onKeyDown={closeOnEscape}
      >
        <header class="studio-versions-header">
          <IconButton
            label={t("common.back")}
            variant="ghost"
            size="icon-sm"
            disabled={props.restoring}
            onClick={close}
          >
            <ArrowLeft aria-hidden="true" />
          </IconButton>
          <h2 class="studio-versions-title">{t("app.gameStudio.history")}</h2>
        </header>
        <Show
          when={current()}
          fallback={
            <div class="studio-versions-empty" role="status">
              <span>
                {loading()
                  ? t("common.loading")
                  : failed()
                    ? t("app.gameStudio.historyFailed")
                    : t("app.gameStudio.noVersions")}
              </span>
              <Show when={failed()}>
                <Button variant="outline" size="sm" onClick={() => void load()}>
                  {t("common.retry")}
                </Button>
              </Show>
            </div>
          }
        >
          <div class="studio-version-list">
            <Show when={(page()?.items.length ?? 0) > 1}>
              <p class="studio-versions-hint">{t("app.gameStudio.historyHint")}</p>
            </Show>
            <For each={page()?.items} keyed={(item) => item.id}>
              {(item) => (
                <Button
                  type="button"
                  class="studio-version"
                  variant="ghost"
                  aria-pressed={selection()?.id === item().id ? "true" : "false"}
                  disabled={props.restoring}
                  onClick={() => {
                    if (item().id === selection()?.id) return;
                    setNotice("");
                    void select(item());
                  }}
                >
                  <strong class="studio-version-title" title={description(item())}>
                    <bdi>{description(item()) || label(item())}</bdi>
                  </strong>
                  <span class="studio-version-meta">
                    <Show when={item().id === current()?.id}>
                      <span class="studio-version-current">{t("app.gameStudio.current")}</span>
                    </Show>
                    <Show when={description(item())}>
                      <span>{label(item())}</span>
                    </Show>
                    <time datetime={new Date(item().savedAt).toISOString()}>{savedAt(item())}</time>
                  </span>
                </Button>
              )}
            </For>
            <Show when={page()?.older}>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={loading() || props.restoring}
                onClick={() => void load(page()?.items.at(-1)?.id)}
              >
                {loading() ? t("common.loading") : t("app.gameStudio.olderVersions")}
              </Button>
            </Show>
          </div>
          <Show when={footerOpen()}>
            <footer class="studio-versions-actions">
              <Show
                when={failed() || (busy() && !props.busy)}
                fallback={
                  <Show when={canRestore()}>
                    <Button
                      type="button"
                      size="lg"
                      disabled={loading() || props.restoring || busy() || !preview()}
                      onClick={() => void restore()}
                    >
                      <RotateCcw aria-hidden="true" />
                      {props.restoring
                        ? t("app.gameStudio.restoring")
                        : t("app.gameStudio.restore", { number: selection()?.number ?? 0 })}
                    </Button>
                  </Show>
                }
              >
                <Button variant="outline" size="lg" disabled={loading()} onClick={() => void load()}>
                  {t("common.retry")}
                </Button>
              </Show>
              <span class="studio-versions-notice" role="status">
                {failed()
                  ? t("app.gameStudio.historyFailed")
                  : notice() || (busy() ? t("app.gameStudio.busyVersion") : t("app.gameStudio.keepVersion"))}
              </span>
            </footer>
          </Show>
        </Show>
      </section>
      <Show when={earlier()}>
        {(entry) => (
          <div class="studio-version-stage">
            <Show
              when={preview()}
              keyed
              fallback={
                <div class="studio-cover">
                  <div class="studio-cover-status" role="status">
                    <p>{t("common.loading")}</p>
                  </div>
                </div>
              }
            >
              {(value) =>
                value.kind === "web" || value.kind === "page" ? (
                  <div class="game-player-stage">
                    <ChatVisual
                      title={label(entry())}
                      html={value.kind === "web" ? value.html : undefined}
                      src={value.kind === "page" ? value.src : undefined}
                      fill
                      standalone
                      remoteContent
                      isAppShortcut={props.isAppShortcut}
                      onOpenLink={() => {}}
                    />
                  </div>
                ) : (
                  <div class="studio-cover">
                    <img src={controller} alt="" draggable={false} />
                    <div class="studio-cover-status" role="status">
                      <p>{previewNotice(value.kind)}</p>
                      <Show when={value.kind === "unavailable"}>
                        <Button type="button" variant="secondary" onClick={() => void select(entry())}>
                          {t("common.retry")}
                        </Button>
                      </Show>
                    </div>
                  </div>
                )
              }
            </Show>
          </div>
        )}
      </Show>
    </>
  );
}
