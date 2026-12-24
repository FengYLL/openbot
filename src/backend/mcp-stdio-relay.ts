import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import {
  CallToolResultSchema,
  CancelledNotificationSchema,
  ErrorCode,
  isJSONRPCErrorResponse,
  isJSONRPCNotification,
  isJSONRPCRequest,
  isJSONRPCResultResponse,
  type JSONRPCErrorResponse,
  type JSONRPCMessage,
  type JSONRPCRequest,
  type JSONRPCResultResponse,
  type RequestId,
} from "@modelcontextprotocol/sdk/types.js";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { cliSpawnTarget } from "./cli";
import {
  boundedError,
  MCP_STDIO_PROBE_TIMEOUT_MS,
  MCP_TOOL_CALL_TIMEOUT_MS,
  type McpToolArguments,
  type McpToolCallResult,
} from "./mcp-probe";
import { withResourceLinksAsText } from "./mcp-resource-links";
import {
  answerBody,
  forgetLearnedServer,
  isFirstPage,
  type LearnedAnswer,
  learnedInitialize,
  learnedList,
  learnedServerKey,
  learnServer,
  listChangeOf,
  type ServerAnswer,
  type ServerLearner,
  sameAnswer,
} from "./mcp-stdio-lists";
import type { SpawnTarget } from "./process-confinement";
import { type ProcessLaunch, type StreamedProcess, stopUnspawned } from "./process-launch";
import { type ProviderClientOperationError, providerCall, providerFailure } from "./provider-client-effects";
import { endProcessGroupOnExit, PROVIDER_PROCESS_GROUP, withParentDeathSignal } from "./provider-process-group";
import { stopWindowsProcessTree } from "./windows-process-tree";

export interface StdioMcpLaunch {
  command: string;
  args: readonly string[];
  env: Record<string, string>;
  cwd: string;
  onStartAbandoned?: () => void;
  leftSessionGraceMs?: number;
  lateStartLimitMs?: number;
  launchProcess?: ProcessLaunch | undefined;
  resourceLinksAsText?: true | undefined;
}

export type RelayedMcpToolOutcome = { result: McpToolCallResult } | { error: string };

export interface StdioMcpRelay {
  url: string;
  token: string;
  close: () => Effect.Effect<void, ProviderClientOperationError>;
  callTool: (name: string, args: McpToolArguments) => Effect.Effect<RelayedMcpToolOutcome | null>;
}

type OwnAnswer = (answer: JSONRPCResultResponse | JSONRPCErrorResponse | null) => void;

interface Handshake {
  request: RequestId;
  reply: RequestId;
  client: string;
  answer: ServerAnswer | null;
}

interface ServerOutput {
  transport: StreamableHTTPServerTransport | null;
  pending: Set<RequestId>;
  own: Map<RequestId, OwnAnswer>;
  handshake: Handshake | null;
  kept: boolean;
  startSettled: boolean;
  ended: boolean;
  learner: ServerLearner | null;
}

interface Standby {
  key: string;
  initialize: JSONRPCRequest;
  protocolVersion: unknown;
  served: Map<string, LearnedAnswer>;
  queue: JSONRPCMessage[];
  waking: boolean;
}

interface ServerProcess {
  readonly child: StreamedProcess;
  readonly forceStop: () => void;
}

interface RunningServer {
  server: ServerProcess | null;
  standby: Standby | null;
  initialized: boolean;
  output: ServerOutput;
  keptUntil: ReturnType<typeof setTimeout> | null;
}

const STOP_GRACE_MS = 2_000;

const OUTPUT_DRAIN_MS = 1_000;

const LEFT_SESSION_GRACE_MS = 5 * 60_000;

export const startStdioMcpRelay = Effect.fn("StdioMcpRelay.start")(function* (launch: StdioMcpLaunch) {
  const token = randomBytes(32).toString("base64url");
  const expected = Buffer.from(`Bearer ${token}`);
  const transports = new Set<StreamableHTTPServerTransport>();
  const sessions = new Map<string, StreamableHTTPServerTransport>();
  const openResponses = new Map<StreamableHTTPServerTransport, number>();
  const leaveTimers = new Map<StreamableHTTPServerTransport, ReturnType<typeof setTimeout>>();
  const listening = new Set<StreamableHTTPServerTransport>();
  const endedStreams = new WeakSet<StreamableHTTPServerTransport>();
  const children = new Set<ServerProcess>();
  const running: RunningServer[] = [];
  let starting: RunningServer | null = null;
  let connectedBefore = false;
  let closing = false;

  const authorized = (request: IncomingMessage) => {
    const header = Buffer.from(request.headers.authorization ?? "");
    return header.length === expected.length && timingSafeEqual(header, expected);
  };

  const newestInitialized = () =>
    running.findLast(({ initialized, server }) => initialized && (!server || server.child.stdin?.writable === true));

  const stayInSession = (transport: StreamableHTTPServerTransport) => {
    clearTimeout(leaveTimers.get(transport));
    leaveTimers.delete(transport);
  };

  const closeLeftSessionLater = (transport: StreamableHTTPServerTransport) => {
    stayInSession(transport);
    if (closing || !transports.has(transport)) return;
    const timer = setTimeout(() => {
      const entry = running.find(({ output }) => output.transport === transport);
      if (entry && (entry.output.own.size > 0 || entry === newestInitialized()))
        return closeLeftSessionLater(transport);
      void transport.close().catch(() => undefined);
    }, launch.leftSessionGraceMs ?? LEFT_SESSION_GRACE_MS);
    timer.unref();
    leaveTimers.set(transport, timer);
  };

  const followSession = (
    transport: StreamableHTTPServerTransport,
    request: IncomingMessage,
    response: ServerResponse,
  ) => {
    const opensStream = request.method === "GET";
    stayInSession(transport);
    if (opensStream) {
      endedStreams.delete(transport);
      listening.add(transport);
    }
    openResponses.set(transport, (openResponses.get(transport) ?? 0) + 1);
    response.once("close", () => {
      const open = (openResponses.get(transport) ?? 1) - 1;
      if (open > 0) openResponses.set(transport, open);
      else openResponses.delete(transport);
      if (opensStream) {
        endedStreams.add(transport);
        listening.delete(transport);
      }
      if (open === 0 && endedStreams.has(transport)) closeLeftSessionLater(transport);
    });
  };

  const addServer = (transport: StreamableHTTPServerTransport, standby: Standby | null) => {
    const output: ServerOutput = {
      transport,
      pending: new Set(),
      own: new Map(),
      handshake: null,
      kept: false,
      startSettled: standby !== null,
      ended: false,
      learner: null,
    };
    const entry: RunningServer = { server: null, standby, initialized: false, output, keptUntil: null };
    running.push(entry);
    return entry;
  };

  const removeServer = (entry: RunningServer) => {
    if (entry.keptUntil) clearTimeout(entry.keptUntil);
    if (starting === entry) starting = null;
    const index = running.indexOf(entry);
    if (index >= 0) running.splice(index, 1);
  };

  const spawnOrRemove = (entry: RunningServer) => {
    try {
      return startServer(launch, entry.output);
    } catch (error) {
      removeServer(entry);
      throw error;
    }
  };

  const launchServer = (entry: RunningServer, key: string | null) => {
    entry.output.learner = key === null ? null : learnServer(key);
    const server = spawnOrRemove(entry);
    entry.server = server;
    const forget = () => {
      children.delete(server);
      removeServer(entry);
      const { transport } = entry.output;
      if (key !== null && !closing && transport && transports.has(transport)) forgetLearnedServer(key);
    };
    children.add(server);
    server.child.once("exit", forget);
    server.child.once("error", forget);
  };

  const write = ({ server, output }: RunningServer, message: JSONRPCMessage) => {
    output.learner?.sent(message);
    server?.child.stdin?.write(serializeMessage(message));
  };

  const ask = (entry: RunningServer, method: string, params: JSONRPCRequest["params"]) =>
    new Promise<ServerAnswer | null>((resolve) => {
      const id = `openbot-${randomBytes(12).toString("hex")}`;
      entry.output.own.set(id, (answer) => {
        entry.output.own.delete(id);
        resolve(answer);
      });
      write(entry, { jsonrpc: "2.0", id, method, ...(params ? { params } : {}) });
    });

  const standBy = (transport: StreamableHTTPServerTransport, initialize: JSONRPCRequest, key: string) => {
    const result = connectedBefore ? null : learnedInitialize(key);
    connectedBefore = true;
    if (!result) return null;
    const { protocolVersion } = result;
    const entry = addServer(transport, {
      key,
      initialize,
      protocolVersion,
      served: new Map(),
      queue: [],
      waking: false,
    });
    void transport.send({ jsonrpc: "2.0", id: initialize.id, result }).catch(() => undefined);
    return entry;
  };

  const replaySession = async (entry: RunningServer, standby: Standby, wokenBy: RequestId | undefined) => {
    const started = await ask(entry, "initialize", standby.initialize.params);
    if (!started) return;
    if (isJSONRPCErrorResponse(started) || started.result.protocolVersion !== standby.protocolVersion) {
      if (entry.server) await stopServer(entry.server);
      return;
    }
    write(entry, { jsonrpc: "2.0", method: "notifications/initialized" });
    const lists = await Promise.all(
      [...standby.served].map(async ([method, served]) => {
        const answer = await ask(entry, method, undefined);
        return answer && !sameAnswer(answerBody(answer), served) ? listChangeOf(method) : undefined;
      }),
    );
    if (entry.output.ended) return;
    const { transport } = entry.output;
    const related =
      wokenBy === undefined || (transport && listening.has(transport)) ? {} : { relatedRequestId: wokenBy };
    for (const method of new Set(lists)) {
      if (!method) continue;
      await transport?.send({ jsonrpc: "2.0", method }, related).catch(() => undefined);
    }
    entry.standby = null;
    for (const message of standby.queue) write(entry, message);
  };

  const wake = (entry: RunningServer, standby: Standby, wokenBy: RequestId | undefined) => {
    if (standby.waking || closing) return;
    standby.waking = true;
    try {
      launchServer(entry, standby.key);
    } catch {
      forgetLearnedServer(standby.key);
      endServer(launch, entry.output);
      return;
    }
    const limit = setTimeout(() => {
      if (entry.server) void stopServer(entry.server);
    }, launch.lateStartLimitMs ?? MCP_STDIO_PROBE_TIMEOUT_MS);
    void replaySession(entry, standby, wokenBy).finally(() => clearTimeout(limit));
  };

  const submit = (entry: RunningServer, message: JSONRPCRequest, wokenBy?: RequestId) => {
    const { standby } = entry;
    if (!standby) return write(entry, message);
    standby.queue.push(message);
    wake(entry, standby, wokenBy);
  };

  const cancel = (entry: RunningServer, requestId: RequestId) => {
    const { standby } = entry;
    if (!standby) return write(entry, { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId } });
    standby.queue = standby.queue.filter((queued) => !isJSONRPCRequest(queued) || queued.id !== requestId);
  };

  const learnedAnswer = ({ key, served, waking }: Standby, request: JSONRPCRequest): LearnedAnswer | null => {
    if (waking) return null;
    if (request.method === "ping") return { result: {} };
    const list = isFirstPage(request) ? learnedList(key, request.method) : null;
    if (list) served.set(request.method, list);
    return list;
  };

  const receiveInStandby = (entry: RunningServer, standby: Standby, message: JSONRPCMessage) => {
    if (isJSONRPCRequest(message)) {
      const answer = learnedAnswer(standby, message);
      if (answer) {
        void entry.output.transport?.send({ jsonrpc: "2.0", id: message.id, ...answer }).catch(() => undefined);
        return;
      }
      entry.output.pending.add(message.id);
      submit(entry, message, message.id);
      return;
    }
    if (!isJSONRPCNotification(message)) return write(entry, message);
    if (message.method === "notifications/initialized") entry.initialized = true;
    else if (message.method === "notifications/cancelled") {
      const cancelled = CancelledNotificationSchema.safeParse(message);
      if (cancelled.success && cancelled.data.params.requestId !== undefined)
        cancel(entry, cancelled.data.params.requestId);
    } else if (standby.waking) standby.queue.push(message);
  };

  const adoptStartingServer = (transport: StreamableHTTPServerTransport, request: JSONRPCRequest) => {
    const entry = starting;
    const handshake = entry?.output.handshake;
    if (!entry || !handshake || handshake.client !== handshakeClient(request)) return null;
    starting = null;
    if (handshake.answer && isJSONRPCErrorResponse(handshake.answer)) {
      stopEntry(entry);
      return null;
    }
    entry.output.transport = transport;
    handshake.reply = request.id;
    if (handshake.answer) void transport.send({ ...handshake.answer, id: request.id }).catch(() => undefined);
    else entry.output.pending.add(request.id);
    return entry;
  };

  const keepStarting = (entry: RunningServer) => {
    const handshake = entry.output.handshake;
    if (starting || !handshake || !running.includes(entry)) return false;
    if (handshake.answer && isJSONRPCErrorResponse(handshake.answer)) return false;
    entry.output.transport = null;
    entry.output.pending.clear();
    entry.output.kept = true;
    starting = entry;
    entry.keptUntil ??= setTimeout(() => giveUpUnansweredStart(entry), MCP_STDIO_PROBE_TIMEOUT_MS);
    return true;
  };

  const giveUpUnansweredStart = (entry: RunningServer) => {
    if (closing || entry.output.handshake?.answer) return;
    if (starting === entry) starting = null;
    reportFailedStart(launch, entry.output);
    stopEntry(entry);
  };

  const stopEntry = (entry: RunningServer) => {
    if (entry.server) void stopServer(entry.server);
    else removeServer(entry);
  };

  const open = (response: ServerResponse) => {
    let live: RunningServer | null = null;
    let abandoned = false;
    let closed = false;
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomBytes(16).toString("hex"),
      onsessioninitialized: (id) => {
        sessions.set(id, transport);
      },
    });
    transports.add(transport);
    transport.onmessage = (message) => {
      const initialize = isJSONRPCRequest(message) && message.method === "initialize" ? message : null;
      const key = initialize ? learnedServerKey(launch, initialize) : null;
      if (!live && initialize && key !== null) {
        live = adoptStartingServer(transport, initialize) ?? standBy(transport, initialize, key);
        if (live) return;
      }
      if (live?.standby) return receiveInStandby(live, live.standby, message);
      if (!live) {
        const entry = addServer(transport, null);
        launchServer(entry, key);
        live = entry;
      }
      const output = live.output;
      if (isJSONRPCRequest(message)) output.pending.add(message.id);
      if (initialize && !output.handshake)
        output.handshake = {
          request: initialize.id,
          reply: initialize.id,
          client: handshakeClient(initialize),
          answer: null,
        };
      if (isJSONRPCNotification(message) && message.method === "notifications/initialized") live.initialized = true;
      write(live, message);
    };
    const settleAbandonedStart = (entry: RunningServer) => {
      if (keepStarting(entry)) return;
      entry.output.kept = true;
      reportFailedStart(launch, entry.output);
      entry.output.startSettled = true;
      stopEntry(entry);
    };
    transport.onclose = () => {
      closed = true;
      transports.delete(transport);
      stayInSession(transport);
      if (transport.sessionId) sessions.delete(transport.sessionId);
      if (!live || live.output.transport !== transport) return;
      if (abandoned) return settleAbandonedStart(live);
      if (live.output.ended) return;
      live.output.startSettled = true;
      stopEntry(live);
    };
    response.once("close", () => {
      if (response.writableFinished || closing) return;
      abandoned = true;
      if (!closed) {
        void transport.close().catch(() => undefined);
        return;
      }
      if (live && live.output.transport === transport && !live.output.startSettled) settleAbandonedStart(live);
    });
    return transport;
  };

  const handle = (request: IncomingMessage, response: ServerResponse) => {
    if (!authorized(request)) {
      response.writeHead(401).end();
      return;
    }
    const id = request.headers["mcp-session-id"];
    const existing = typeof id === "string" ? sessions.get(id) : undefined;
    if (typeof id === "string" && !existing) {
      response.writeHead(404, { "content-type": "application/json" });
      response.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Session not found" } }));
      return;
    }
    if (existing) followSession(existing, request, response);
    const transport = existing ?? open(response);
    void transport
      .handleRequest(request, response)
      .catch(() => {
        if (!response.headersSent) response.writeHead(500).end();
      })
      .finally(() => {
        if (!existing && !transport.sessionId) void transport.close();
      });
  };

  const callTool = (name: string, args: McpToolArguments) =>
    Effect.callback<RelayedMcpToolOutcome | null>((resume, signal) => {
      const target = newestInitialized();
      if (closing || !target) return resume(Effect.succeed(null));
      const id = `openbot-${randomBytes(12).toString("hex")}`;
      target.output.own.set(id, (answer) => {
        target.output.own.delete(id);
        resume(Effect.succeed(relayedOutcome(answer)));
      });
      submit(target, { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
      signal.addEventListener("abort", () => {
        if (target.output.own.delete(id)) cancel(target, id);
      });
    }).pipe(
      Effect.timeoutOrElse({
        duration: MCP_TOOL_CALL_TIMEOUT_MS,
        orElse: () =>
          Effect.succeed({
            error: sourceText("error.backend.mcpServerNoAnswer", { seconds: MCP_TOOL_CALL_TIMEOUT_MS / 1000 }),
          }),
      }),
    );

  const server = createServer(handle);
  yield* providerCall(
    () =>
      new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
          server.off("error", reject);
          resolve();
        });
      }),
  );
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    return yield* Effect.fail(providerFailure(new Error("The MCP server relay has no port.")));
  }
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    token,
    close: () =>
      providerCall(async () => {
        closing = true;
        for (const transport of [...leaveTimers.keys()]) stayInSession(transport);
        for (const entry of running) entry.output.startSettled = true;
        const closed = new Promise<void>((resolve) => server.close(() => resolve()));
        server.closeAllConnections();
        await Promise.all([...transports].map((transport) => transport.close().catch(() => undefined)));
        await Promise.all([...children].map(stopServer));
        await closed;
      }),
    callTool,
  } satisfies StdioMcpRelay;
});

function relayedOutcome(answer: JSONRPCResultResponse | JSONRPCErrorResponse | null): RelayedMcpToolOutcome {
  if (answer === null) return { error: sourceText("error.backend.mcpServerStoppedDuringCall") };
  if (!isJSONRPCResultResponse(answer)) return { error: boundedError(answer.error.message) };
  const decoded = CallToolResultSchema.safeParse(answer.result);
  return decoded.success ? { result: decoded.data } : { error: boundedError(decoded.error.message) };
}

function reportFailedStart(launch: StdioMcpLaunch, output: ServerOutput): void {
  const answer = output.handshake?.answer;
  if (!output.kept || output.startSettled || (answer && isJSONRPCResultResponse(answer))) return;
  output.startSettled = true;
  launch.onStartAbandoned?.();
}

function handshakeClient(request: JSONRPCRequest): string {
  return JSON.stringify([request.params?.protocolVersion, request.params?.capabilities]);
}

function spawnServer(launch: StdioMcpLaunch, target: SpawnTarget): ServerProcess {
  const launchProcess = launch.launchProcess;
  if (launchProcess) {
    const child = launchProcess({
      command: target.command,
      args: target.args,
      ...(launch.cwd ? { cwd: launch.cwd } : {}),
      env: launch.env,
      windowsVerbatimArguments: target.windowsVerbatimArguments,
    });
    return { child, forceStop: () => child.kill("SIGKILL") };
  }
  const parentDeathTarget = withParentDeathSignal(target.command, target.args, { cwd: launch.cwd, env: launch.env });
  const child = spawn(parentDeathTarget.command, parentDeathTarget.args, {
    ...(launch.cwd ? { cwd: launch.cwd } : {}),
    env: launch.env,
    stdio: ["pipe", "pipe", "pipe"],
    detached: PROVIDER_PROCESS_GROUP,
    windowsVerbatimArguments: target.windowsVerbatimArguments,
    windowsHide: true,
  });
  endProcessGroupOnExit(child);
  const pid = child.pid;
  return {
    child,
    forceStop: () => {
      if (pid === undefined) return;
      try {
        process.kill(PROVIDER_PROCESS_GROUP ? -pid : pid, "SIGKILL");
      } catch {}
    },
  };
}

function endServer(launch: StdioMcpLaunch, output: ServerOutput): void {
  reportFailedStart(launch, output);
  for (const answer of [...output.own.values()]) answer(null);
  const { transport, pending } = output;
  const ids = [...pending];
  pending.clear();
  if (!transport) return;
  const message = sourceText("error.backend.mcpServerStoppedDuringCall");
  const answers = ids.map((id) =>
    transport.send({ jsonrpc: "2.0", id, error: { code: ErrorCode.InternalError, message } }).catch(() => undefined),
  );
  void Promise.all(answers)
    .then(() => transport.close())
    .catch(() => undefined);
}

function startServer(launch: StdioMcpLaunch, output: ServerOutput): ServerProcess {
  const server = spawnServer(launch, cliSpawnTarget(launch.command, launch.args));
  const { child } = server;
  child.stderr.resume();
  const buffer = new ReadBuffer();
  const end = () => endServer(launch, output);
  child.stdout?.on("data", (chunk: Buffer) => {
    try {
      buffer.append(chunk);
    } catch {
      end();
      return;
    }
    for (;;) {
      let message: ReturnType<ReadBuffer["readMessage"]>;
      try {
        message = buffer.readMessage();
      } catch {
        continue;
      }
      if (!message) break;
      output.learner?.received(message);
      if ((isJSONRPCResultResponse(message) || isJSONRPCErrorResponse(message)) && message.id !== undefined) {
        const ownAnswer = output.own.get(message.id);
        if (ownAnswer) {
          ownAnswer(message);
          continue;
        }
        output.pending.delete(message.id);
        const handshake = output.handshake;
        if (handshake && !handshake.answer && message.id === handshake.request) {
          handshake.answer = message;
          if (isJSONRPCErrorResponse(message)) reportFailedStart(launch, output);
          output.pending.delete(handshake.reply);
          void output.transport?.send({ ...message, id: handshake.reply }).catch(() => undefined);
          continue;
        }
      }
      const relayed = launch.resourceLinksAsText ? withResourceLinksAsText(message) : message;
      void output.transport?.send(relayed).catch(() => undefined);
    }
  });
  child.stdin?.on("error", () => undefined);
  const exited = () => {
    output.ended = true;
    end();
  };
  child.once("error", exited);
  child.once("exit", () => {
    const stdout = child.stdout;
    if (!stdout || stdout.readableEnded || stdout.destroyed) return exited();
    const drained = () => {
      clearTimeout(limit);
      exited();
    };
    const limit = setTimeout(drained, OUTPUT_DRAIN_MS);
    stdout.once("end", drained);
    stdout.once("close", drained);
  });
  return server;
}

function stopServer({ child, forceStop }: ServerProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  if (process.platform === "win32") return Effect.runPromise(stopWindowsServerTree(child));
  return new Promise((resolve) => {
    const kill = setTimeout(forceStop, STOP_GRACE_MS);
    const stopped = () => {
      clearTimeout(kill);
      child.off("exit", stopped);
      child.off("error", stopped);
      resolve();
    };
    child.once("exit", stopped);
    child.once("error", stopped);
    child.stdin.end();
    if (!child.kill("SIGTERM")) stopped();
  });
}

const stopWindowsServerTree = (child: StreamedProcess): Effect.Effect<void> =>
  stopUnspawned(child) ? Effect.void : stopWindowsProcessTree(child).pipe(Effect.ignore);
