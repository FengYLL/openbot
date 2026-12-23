import type { AppFormat, MobileTranslate } from "@openbot/i18n/mobile";
import { messageDay, messageTime, startOfDay } from "./message-time";

const DAY_MS = 86_400_000;
const TIME_GAP_MS = 15 * 60_000;
const TIME = { hour: "numeric", minute: "2-digit" } as const;
const DATE = { weekday: "short", month: "short", day: "numeric" } as const;
const OTHER_YEAR_DATE = { month: "short", day: "numeric", year: "numeric" } as const;

export function chatDayLabels(
  rows: readonly { id: string; createdAt?: string; call?: { lastMessageAt?: string | undefined } }[],
  text: { t: MobileTranslate; format: AppFormat },
  { hasOlder = false, now = new Date() }: { hasOlder?: boolean; now?: Date } = {},
): ReadonlyMap<string, string> {
  const labels = new Map<string, string>();
  const today = startOfDay(now);
  const timeZoneOffset = now.getTimezoneOffset();
  let previousDay: number | undefined;
  let previousAt = Number.NaN;
  let previousEndedAt = Number.NaN;
  let skipFirst = hasOlder;
  for (const row of rows) {
    if (!row.createdAt) continue;
    const day = messageDay(row.createdAt, timeZoneOffset);
    if (Number.isNaN(day)) continue;
    const at = messageTime(row.createdAt);
    const pause = Number.isNaN(previousEndedAt) ? Math.abs(at - previousAt) : at - previousEndedAt;
    const continues = day === previousDay && pause < TIME_GAP_MS;
    previousDay = day;
    previousAt = at;
    previousEndedAt = row.call?.lastMessageAt ? messageTime(row.call.lastMessageAt) : Number.NaN;
    if (continues) continue;
    if (skipFirst) {
      skipFirst = false;
      continue;
    }
    const created = new Date(row.createdAt);
    const time = text.format.date(created, TIME);
    const age = Math.round((today - day) / DAY_MS);
    const dateFormat = created.getFullYear() === now.getFullYear() ? DATE : OTHER_YEAR_DATE;
    labels.set(
      row.id,
      age === 0
        ? text.t("mobile.chat.day.today", { time })
        : age === 1
          ? text.t("mobile.chat.day.yesterday", { time })
          : text.t("mobile.chat.day.date", { date: text.format.date(created, dateFormat), time }),
    );
  }
  return labels;
}
