import { useEffect } from "react";
import { makeMutable, type SharedValue } from "react-native-reanimated";
import { useAppForeground } from "@/shared/lib/use-app-foreground";
import { useScreenFocusedWhile } from "@/shared/lib/use-screen-focused-while";

interface RestingClockOptions {
  steps: number;
  stepMs: number;
  restMs: number;
}

export interface RestingClock {
  progress: SharedValue<number>;
  run: () => () => void;
}

const atRest = makeMutable(0);

export function createRestingClock({ steps, stepMs, restMs }: RestingClockOptions): RestingClock {
  const progress = makeMutable(0);
  let users = 0;
  let step = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tick = () => {
    step = step === steps ? 1 : step + 1;
    progress.set(step / steps);
    timer = setTimeout(tick, step === steps ? restMs : stepMs);
  };
  const run = () => {
    users += 1;
    if (users === 1) timer = setTimeout(tick, stepMs);
    return () => {
      users -= 1;
      if (users > 0) return;
      clearTimeout(timer);
      step = 0;
      progress.set(0);
    };
  };
  return { progress, run };
}

export function useRestingClock(clock: RestingClock, enabled: boolean): SharedValue<number> {
  const focused = useScreenFocusedWhile(enabled);
  const foreground = useAppForeground();
  const running = enabled && focused && foreground;
  useEffect(() => (running ? clock.run() : undefined), [clock, running]);
  return running ? clock.progress : atRest;
}
