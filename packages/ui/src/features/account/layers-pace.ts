const EVERY_FRAME = 0;
const SIXTY_FPS_MS = 1000 / 60;
const THIRTY_FPS_MS = 1000 / 30;
const PACES_MS = [EVERY_FRAME, SIXTY_FPS_MS, THIRTY_FPS_MS] as const;
const BUSY_SHARE = 0.5;
const LATE_BEAT_MS = 22;
const EARLY_MS = 4;
const SAMPLES = 16;
const FEWEST_SAMPLES = 4;
const ROUND_LIMIT_MS = 700;
const FIRST_RETRY_MS = 2000;
const HEAVY_COST_MS = THIRTY_FPS_MS * 0.66;
const HEAVY_ROUNDS = 2;

export interface LayersPace {
  due: (now: number) => boolean;
  tooHeavy: () => boolean;
  stop: () => void;
}

function median(values: readonly number[]): number {
  return [...values].sort((one, two) => one - two)[Math.floor(values.length / 2)] ?? 0;
}

function paceFor(cost: number, beat: number): number {
  if (beat > LATE_BEAT_MS) return Math.min(beat, THIRTY_FPS_MS);
  return PACES_MS.find((pace) => cost <= Math.max(pace, beat) * BUSY_SHARE) ?? THIRTY_FPS_MS;
}

export function startPace(): LayersPace {
  const { port1: afterFrame, port2: frame } = new MessageChannel();
  let pace: number = EVERY_FRAME;
  let costs: number[] = [];
  let beats: number[] = [];
  let retryAt = 0;
  let retryWait = FIRST_RETRY_MS;
  let lastTick: number | undefined;
  let lastPaint = Number.NEGATIVE_INFINITY;
  let paintStarted: number | undefined;
  let heavyRounds = 0;
  let roundStarted = performance.now();

  function judge(now: number): void {
    const cost = median(costs);
    const fit = paceFor(cost, median(beats));
    heavyRounds = cost > HEAVY_COST_MS ? heavyRounds + 1 : 0;
    costs = [];
    beats = [];
    roundStarted = now;
    if (fit > pace + EARLY_MS) {
      pace = fit;
      retryAt = now + retryWait;
      retryWait *= 2;
    } else if (fit < pace - EARLY_MS && now >= retryAt) pace = fit;
  }

  afterFrame.onmessage = () => {
    if (paintStarted === undefined) return;
    const now = performance.now();
    costs.push(now - paintStarted);
    paintStarted = undefined;
    const enough = now - roundStarted >= ROUND_LIMIT_MS ? FEWEST_SAMPLES : SAMPLES;
    if (costs.length >= enough) judge(now);
  };

  return {
    due: (now) => {
      if (lastTick !== undefined) beats.push(now - lastTick);
      lastTick = now;
      if (now - lastPaint < pace - EARLY_MS) return false;
      lastPaint = now;
      if (paintStarted === undefined) {
        paintStarted = performance.now();
        frame.postMessage(null);
      }
      return true;
    },
    tooHeavy: () => heavyRounds >= HEAVY_ROUNDS,
    stop: () => afterFrame.close(),
  };
}
