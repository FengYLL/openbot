import { createSignal, flush } from "solid-js";
import { type SweepPhase, sweepTheme } from "../../theme-sweep";

const SERVER_SWEEP_TYPE = "server-sweep";
const SERVER_SWEEP_MS = 900;
const SERVER_READY_LIMIT_MS = 700;

const [phase, setPhase] = createSignal<SweepPhase | null>(null);

export function serverWaveRunning(): boolean {
  return phase() === "wave";
}

export function serverSweepShown(): boolean {
  return phase() !== null;
}

export function sweepToServer<Result>(
  open: () => Promise<Result>,
  opened: (result: Result) => boolean,
  ready: () => boolean,
): Promise<Result> {
  return new Promise((resolve, reject) => {
    const stop = sweepTheme(
      () => {
        open().then(
          (result) => {
            if (!opened(result)) stop();
            resolve(result);
          },
          (error: unknown) => {
            stop();
            reject(error);
          },
        );
        flush();
      },
      SERVER_SWEEP_MS,
      { type: SERVER_SWEEP_TYPE, ready, limitMs: SERVER_READY_LIMIT_MS, onPhase: setPhase },
    );
  });
}
