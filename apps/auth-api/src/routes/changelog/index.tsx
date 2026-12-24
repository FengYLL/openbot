import { createFileRoute } from "@tanstack/solid-router";
import { createMemo } from "solid-js";
import { ChangelogPage } from "../../components/changelog/ChangelogPage";
import { changelogHead, changelogSearch } from "../../lib/changelog";
import { loadChangelogView, parseChangelogView } from "../../lib/changelog-view";

export const Route = createFileRoute("/changelog/")({
  validateSearch: changelogSearch,
  loaderDeps: ({ search }) => ({ platform: search.platform }),
  loader: ({ deps }) => loadChangelogView(deps.platform),
  staleTime: Number.POSITIVE_INFINITY,
  head: ({ match }) => changelogHead(match.context.siteUrl, match.search.platform),
  component: ChangelogRoute,
});

function ChangelogRoute() {
  const data = Route.useLoaderData();
  const view = createMemo(() => parseChangelogView(data()));
  return <ChangelogPage view={view()} />;
}
