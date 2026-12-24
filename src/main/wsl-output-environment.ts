export function wslOutputEnvironment(
  platform: NodeJS.Platform,
  inherited: NodeJS.ProcessEnv,
): Readonly<Record<string, string>> {
  return platform === "win32" && inherited.WSL_UTF8 === undefined ? { WSL_UTF8: "1" } : {};
}
