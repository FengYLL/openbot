import {
  CHAT_VISUAL_FRAME_SANDBOX,
  CHAT_VISUAL_STATIC_SANDBOX,
  chatVisualAppTheme,
  chatVisualDocument,
  chatVisualFrameUrl,
  chatVisualStaticDocument,
  chatVisualStaticFrameUrl,
} from "@openbot/contracts/chat-visual";
import { createEffect, createMemo, Match, onSettled, Show, Switch } from "solid-js";
import { useAmbientMotion } from "../../ambient-motion";
import { documentColorScheme } from "../../document-color-scheme";
import { REDUCED_MOTION_QUERY } from "../../utils";

export type CustomBackdropSource =
  | { kind: "image"; url: string }
  | { kind: "video"; url: string }
  | { kind: "page"; src: string }
  | { kind: "page"; html: string };

function BackdropVideo(props: { url: string }) {
  let video: HTMLVideoElement | undefined;
  const reducedMotion = window.matchMedia(REDUCED_MOTION_QUERY);
  const ambient = useAmbientMotion();
  let moving = true;
  const sync = () => {
    if (!video) return;
    if (reducedMotion.matches || document.hidden || !moving) video.pause();
    else void video.play().catch(() => undefined);
  };
  createEffect(ambient, (on) => {
    moving = on;
    sync();
  });
  onSettled(() => {
    reducedMotion.addEventListener("change", sync);
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => {
      reducedMotion.removeEventListener("change", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  });
  return (
    <video
      ref={(element) => {
        video = element;
      }}
      class="chat-backdrop-media"
      src={props.url}
      muted
      loop
      playsinline
      preload="auto"
      disablepictureinpicture
      disableremoteplayback
      tabindex={-1}
      onLoadedData={sync}
    />
  );
}

export function CustomBackdrop(props: {
  source: CustomBackdropSource;
  title: string;
  remoteContent?: boolean | undefined;
}) {
  const theme = () => chatVisualAppTheme(documentColorScheme());
  const staticPage = createMemo(() => props.remoteContent !== true);
  const pageUrl = (isStatic: boolean) => {
    if (!("src" in props.source)) return undefined;
    return isStatic
      ? chatVisualStaticFrameUrl(props.source.src, documentColorScheme())
      : chatVisualFrameUrl(props.source.src, theme());
  };
  const pageDocument = (isStatic: boolean) => {
    if (!("html" in props.source)) return undefined;
    return (isStatic ? chatVisualStaticDocument : chatVisualDocument)(props.source.html, {
      theme: theme(),
      appearance: documentColorScheme(),
    });
  };
  const pageFrame = (isStatic: boolean) => (
    <iframe
      class="chat-backdrop-media"
      title={props.title}
      sandbox={isStatic ? CHAT_VISUAL_STATIC_SANDBOX : CHAT_VISUAL_FRAME_SANDBOX}
      referrerpolicy="no-referrer"
      tabindex={-1}
      src={pageUrl(isStatic)}
      srcdoc={pageDocument(isStatic)}
    />
  );
  return (
    <div
      class={["chat-backdrop chat-backdrop-custom", { "chat-backdrop-page": props.source.kind === "page" }]}
      aria-hidden="true"
    >
      <Switch>
        <Match when={props.source.kind === "image" ? props.source.url : undefined}>
          {(url) => <img class="chat-backdrop-media" src={url()} alt="" draggable={false} />}
        </Match>
        <Match when={props.source.kind === "video" ? props.source.url : undefined}>
          {(url) => <BackdropVideo url={url()} />}
        </Match>
        <Match when={props.source.kind === "page"}>
          <Show when={staticPage()} fallback={pageFrame(false)}>
            {pageFrame(true)}
          </Show>
        </Match>
      </Switch>
    </div>
  );
}
