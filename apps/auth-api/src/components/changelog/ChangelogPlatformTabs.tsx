import { Link } from "@tanstack/solid-router";
import { createEffect, For, onSettled } from "solid-js";
import {
  CHANGELOG_PLATFORMS,
  type ChangelogPlatform,
  type ChangelogSearch,
  type ChangelogView,
} from "../../lib/changelog";

export const PLATFORM_LABELS: Record<ChangelogPlatform, string> = {
  desktop: "Desktop & web",
  mobile: "Mobile",
};

const platformSearch = (platform: ChangelogPlatform): ChangelogSearch => (platform === "mobile" ? { platform } : {});

function tabPage(view: ChangelogView, platform: ChangelogPlatform) {
  return view.month && view.monthPlatforms.includes(platform)
    ? ({ to: "/changelog/$month", params: { month: view.month } } as const)
    : ({ to: "/changelog" } as const);
}

export interface ChangelogPlatformTabsProps {
  view: ChangelogView;
  onSelect: () => void;
}

export function ChangelogPlatformTabs(props: ChangelogPlatformTabsProps) {
  let track: HTMLDivElement | undefined;
  const links = new Map<ChangelogPlatform, HTMLAnchorElement>();

  const place = (platform: ChangelogPlatform) => {
    const link = links.get(platform);
    if (!track || !link) return;
    track.style.setProperty("--changelog-pill-x", `${link.offsetLeft}px`);
    track.style.setProperty("--changelog-pill-width", `${link.offsetWidth}px`);
  };

  createEffect(() => props.view.platform, place);

  onSettled(() => {
    if (!track) return;
    const element = track;
    const observer = new ResizeObserver(() => place(props.view.platform));
    observer.observe(element);
    place(props.view.platform);
    element.dataset.ready = "";
    return () => observer.disconnect();
  });

  return (
    <nav class="changelog-platforms" aria-label="Apps">
      <div ref={track} class="changelog-platforms-track">
        <For each={CHANGELOG_PLATFORMS}>
          {(platform) => (
            <Link
              ref={(element: HTMLAnchorElement) => links.set(platform, element)}
              class="changelog-platform"
              {...tabPage(props.view, platform)}
              search={platformSearch(platform)}
              activeOptions={{ exact: true }}
              replace
              resetScroll={false}
              onClick={(event: MouseEvent) => {
                const plain =
                  event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
                if (plain && platform !== props.view.platform) props.onSelect();
              }}
            >
              {PLATFORM_LABELS[platform]}
            </Link>
          )}
        </For>
      </div>
    </nav>
  );
}
