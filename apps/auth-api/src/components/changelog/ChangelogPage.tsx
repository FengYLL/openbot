import { ANDROID_PLAY_STORE_URL } from "@openbot/ui/features/mobile-app/android-play-store";
import { IOS_APP_STORE_URL } from "@openbot/ui/features/mobile-app/ios-app-store";
import { prefersReducedMotion } from "@openbot/ui/utils";
import { createEffect, createSignal, For, onSettled, Show, untrack } from "solid-js";
import { landingAnalytics } from "../../lib/analytics";
import {
  CHANGELOG_ROUTE,
  type ChangelogPlatform,
  type ChangelogReleaseSummary,
  type ChangelogView,
  changelogMonthLabel,
  changelogPath,
  releaseMonth,
} from "../../lib/changelog";
import { formatArticleDate } from "../../lib/content-collection";
import { EXTERNAL_LINK_REL } from "../../lib/landing-links";
import { ArticleGradient } from "../content/ArticleGradient";
import { ContentCallToAction } from "../content/ContentCallToAction";
import { LandingFooter } from "../landing/LandingFooter";
import { SiteHeader } from "../landing/SiteHeader";
import { Button, ButtonLink } from "../ui/button";
import { ChangelogPlatformTabs, PLATFORM_LABELS } from "./ChangelogPlatformTabs";
import { ChangelogRelease } from "./ChangelogRelease";
import { ChangelogStores } from "./ChangelogStores";
import { ChangelogSwap, createPlatformSwap } from "./ChangelogSwap";

const HERO_GRADIENT_SEED = "OpenBot releases";

const ACTIVE_LINE = 0.3;

const DAY_FORMAT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

const utcDate = (date: string) => new Date(`${date}T00:00:00Z`);

interface ReleaseMonth {
  month: string;
  releases: ChangelogReleaseSummary[];
}

const PRODUCT_NAMES: Record<ChangelogPlatform, string> = {
  desktop: "OpenBot",
  mobile: "OpenBot Mobile",
};

function releaseMonths(releases: readonly ChangelogReleaseSummary[]): ReleaseMonth[] {
  const months: ReleaseMonth[] = [];
  for (const release of releases) {
    const month = releaseMonth(release);
    const last = months.at(-1);
    if (last?.month === month) last.releases.push(release);
    else months.push({ month, releases: [release] });
  }
  return months;
}

function isOnPage(view: ChangelogView, anchor: string): boolean {
  return view.releases.some((release) => release.anchor === anchor);
}

function releaseHref(view: ChangelogView, release: ChangelogReleaseSummary): string {
  const page = isOnPage(view, release.anchor) ? "" : changelogPath(view.platform, releaseMonth(release));
  return `${page}#${release.anchor}`;
}

function otherMonths(view: ChangelogView): string[] {
  const months = view.index
    .filter((release) => !isOnPage(view, release.anchor))
    .map(releaseMonth)
    .filter((month) => month !== "" && month !== view.month);
  return [...new Set(months)];
}

function openReleaseFromHash(view: ChangelogView): void {
  const anchor = window.location.hash.slice(1);
  const release = view.index.find((candidate) => candidate.anchor === anchor);
  if (release && releaseMonth(release) && !isOnPage(view, anchor)) window.location.replace(releaseHref(view, release));
}

function keepInView(container: HTMLElement, link: HTMLElement): void {
  const box = container.getBoundingClientRect();
  const row = link.getBoundingClientRect();
  const behavior = prefersReducedMotion() ? "instant" : "smooth";
  if (container.scrollWidth > container.clientWidth) {
    if (row.left < box.left || row.right > box.right)
      container.scrollTo({ left: container.scrollLeft + row.left - box.left - (box.width - row.width) / 2, behavior });
    return;
  }
  if (row.top < box.top || row.bottom > box.bottom)
    container.scrollTo({ top: container.scrollTop + row.top - box.top - (box.height - row.height) / 2, behavior });
}

export interface ChangelogPageProps {
  view: ChangelogView;
}

export function ChangelogPage(props: ChangelogPageProps) {
  const firstView = untrack(() => props.view);
  const [active, setActive] = createSignal(firstView.releases[0]?.anchor ?? "");
  const views = new Map([[firstView.platform, firstView]]);
  createEffect(
    () => props.view,
    (view) => {
      views.set(view.platform, view);
    },
  );
  const viewOf = (platform: ChangelogPlatform) => views.get(platform) ?? firstView;
  const swap = createPlatformSwap(() => props.view.platform);
  const indexes = new Map<ChangelogPlatform, HTMLDivElement>();
  let layout: HTMLDivElement | undefined;
  let track = () => {};

  onSettled(() => landingAnalytics.start(document, window.location.hostname, CHANGELOG_ROUTE));

  onSettled(() => {
    const openRelease = () => openReleaseFromHash(untrack(() => props.view));
    openRelease();
    window.addEventListener("hashchange", openRelease);
    return () => window.removeEventListener("hashchange", openRelease);
  });

  onSettled(() => {
    let frame = 0;
    let shown = "";

    const update = () => {
      frame = 0;
      const line = window.innerHeight * ACTIVE_LINE;
      const list = viewOf(swap.platform()).releases;
      let current = list[0]?.anchor ?? "";
      for (const { anchor } of list) {
        const element = document.getElementById(anchor);
        if (!element) continue;
        if (element.getBoundingClientRect().top > line) break;
        current = anchor;
      }
      if (current === shown) return;
      shown = current;
      setActive(current);
      const index = indexes.get(swap.platform());
      const link = index?.querySelector<HTMLElement>(`a[href="#${current}"]`);
      if (index && link) keepInView(index, link);
    };
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(update);
    };
    track = schedule;

    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      track = () => {};
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  });

  createEffect(
    () => props.view,
    (view) => {
      setActive(view.releases[0]?.anchor ?? "");
      track();
    },
  );

  const showListStart = () => {
    const pinnedHeaderHeight = Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
    if (layout && layout.getBoundingClientRect().top < pinnedHeaderHeight)
      layout.scrollIntoView({ block: "start", behavior: "instant" });
  };

  return (
    <div class="landing-page changelog-page">
      <SiteHeader page="content" />

      <main class="post-main">
        <div class="post-container">
          <section class="changelog-hero" aria-labelledby="changelog-title">
            <div class="changelog-hero-art" data-enter="post-art" aria-hidden="true">
              <ArticleGradient title={HERO_GRADIENT_SEED} mode="live" />
            </div>
            <div class="changelog-hero-copy" data-enter="post-copy">
              <p class="changelog-eyebrow">
                <Show when={props.view.month} fallback="Changelog">
                  <a class="changelog-eyebrow-link" href={changelogPath(props.view.platform, null)}>
                    Changelog
                  </a>
                </Show>
              </p>
              <h1 class="changelog-title" id="changelog-title">
                <Show when={props.view.month} fallback="What's new in OpenBot">
                  {(month) => <>{changelogMonthLabel(month())}</>}
                </Show>
              </h1>
              <Show when={!props.view.month}>
                <p class="changelog-lede">
                  New providers, new ways to work as a team, and the fixes that make each release steadier. Every
                  release is here, newest first, with what to do after you upgrade.
                </p>
              </Show>
            </div>
          </section>

          <div class="changelog-latest" data-enter="post-prose">
            <ChangelogSwap swap={swap} panelClass="changelog-latest-row">
              {(platform) => <LatestRelease view={viewOf(platform)} />}
            </ChangelogSwap>
          </div>

          <div ref={layout} class="changelog-layout">
            <div class="changelog-index">
              <ChangelogPlatformTabs view={props.view} onSelect={showListStart} />
              <ChangelogSwap swap={swap}>
                {(platform) => (
                  <nav class="changelog-index-nav" aria-label={`${PLATFORM_LABELS[platform]} releases`}>
                    <p class="changelog-index-title">
                      Releases <span class="changelog-index-count">{viewOf(platform).index.length}</span>
                    </p>
                    <div ref={(element) => indexes.set(platform, element)} class="changelog-index-scroll">
                      <For each={releaseMonths(viewOf(platform).index)}>
                        {(month) => (
                          <div class="changelog-index-month">
                            <Show when={month.month}>
                              <p class="changelog-index-month-label">{changelogMonthLabel(month.month)}</p>
                            </Show>
                            <ul class="changelog-index-list">
                              <For each={month.releases}>
                                {(release) => (
                                  <li class="changelog-index-item">
                                    <a
                                      id={isOnPage(viewOf(platform), release.anchor) ? undefined : release.anchor}
                                      class="changelog-index-link"
                                      href={releaseHref(viewOf(platform), release)}
                                      aria-current={active() === release.anchor ? "true" : undefined}
                                      onClick={() => setActive(release.anchor)}
                                    >
                                      <span class="changelog-index-version">{release.version}</span>
                                      <Show when={release.date}>
                                        <time class="changelog-index-date" datetime={release.date}>
                                          {DAY_FORMAT.format(utcDate(release.date))}
                                        </time>
                                      </Show>
                                    </a>
                                  </li>
                                )}
                              </For>
                            </ul>
                          </div>
                        )}
                      </For>
                    </div>
                  </nav>
                )}
              </ChangelogSwap>
            </div>

            <ChangelogSwap swap={swap} class="changelog-releases">
              {(platform) => (
                <>
                  <For each={viewOf(platform).releases}>
                    {(release) => (
                      <ChangelogRelease
                        release={release}
                        product={PRODUCT_NAMES[platform]}
                        latest={release.anchor === viewOf(platform).index[0]?.anchor}
                      />
                    )}
                  </For>
                  <nav class="changelog-months" aria-label={`${PLATFORM_LABELS[platform]} releases`}>
                    <For each={otherMonths(viewOf(platform))}>
                      {(month) => (
                        <Button href={changelogPath(platform, month)} variant="secondary" size="sm" icon="arrow-right">
                          {changelogMonthLabel(month)}
                        </Button>
                      )}
                    </For>
                  </nav>
                </>
              )}
            </ChangelogSwap>
          </div>
        </div>

        <ContentCallToAction />
      </main>

      <LandingFooter />
    </div>
  );
}

function LatestRelease(props: { view: ChangelogView }) {
  return (
    <Show when={props.view.index[0]}>
      {(release) => (
        <>
          <p class="changelog-latest-text">
            <span class="changelog-latest-dot" aria-hidden="true" />
            Latest release
            <a class="changelog-latest-version" href={releaseHref(props.view, release())}>
              {release().version}
            </a>
            <Show when={release().date}>
              {(date) => <span class="changelog-latest-date">· {formatArticleDate(date())}</span>}
            </Show>
            <ChangelogStores stores={release().stores} />
          </p>
          <Show
            when={props.view.platform === "mobile"}
            fallback={
              <ButtonLink to="/download" variant="secondary" size="sm" icon="download">
                Download
              </ButtonLink>
            }
          >
            <div class="changelog-latest-actions">
              <Button
                href={IOS_APP_STORE_URL}
                target="_blank"
                rel={EXTERNAL_LINK_REL}
                variant="secondary"
                size="sm"
                icon="download"
              >
                Download for iPhone
              </Button>
              <Button
                href={ANDROID_PLAY_STORE_URL}
                target="_blank"
                rel={EXTERNAL_LINK_REL}
                variant="secondary"
                size="sm"
                icon="download"
              >
                Download for Android
              </Button>
            </div>
          </Show>
        </>
      )}
    </Show>
  );
}
