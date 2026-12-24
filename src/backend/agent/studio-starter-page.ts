import type { StudioStarter } from "@openbot/contracts/game-studio";
import { localeDirection, translateFor } from "@openbot/i18n";
import { starterWords } from "./studio-starter-words";

const PAGE_WORDS = '<script id="words" type="application/json">{}</script>';
const PAGE_ROOT = '<html lang="en">';

function replaceOnce(page: string, slot: string, value: string) {
  const [before, after, ...more] = page.split(slot);
  if (before === undefined || after === undefined || more.length) throw new Error("Invalid App Studio starter page.");
  return `${before}${value}${after}`;
}

export function studioStarterPage(template: string, { app, language }: StudioStarter) {
  const words = JSON.stringify(starterWords(app, translateFor(language)), null, 2).replaceAll("<", "\\u003c");
  const page = replaceOnce(
    template,
    PAGE_WORDS,
    PAGE_WORDS.replace("{}", () => words),
  );
  return replaceOnce(page, PAGE_ROOT, `<html lang="${language}" dir="${localeDirection(language)}">`);
}
