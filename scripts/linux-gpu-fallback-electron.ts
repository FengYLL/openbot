import { createInterface } from "node:readline";
import { app, BrowserWindow, crashReporter } from "electron";
import { configureLinuxGpu } from "../src/main/linux-gpu-mode";

const flags = app.commandLine;
const profile = flags.getSwitchValue("user-data-dir");
if (!profile) throw new Error("Specify a test profile.");
app.setPath("userData", profile);
crashReporter.start({ uploadToServer: false });
const mode = configureLinuxGpu({
  ownsInstance: true,
  startConfirmMs: Number(flags.getSwitchValue("confirm-ms")),
  userDataPath: profile,
  server: flags.hasSwitch("server"),
  movedForSoftwareRendering: flags.hasSwitch("moved-for-software-rendering"),
});

if (flags.hasSwitch("hang-on-quit")) app.on("before-quit", (event) => event.preventDefault());
void app.whenReady().then(async () => {
  if (flags.hasSwitch("context-lost")) {
    app.emit("child-process-gone", {}, { type: "GPU", reason: "abnormal-exit", exitCode: 34 << 8 });
  }
  const view = new BrowserWindow({ width: 400, height: 300 });
  const markup = '<canvas width="300" height="200" style="background:linear-gradient(to bottom,teal,white)"></canvas>';
  await view.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(markup)}`);
  const webglRenderer: string | null = await view.webContents.executeJavaScript(
    `(() => {
    const gl = document.querySelector("canvas").getContext("webgl");
    if (!gl) return null;
    const debug = gl.getExtension("WEBGL_debug_renderer_info");
    return String(gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER));
  })()`,
  );
  const input = createInterface({ input: process.stdin });
  input.on("line", (command) => {
    if (command === "quit") app.quit();
    if (command === "crash") process.crash();
  });
  input.on("close", () => app.quit());
  const message = {
    mode,
    crashDumps: app.getPath("crashDumps"),
    webglRenderer,
    gpuCompositing: app.getGPUFeatureStatus().gpu_compositing,
    hardwareAccelerationEnabled: app.isHardwareAccelerationEnabled(),
    pid: process.pid,
  };
  process.stdout.write(`OPENBOT_PROBE ${JSON.stringify(message)}\n`);
});
