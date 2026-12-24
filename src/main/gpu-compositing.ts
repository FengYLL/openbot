import { app } from "electron";

let gpuInfoKnown = false;

export function watchGpuInfo(): void {
  app.once("gpu-info-update", () => {
    gpuInfoKnown = true;
  });
}

export function drawsWithoutGpu(): boolean {
  if (!gpuInfoKnown) return !app.isHardwareAccelerationEnabled();
  return !app.getGPUFeatureStatus().gpu_compositing.startsWith("enabled");
}
