import { ChildProcess, type SpawnOptions } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { ServerSummary } from "@openbot/contracts/ipc";
import { createOpenBotLogger, toLogValue } from "@openbot/logging";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatLocalServerReady, LOCAL_SERVER_ENVIRONMENT, LocalServerMarketplace } from "../local-server-child";
import type { LocalServerAttachInput } from "../remote-server-manager";
import { RemoteWorkflowError } from "../remote-service-effects";
import { LOCAL_SERVERS_FILE } from "./local-server-registry";
import { LocalServers, type LocalServersOptions } from "./local-servers";

const READY = {
  serverId: "server-on-this-computer",
  serverName: "Design studio",
  apiUrl: "http://127.0.0.1:45123",
  fingerprint: "fingerprint-1",
  publicKey: "public-key-1",
  ownerMemberId: "owner-member-1",
};
const MACHINE_TOKEN = "machine-token-of-the-server-on-this-computer";

class ReadyChild extends ChildProcess {
  readonly input: { stdin: string[]; control: string[] } = { stdin: [], control: [] };
  readonly #stdin = new PassThrough();
  readonly #stdout = new PassThrough();
  readonly #stderr = new PassThrough();
  readonly #control = new PassThrough();
  override readonly stdio: ChildProcess["stdio"] = [this.#stdin, this.#stdout, this.#stderr, this.#control, undefined];

  constructor() {
    super();
    this.#stdin.on("data", (chunk: Buffer) => this.input.stdin.push(chunk.toString()));
    this.#control.on("data", (chunk: Buffer) => this.input.control.push(chunk.toString()));
    this.stdin = this.#stdin;
    this.stdout = this.#stdout;
    this.stderr = this.#stderr;
    setImmediate(() => this.#stdout.write(`${formatLocalServerReady(READY)}\n`));
  }

  writeLine(line: string): void {
    this.#stdout.write(line);
  }

  override kill(signal?: NodeJS.Signals | number): boolean {
    setImmediate(() => this.emit("exit", null, typeof signal === "string" ? signal : null));
    return true;
  }
}

interface Spawned {
  args: readonly string[];
  secret: string | undefined;
  child: ReadyChild;
}

function summary(input: LocalServerAttachInput): ServerSummary {
  return {
    notificationsMuted: false,
    notificationsMutedUntil: null,
    notificationLevel: "all",
    id: input.serverId,
    kind: "remote",
    apiUrl: READY.apiUrl,
    remoteDesktopAvailable: false,
    logoUrl: null,
    name: READY.serverName,
    role: "owner",
    state: "online",
    active: false,
    thisComputer: true,
  };
}

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-local-servers-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function servers(
  attach: (input: LocalServerAttachInput) => Effect.Effect<ServerSummary, RemoteWorkflowError>,
  onLine: (line: string) => void,
  spawned: Spawned[],
  platform: NodeJS.Platform = "darwin",
  requestAuthorized: LocalServersOptions["account"]["requestAuthorized"] = () => Effect.succeed(null),
): LocalServers {
  const logger = createOpenBotLogger("local-servers", onLine);
  const options: LocalServersOptions = {
    registryPath: join(root, LOCAL_SERVERS_FILE),
    userDataRoot: join(root, "local-servers"),
    agentRoot: join(root, "OpenBot", "Servers"),
    runtimeRoot: join(root, "provider-runtimes"),
    cipher: {
      encrypt: (value) => Buffer.from(`sealed:${value}`).reverse(),
      decrypt: (value) => Buffer.from(value).reverse().toString().slice("sealed:".length),
    },
    remoteServers: {
      setThisComputerServers: () => undefined,
      setRegisteredThisComputerServers: () => undefined,
      attachLocalServer: attach,
      detachLocalServer: () => Effect.void,
    },
    account: {
      accountId: () => "account-1",
      accountPending: () => false,
      register: () => Effect.void,
      registerRetryAfterMs: () => null,
      credential: () => MACHINE_TOKEN,
      listMembers: () => Effect.succeed([]),
      remove: () => Effect.void,
      apiOrigin: "https://api.openbot.run",
      requestAuthorized,
      downloadAuthorized: () => Effect.succeed(new Uint8Array()),
    },
    command: { executable: "/Applications/OpenBot.app/Contents/MacOS/OpenBot", args: [] },
    trash: () => Promise.resolve(),
    log: {
      info: (message) => logger.info(message),
      warn: (message, detail) => logger.warn(message, detail === undefined ? "" : toLogValue(detail)),
    },
    platform,
    telemetryOff: () => false,
    spawn: (_command: string, args: readonly string[], options: SpawnOptions) => {
      const child = new ReadyChild();
      spawned.push({ args, secret: options.env?.[LOCAL_SERVER_ENVIRONMENT.secret], child });
      return child;
    },
  };
  return new LocalServers(options);
}

describe("servers on this computer", () => {
  it("keeps the owner password out of the logs, the arguments and the registry file", async () => {
    const lines: string[] = [];
    const spawned: Spawned[] = [];
    const first = servers(
      (input) => Effect.succeed(summary(input)),
      (line) => lines.push(line),
      spawned,
    );
    await Effect.runPromise(first.load());
    await Effect.runPromise(first.initialize());
    await Effect.runPromise(first.create(READY.serverName));
    await Effect.runPromise(first.stop());

    const secret = spawned[0]?.secret ?? "";
    expect(secret.length).toBeGreaterThanOrEqual(32);
    expect(spawned[0]?.args.join(" ")).not.toContain(secret);
    expect(await readFile(join(root, LOCAL_SERVERS_FILE), "utf8")).not.toContain(secret);

    const { promise: failed, resolve } = Promise.withResolvers<void>();
    const second = servers(
      (input) => Effect.fail(new RemoteWorkflowError({ cause: new Error(`Login refused for ${input.password}`) })),
      (line) => {
        lines.push(line);
        if (line.includes("did not start")) resolve();
      },
      spawned,
    );
    await Effect.runPromise(second.load());
    await Effect.runPromise(second.initialize());
    await failed;
    await Effect.runPromise(second.stop());

    expect(spawned[1]?.secret).toBe(secret);
    const log = lines.join("\n");
    expect(log).toContain("Login refused for [redacted]");
    expect(log).not.toContain(secret);
  });

  it.each(["darwin", "win32"] as const)(
    "gives the machine token only to the child's control pipe on %s",
    async (platform) => {
      const lines: string[] = [];
      const spawned: Spawned[] = [];
      const local = servers(
        (input) => Effect.succeed(summary(input)),
        (line) => lines.push(line),
        spawned,
        platform,
      );
      await Effect.runPromise(local.load());
      await Effect.runPromise(local.initialize());
      await Effect.runPromise(local.create(READY.serverName, "device"));
      expect(local.list().servers).toEqual([{ serverId: READY.serverId, name: READY.serverName, published: true }]);
      await Effect.runPromise(local.stop());

      const [used, unused] = platform === "win32" ? (["control", "stdin"] as const) : (["stdin", "control"] as const);
      expect(spawned[0]?.child.input[used].join("")).toContain(MACHINE_TOKEN);
      expect(spawned[0]?.child.input[unused].join("")).not.toContain(MACHINE_TOKEN);
      expect(spawned[0]?.args.join(" ")).not.toContain(MACHINE_TOKEN);
      expect(await readFile(join(root, LOCAL_SERVERS_FILE), "utf8")).not.toContain(MACHINE_TOKEN);
      expect(lines.join("\n")).not.toContain(MACHINE_TOKEN);
    },
  );

  it.each(["darwin", "win32"] as const)(
    "sends only the site requests of the child's own server, with the machine token of the desktop app, on %s",
    async (platform) => {
      const lines: string[] = [];
      const spawned: Spawned[] = [];
      const sent: { path: string; method: string | undefined; headers: Headers; body: RequestInit["body"] }[] = [];
      const local = servers(
        (input) => Effect.succeed(summary(input)),
        (line) => lines.push(line),
        spawned,
        platform,
        (path, init) =>
          Effect.sync(() => {
            sent.push({ path, method: init.method, headers: new Headers(init.headers), body: init.body });
            return { uploadId: "own-upload" };
          }),
      );
      await Effect.runPromise(local.load());
      await Effect.runPromise(local.initialize());
      await Effect.runPromise(local.create(READY.serverName, "device"));
      const child = spawned[0]?.child;
      if (!child) throw new Error("No child started.");
      const written: string[] = [];
      const bridge = new LocalServerMarketplace(
        (line) => {
          written.push(line);
          child.writeLine(line);
        },
        (path) => path,
      );
      const input = child.input[platform === "win32" ? "control" : "stdin"];
      let read = 0;
      const answer = async (path: string, init: RequestInit) => {
        const result = Effect.runPromise(bridge.requestAuthorized(path, init, (value) => value).pipe(Effect.result));
        await vi.waitFor(() => {
          const answers = input
            .join("")
            .split("\n")
            .filter((line) => line.includes('"type":"marketplace"'));
          expect(answers.length).toBeGreaterThan(read);
          read = answers.length;
          bridge.answer(JSON.parse(answers.at(-1) ?? ""));
        });
        return (await result)._tag;
      };
      const foreign = { "OpenBot-Host-Id": "another-server", "OpenBot-Host-Token": "token-of-another-server" };
      const upload = {
        title: "Site",
        description: "",
        framework: "vanilla",
        siteId: null,
        files: [{ path: "index.html", size: 12, mimeType: "text/html" }],
      };
      const file = new TextEncoder().encode("SITE-CONTENT").buffer;

      expect(await answer("/v1/sites/?scope=unlinked", { method: "GET" })).toBe("Failure");
      expect(await answer("/v1/sites/uploads/own-upload/activate", { method: "POST" })).toBe("Failure");
      expect(await answer("/v1/sites/uploads/own-upload/file?path=a.txt", { method: "PUT", body: file })).toBe(
        "Failure",
      );
      expect(await answer("/v1/sites/site-1?scope=unlinked", { method: "DELETE" })).toBe("Failure");
      expect(await answer("/v1/me", { method: "DELETE" })).toBe("Failure");
      expect(sent).toEqual([]);

      expect(await answer("/v1/sites/", { method: "GET", headers: foreign })).toBe("Success");
      expect(
        await answer("/v1/sites/", {
          method: "POST",
          headers: { ...foreign, "Idempotency-Key": "publish-key" },
          body: JSON.stringify({ ...upload, serverId: "another-server" }),
        }),
      ).toBe("Success");
      expect(await answer("/v1/sites/uploads/own-upload/file?path=index.html", { method: "PUT", body: file })).toBe(
        "Success",
      );
      expect(await answer("/v1/sites/uploads/other-upload/activate", { method: "POST" })).toBe("Failure");
      expect(await answer("/v1/sites/uploads/own-upload/activate", { method: "POST" })).toBe("Success");
      expect(await answer("/v1/sites/site-1", { method: "DELETE", headers: foreign })).toBe("Success");
      await Effect.runPromise(local.stop());

      expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
        "GET /v1/sites/",
        "POST /v1/sites/",
        "PUT /v1/sites/uploads/own-upload/file?path=index.html",
        "POST /v1/sites/uploads/own-upload/activate",
        "DELETE /v1/sites/site-1",
      ]);
      expect(sent.map(({ headers }) => headers.get("OpenBot-Host-Id"))).toEqual([
        READY.serverId,
        READY.serverId,
        null,
        null,
        READY.serverId,
      ]);
      expect(sent[0]?.headers.get("OpenBot-Host-Token")).toBe(MACHINE_TOKEN);
      expect(JSON.parse(String(sent[1]?.body))).toEqual(upload);
      expect(sent[2]?.body).toEqual(new Uint8Array(file));
      expect(written.join("")).not.toContain("token-of-another-server");
      const log = lines.join("\n");
      expect(log).toContain("is not allowed");
      for (const secret of [MACHINE_TOKEN, "token-of-another-server", Buffer.from(file).toString("base64")])
        expect(log).not.toContain(secret);
    },
  );
});
