import { nativeImage } from "electron";

const MAX_EDGE = 128;
const MAX_PIXELS = 4096 * 4096;

export function fitSkillIcon(png: Buffer): Buffer | null {
  if (png.length < 24 || png.readUInt32BE(16) * png.readUInt32BE(20) > MAX_PIXELS) return null;
  const icon = nativeImage.createFromBuffer(png);
  if (icon.isEmpty()) return null;
  const { width, height } = icon.getSize();
  const scale = MAX_EDGE / Math.max(width, height);
  if (scale >= 1) return null;
  const fitted = icon.resize({
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    quality: "best",
  });
  return fitted.isEmpty() ? null : fitted.toPNG();
}
