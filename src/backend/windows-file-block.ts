import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";

const FILE_BLOCK_OUTPUT =
  /\bApplication Control policy has blocked this file\b|\berror: 4551(?!\d).*\.(?:node|dll|exe)\b/iu;

export function reportsWindowsFileBlock(output: string): boolean {
  return process.platform === "win32" && FILE_BLOCK_OUTPUT.test(output);
}

export function isWindowsFileBlock(cause: unknown): boolean {
  if (process.platform !== "win32" || !isDynamicRecord(cause)) return false;
  const spawnBlocked =
    cause.code === "UNKNOWN" && typeof cause.syscall === "string" && cause.syscall.startsWith("spawn");
  return spawnBlocked || (typeof cause.stderr === "string" && reportsWindowsFileBlock(cause.stderr));
}

export class WindowsBlockedStartError extends Error {
  constructor(
    providerName: string,
    readonly startError: Error,
  ) {
    super(sourceText("error.provider.windowsBlockedStart", { provider: providerName }), { cause: startError });
    this.name = "WindowsBlockedStartError";
  }
}

export function windowsBlockedStart(providerName: string, startError: unknown): WindowsBlockedStartError | null {
  return startError instanceof Error && isWindowsFileBlock({ syscall: "spawn", ...startError })
    ? new WindowsBlockedStartError(providerName, startError)
    : null;
}

export function withWindowsBlockNamed<T>(providerName: string, start: () => T): T {
  try {
    return start();
  } catch (error) {
    throw windowsBlockedStart(providerName, error) ?? error;
  }
}
