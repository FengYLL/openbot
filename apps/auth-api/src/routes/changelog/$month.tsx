import { createFileRoute } from "@tanstack/solid-router";
import { createMemo } from "solid-js";
import { ChangelogPage } from "../../components/changelog/ChangelogPage";
import { changelogHead, changelogSearch } from "../../lib/changelog";
import { loadChangelogView, parseChangelogView } from "../../lib/changelog-view";

export const Route = createFileRoute("/changelog/$month")({
  validateSearch: changelogSearch,
  loaderDeps: ({ search }) => ({ platform: search.platform }),
  loader: ({ deps, params }) => loadChangelogView(deps.platform, params.month),
  staleTime: Number.POSITIVE_INFINITY,
  head: ({ loaderData, match, params }) =>
    loaderData ? changelogHead(match.context.siteUrl, match.search.platform, params.month) : {},
  component: ChangelogMonthRoute,
});

function ChangelogMonthRoute() {
  const data = Route.useLoaderData();
  const view = createMemo(() => parseChangelogView(data()));
  return <ChangelogPage view={view()} />;
}
