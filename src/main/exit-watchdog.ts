import { spawn } from "node:child_process";
import { join, win32 } from "node:path";

const EXIT_LIMIT_SECONDS = 10;
const FILE_REQUESTS = new Set(["FSReqCallback", "FSReqPromise"]);

const WATCHDOG_SCRIPT = [
  'start=$(ps -o lstart= -p "$0") || exit 0',
  'sleep "$1"',
  '[ "$(ps -o lstart= -p "$0" 2>/dev/null)" = "$start" ] || exit 0',
  'kill -9 "$0"',
  'mkdir -p "$(dirname "$2")"',
  'printf \'%s WARN [main] OpenBot did not exit within %s s with %s open file requests and was stopped.\\n\' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$3" >> "$2"',
].join("\n");

const WINDOWS_WATCHDOG_ENV = {
  pid: "OPENBOT_EXIT_WATCHDOG_PID",
  exitedAt: "OPENBOT_EXIT_WATCHDOG_EXITED_AT",
  limit: "OPENBOT_EXIT_WATCHDOG_LIMIT",
  log: "OPENBOT_EXIT_WATCHDOG_LOG",
  fileRequests: "OPENBOT_EXIT_WATCHDOG_FILE_REQUESTS",
} as const;

const WINDOWS_WATCHDOG_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  `try { $process = Get-Process -Id ([int]$env:${WINDOWS_WATCHDOG_ENV.pid}); $null = $process.Handle } catch { exit 0 }`,
  `$exitedAt = [DateTimeOffset]::FromUnixTimeMilliseconds([long]$env:${WINDOWS_WATCHDOG_ENV.exitedAt}).UtcDateTime`,
  "if ($process.StartTime.ToUniversalTime() -gt $exitedAt) { exit 0 }",
  `if ($process.WaitForExit([int]$env:${WINDOWS_WATCHDOG_ENV.limit} * 1000)) { exit 0 }`,
  "try { $process.Kill() } catch { exit 0 }",
  `$log = $env:${WINDOWS_WATCHDOG_ENV.log}`,
  "$null = New-Item -ItemType Directory -Force -Path ([IO.Path]::GetDirectoryName($log))",
  `$line = '{0}Z WARN [main] OpenBot did not exit within {1} s with {2} open file requests and was stopped.' -f [DateTime]::UtcNow.ToString('s'), $env:${WINDOWS_WATCHDOG_ENV.limit}, $env:${WINDOWS_WATCHDOG_ENV.fileRequests}`,
  "[IO.File]::AppendAllText($log, $line + [char]10)",
].join("\n");

export function stopStuckExitAfterLimit(logsDirectory: string): void {
  process.once("exit", () => {
    const fileRequests = process.getActiveResourcesInfo().filter((name) => FILE_REQUESTS.has(name)).length;
    const mainLog = join(logsDirectory, "main", "main.log");
    try {
      if (process.platform === "win32") startWindowsWatchdog(mainLog, fileRequests);
      else
        spawn(
          "/bin/sh",
          ["-c", WATCHDOG_SCRIPT, String(process.pid), String(EXIT_LIMIT_SECONDS), mainLog, String(fileRequests)],
          { detached: true, stdio: "ignore" },
        ).unref();
    } catch {}
  });
}

function startWindowsWatchdog(mainLog: string, fileRequests: number): void {
  const powershell = windowsPowerShellPath();
  if (!powershell) return;
  spawn(powershell, ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_WATCHDOG_SCRIPT], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: {
      ...process.env,
      [WINDOWS_WATCHDOG_ENV.pid]: String(process.pid),
      [WINDOWS_WATCHDOG_ENV.exitedAt]: String(Date.now()),
      [WINDOWS_WATCHDOG_ENV.limit]: String(EXIT_LIMIT_SECONDS),
      [WINDOWS_WATCHDOG_ENV.log]: mainLog,
      [WINDOWS_WATCHDOG_ENV.fileRequests]: String(fileRequests),
    },
  }).unref();
}

function windowsPowerShellPath(): string | null {
  const systemRoot = process.env.SystemRoot || process.env.windir;
  if (!systemRoot || !/^[a-zA-Z]:[\\/]/u.test(systemRoot)) return null;
  return win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}
