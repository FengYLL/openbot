import changelogSource from "../../../../CHANGELOG.md?raw";
import {
  CHANGELOG_PLATFORMS,
  type ChangelogPlatform,
  type ChangelogRelease,
  type ChangelogView,
  parseChangelog,
  releaseMonth,
} from "./changelog";
import { MOBILE_CHANGELOG_RELEASES } from "./mobile-changelog-releases";

const NEWEST_RELEASES = 20;

const CHANGELOG_RELEASES: Readonly<Record<ChangelogPlatform, readonly ChangelogRelease[]>> = {
  desktop: parseChangelog(changelogSource),
  mobile: MOBILE_CHANGELOG_RELEASES,
};

export const CHANGELOG_UPDATED_AT = CHANGELOG_RELEASES.desktop.find((release) => release.date)?.date ?? "";

function releasesOfMonth(platform: ChangelogPlatform, month: string): ChangelogRelease[] {
  return CHANGELOG_RELEASES[platform].filter((release) => release.date !== "" && releaseMonth(release) === month);
}

export function changelogMonthUpdates(platform: ChangelogPlatform): { month: string; updatedAt: string }[] {
  const updates = new Map<string, string>();
  for (const release of CHANGELOG_RELEASES[platform]) {
    const month = releaseMonth(release);
    if (month && release.date > (updates.get(month) ?? "")) updates.set(month, release.date);
  }
  return [...updates].map(([month, updatedAt]) => ({ month, updatedAt }));
}

export function changelogView(platform: ChangelogPlatform, month: string | null): ChangelogView | null {
  const all = CHANGELOG_RELEASES[platform];
  const releases = month === null ? all.slice(0, NEWEST_RELEASES) : releasesOfMonth(platform, month);
  if (releases.length === 0) return null;
  return {
    platform,
    month,
    monthPlatforms:
      month === null ? [] : CHANGELOG_PLATFORMS.filter((candidate) => releasesOfMonth(candidate, month).length > 0),
    index: all.map(({ version, date, stores, anchor }) => ({ version, date, stores, anchor })),
    releases,
  };
}
