import { execFile } from "node:child_process";
import { basename } from "node:path";
import { promisify } from "node:util";
import { Effect } from "effect";

const execFileAsync = promisify(execFile);

const DOCKER_READ_MS = 3_000;
const NO_INIT_HELPER = "N/A";
const INIT_HELPER_VERSION = '{{range .Server.Components}}{{if eq .Name "docker-init"}}{{.Version}}{{end}}{{end}}';
const OWN_INIT = /(?:^|\/)(?:init|my_init|tini(?:-static)?|dumb-init|s6-svscan|systemd)$/u;
const IMAGE_START = "{{range .Config.Entrypoint}}{{println .}}{{end}}{{range .Config.Cmd}}{{println .}}{{end}}";
const SHORT_SWITCHES = "diPqt";
const LONG_SWITCHES: ReadonlySet<string> = new Set([
  "--detach",
  "--disable-content-trust",
  "--help",
  "--init",
  "--interactive",
  "--no-healthcheck",
  "--oom-kill-disable",
  "--privileged",
  "--publish-all",
  "--quiet",
  "--read-only",
  "--rm",
  "--sig-proxy",
  "--tty",
  "--use-api-socket",
]);

interface DockerRun {
  optionsAt: number;
  image: string | null;
  entrypoint: string | null;
  choosesInit: boolean;
}

function takesNextArgument(option: string): boolean {
  if (option.startsWith("--")) return !option.includes("=") && !LONG_SWITCHES.has(option);
  const value = [...option.slice(1)].findIndex((letter) => !SHORT_SWITCHES.includes(letter));
  return value !== -1 && value === option.length - 2;
}

function dockerRun(command: string, args: readonly string[]): DockerRun | null {
  const run = args[0] === "container" ? 1 : 0;
  if (basename(command) !== "docker" || args[run] !== "run") return null;
  const found: DockerRun = { optionsAt: run + 1, image: null, entrypoint: null, choosesInit: false };
  let index = found.optionsAt;
  for (; args[index]?.startsWith("-"); index++) {
    const option = args[index] ?? "";
    if (option === "--") {
      index++;
      break;
    }
    if (option === "--init" || option.startsWith("--init=")) found.choosesInit = true;
    if (option.startsWith("--entrypoint=")) found.entrypoint = option.slice("--entrypoint=".length);
    if (!takesNextArgument(option)) continue;
    index++;
    if (option === "--entrypoint") found.entrypoint = args[index] ?? null;
  }
  found.image = args[index] ?? null;
  return found;
}

export const withDockerInit = Effect.fn("DockerInit.withDockerInit")(function* (
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
) {
  const run = process.platform === "win32" ? null : dockerRun(command, args);
  if (!run?.image || run.choosesInit) return [...args];
  const read = (argv: string[]) =>
    Effect.tryPromise((signal) => execFileAsync(command, argv, { env, signal, timeout: DOCKER_READ_MS })).pipe(
      Effect.map(({ stdout }) => stdout.trim()),
      Effect.orElseSucceed(() => null),
    );
  const [helper, imageStart] = yield* Effect.all(
    [read(["version", "-f", INIT_HELPER_VERSION]), read(["image", "inspect", "-f", IMAGE_START, run.image])],
    { concurrency: "unbounded" },
  );
  const start = run.entrypoint ?? imageStart?.split("\n")[0];
  if (!helper || helper === NO_INIT_HELPER || start === undefined || OWN_INIT.test(start)) return [...args];
  return [...args.slice(0, run.optionsAt), "--init", ...args.slice(run.optionsAt)];
});
