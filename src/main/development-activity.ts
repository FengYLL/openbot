import { writeFile } from "node:fs";

const SAMPLE_INTERVAL_MS = 60_000;

export interface DevelopmentActivityOptions {
  activityFile: string;
  inUse: (sampleSeconds: number) => boolean;
  onError: (message: string, error: unknown) => void;
}

export function markDevelopmentActivity({ activityFile, inUse, onError }: DevelopmentActivityOptions): () => void {
  const mark = () =>
    writeFile(activityFile, "", (error) => {
      if (error) onError("Could not mark the dev app as used.", error);
    });
  mark();
  const timer = setInterval(() => {
    if (inUse(SAMPLE_INTERVAL_MS / 1_000)) mark();
  }, SAMPLE_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
