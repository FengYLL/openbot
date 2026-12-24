import { type ChannelSideThread, decodeChannelSideThreadList } from "@openbot/contracts/ipc";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";

export interface ChannelThreadPage {
  threads: ChannelSideThread[];
  next: string | null;
}

export function decodeChannelThreadPage(value: unknown): ChannelThreadPage {
  const next = isDynamicRecord(value) && isString(value.next) ? value.next : null;
  return { threads: decodeChannelSideThreadList(value), next };
}

export async function readChannelThreadPages(
  read: (input: { after: string } | Record<string, never>) => Promise<ChannelThreadPage>,
): Promise<ChannelSideThread[]> {
  const threads: ChannelSideThread[] = [];
  let after: string | null = null;
  do {
    const page: ChannelThreadPage = await read(after === null ? {} : { after });
    threads.push(...page.threads);
    after = page.next !== null && page.next !== after ? page.next : null;
  } while (after !== null);
  return threads;
}
