import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { notFound } from "@tanstack/solid-router";
import { createServerFn } from "@tanstack/solid-start";
import { type ChangelogPlatform, type ChangelogView, changelogSearch } from "./changelog";

function withoutReplacementPatterns(json: string): string {
  return json.replaceAll("$", "\\u0024");
}

interface ChangelogRequest {
  platform: ChangelogPlatform;
  month: string | null;
}

interface ChangelogLoaderData {
  viewJson: string;
}

const readChangelogView = createServerFn({ method: "GET" })
  .validator(
    (value: unknown): ChangelogRequest => ({
      platform: changelogSearch(value).platform ?? "desktop",
      month: isDynamicRecord(value) && isString(value.month) ? value.month : null,
    }),
  )
  .handler(async ({ data }) => {
    const { changelogView } = await import("./changelog-releases");
    const view = changelogView(data.platform, data.month);
    return view && withoutReplacementPatterns(JSON.stringify(view));
  });

export async function loadChangelogView(
  platform: ChangelogPlatform = "desktop",
  month: string | null = null,
): Promise<ChangelogLoaderData> {
  const viewJson = await readChangelogView({ data: { platform, month } });
  if (!viewJson) throw notFound();
  return { viewJson };
}

export function parseChangelogView({ viewJson }: ChangelogLoaderData): ChangelogView {
  return JSON.parse(viewJson);
}
