import { writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { Effect } from "effect";
import { app, BrowserWindow } from "electron";
import { GameWebTest } from "../src/main/game-web-test";
import { configureMacGpu } from "../src/main/mac-gpu-recovery";
import { configureProbeProfile } from "./electron-probe-profile";

const { argument } = configureProbeProfile();
const crashes = Number(argument("crashes"));
const waitForGraphicsMs = Number(argument("wait-for-graphics-ms"));
if (argument("recovery") === "on") configureMacGpu({ ownsInstance: true });

let gpuStops = 0;
app.on("child-process-gone", (_event, { type }) => {
  if (type === "GPU") gpuStops += 1;
});
app.on("window-all-closed", () => undefined);

const GAME = `<!doctype html><title>Game</title><canvas aria-label="none"></canvas><script>
const canvas = document.querySelector("canvas");
canvas.setAttribute("aria-label", canvas.getContext("webgl2") ? "3D" : "no 3D");
if (canvas.getAttribute("aria-label") === "no 3D") console.error("Error creating WebGL context.");
</script>`;

const runner = new GameWebTest();
async function playGame() {
  const { observations, issues } = await Effect.runPromise(
    runner.run({ html: GAME, width: 480, height: 270, steps: [] }),
  );
  return {
    graphics: observations[0]?.canvases[0] === "3D",
    waitHint: issues.some((issue) => issue.includes("Wait 2 minutes")),
  };
}

async function stopGpu(): Promise<void> {
  const before = gpuStops;
  const window = new BrowserWindow({ show: false });
  window.loadURL("chrome://gpucrash").catch(() => undefined);
  while (gpuStops === before) await sleep(50);
  while (!app.getAppMetrics().some(({ type }) => type === "GPU")) await sleep(50);
  window.destroy();
}

void app.whenReady().then(async () => {
  const main = new BrowserWindow({ show: false });
  await main.loadURL("data:text/html,<h1>OpenBot</h1>");
  const first = await playGame();
  for (let stop = 0; stop < crashes; stop += 1) await stopGpu();
  const afterStops = await playGame();
  const started = performance.now();
  let last = afterStops;
  while (!last.graphics && performance.now() - started < waitForGraphicsMs) {
    await sleep(5_000);
    last = await playGame();
  }
  const page = await main.webContents.executeJavaScript("document.body.innerText");
  writeFileSync(
    argument("ready-file"),
    JSON.stringify({
      first,
      afterStops,
      last,
      secondsWithoutGraphics: Math.round((performance.now() - started) / 1000),
      gpuStops,
      gpuCompositing: app.getGPUFeatureStatus().gpu_compositing,
      page,
    }),
  );
  app.exit(0);
});
