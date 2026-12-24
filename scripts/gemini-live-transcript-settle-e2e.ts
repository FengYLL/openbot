import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  type AgentSummary,
  GEMINI_LIVE_ANSWERED_MARK,
  type GeminiLiveAsk,
  type GeminiLiveEvent,
  type GeminiLiveLine,
  type GeminiLiveSession,
  type QueueDelivery,
} from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { voiceCallEnding } from "@openbot/contracts/voice-call-ending";
import { plugin } from "bun";
import { Effect } from "effect";
import { deliveryPromptInput } from "../src/backend/agent/delivery-content";
import { GeminiLiveVoice, type GeminiLiveVoiceHooks } from "../src/backend/agent/gemini-live-voice";

const OUT = resolve(import.meta.dirname, "../.openbot-build/gemini-live-transcript-settle-e2e");
const GEMINI_LIVE_STORE = resolve(
  import.meta.dirname,
  "../src/renderer/src/features/conversation/stores/gemini-live-conversation-store.ts",
);

let keptNotices = 0;
plugin({
  name: "gemini-live-transcript-settle-shared-ui",
  setup(build) {
    build.module("@openbot/ui", () => ({
      loader: "object",
      exports: {
        toast: { error: () => undefined, info: () => (keptNotices += 1), dismiss: () => undefined },
      },
    }));
  },
});

const agent = {
  id: "gemini-voice-agent",
  name: "Ada",
  title: "",
  description: "",
  notifications: false,
  provider: "codex",
  model: "gpt-5.5",
  reasoningEffort: "low",
  threadId: "gemini-voice-chat",
  workspacePath: "",
  preview: "",
  updatedAt: null,
  avatarSeed: "gemini-voice",
  avatarHue: null,
  avatarUrl: null,
} satisfies AgentSummary;

const checks: { name: string; passed: boolean }[] = [];
function check(name: string, passed: boolean, detail?: unknown): void {
  checks.push({ name, passed });
  process.stdout.write(`${passed ? "PASS" : "FAIL"} ${name}\n`);
  if (!passed) assert.fail(`${name}: ${JSON.stringify(detail)}`);
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
const isObject = (value: Json | undefined): value is { [key: string]: Json } =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const field = (value: Json | undefined, ...path: string[]): Json | undefined =>
  path.reduce<Json | undefined>((at, key) => (isObject(at) ? at[key] : undefined), value);

const tokenBodies: Json[] = [];
function geminiVoice(refuseTurnEnd: boolean, hooks: Partial<GeminiLiveVoiceHooks> = {}): GeminiLiveVoice {
  return new GeminiLiveVoice({
    agent: () => agent,
    requireThread: () => undefined,
    apiKey: () => "gemini-test-key",
    send: () => Effect.succeed("delivery"),
    reply: () => null,
    earlierTurns: () => [],
    answer: () => null,
    turn: () => null,
    emit: () => undefined,
    redact: (text) => text,
    fetch: async (_input, init) => {
      const body: Json = JSON.parse(String(init.body));
      tokenBodies.push(body);
      const tuned = field(body, "bidiGenerateContentSetup", "realtimeInputConfig") !== undefined;
      if (refuseTurnEnd && tuned)
        return Response.json(
          {
            error: {
              code: 400,
              message:
                "Invalid JSON payload received. Unknown name \"realtimeInputConfig\" at 'bidi_generate_content_setup'.",
              status: "INVALID_ARGUMENT",
            },
          },
          { status: 400 },
        );
      return Response.json({ name: `auth_tokens/token-${tokenBodies.length}` });
    },
    ...hooks,
  });
}

const tuned = await Effect.runPromise(geminiVoice(false).start({ agentId: agent.id }));
const tunedSetup: Json = JSON.parse(tuned.setup);
const turnEnd = field(tunedSetup, "setup", "realtimeInputConfig", "automaticActivityDetection");
check(
  "the locked Gemini setup waits longer through a pause before it ends the user's turn",
  field(turnEnd, "endOfSpeechSensitivity") === "END_SENSITIVITY_LOW" &&
    field(turnEnd, "silenceDurationMs") === 1_500 &&
    field(turnEnd, "startOfSpeechSensitivity") === undefined &&
    JSON.stringify(field(tokenBodies[0], "bidiGenerateContentSetup")) === JSON.stringify(field(tunedSetup, "setup")),
  turnEnd,
);

tokenBodies.length = 0;
const refusingVoice = geminiVoice(true);
const fallback = await Effect.runPromise(refusingVoice.start({ agentId: agent.id }));
check(
  "a Google refusal of the turn-end setting starts the call with Google's default instead of failing",
  tokenBodies.length === 2 &&
    field(tokenBodies[1], "bidiGenerateContentSetup", "realtimeInputConfig") === undefined &&
    field(JSON.parse(fallback.setup), "setup", "realtimeInputConfig") === undefined &&
    fallback.token === "auth_tokens/token-2",
  tokenBodies.length,
);
await Effect.runPromise(refusingVoice.start({ agentId: agent.id }));
check(
  "after one refusal the next call asks Google only once",
  tokenBodies.length === 3 && field(tokenBodies[2], "bidiGenerateContentSetup", "realtimeInputConfig") === undefined,
  tokenBodies.length,
);

let now = 0;
let nextTimer = 1;
const timers = new Map<number, { at: number; run: () => void }>();
function advance(ms: number): void {
  const end = now + ms;
  for (;;) {
    const due = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
    if (!due) break;
    timers.delete(due[0]);
    now = due[1].at;
    due[1].run();
  }
  now = end;
}
Object.defineProperty(performance, "now", { value: () => now, configurable: true });
Object.assign(globalThis, {
  setTimeout: (run: () => void, ms = 0) => {
    const id = nextTimer++;
    timers.set(id, { at: now + ms, run });
    return id;
  },
  clearTimeout: (id: number | undefined) => {
    if (id !== undefined) timers.delete(id);
  },
  setInterval: () => nextTimer++,
  clearInterval: () => undefined,
});

class AudioNodeStub {
  readonly gain = { value: 1 };
  connect(): void {}
  disconnect(): void {}
  addEventListener(): void {}
  getFloatTimeDomainData(): void {}
}
class AudioContextStub {
  readonly currentTime = 0;
  readonly sampleRate = 48_000;
  readonly destination = new AudioNodeStub();
  createAnalyser = () => new AudioNodeStub();
  createGain = () => new AudioNodeStub();
  createMediaStreamSource = () => new AudioNodeStub();
  createScriptProcessor = () => new AudioNodeStub();
  createBuffer = (_channels: number, length: number, rate: number) => ({
    duration: length / rate,
    copyToChannel: () => undefined,
  });
  createBufferSource = () => Object.assign(new AudioNodeStub(), { start: () => undefined, stop: () => undefined });
  close = async () => undefined;
}
const track = { enabled: true, stop: () => undefined };
Object.defineProperty(globalThis, "navigator", {
  value: {
    mediaDevices: { getUserMedia: async () => ({ getAudioTracks: () => [track], getTracks: () => [track] }) },
  },
  configurable: true,
});

let socketOpened: (socket: SocketStub) => void = () => undefined;
class SocketStub {
  static readonly OPEN = 1;
  readyState = 0;
  binaryType = "blob";
  readonly sent: string[] = [];
  readonly #listeners = new Map<string, ((event: { data?: string; code?: number; reason?: string }) => void)[]>();
  constructor() {
    queueMicrotask(() => socketOpened(this));
  }
  addEventListener(type: string, listener: (event: { data?: string }) => void): void {
    this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener]);
  }
  removeEventListener(type: string, listener: (event: { data?: string }) => void): void {
    this.#listeners.set(
      type,
      (this.#listeners.get(type) ?? []).filter((entry) => entry !== listener),
    );
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = 3;
  }
  emit(type: string, event: { data?: string; code?: number; reason?: string } = {}): void {
    for (const listener of this.#listeners.get(type) ?? []) listener(event);
  }
  open(): void {
    this.readyState = SocketStub.OPEN;
    this.emit("open");
  }
  receive(message: Json): void {
    this.emit("message", { data: JSON.stringify(message) });
  }
}
Object.assign(globalThis, { AudioContext: AudioContextStub, WebSocket: SocketStub });

const { createRoot } = await import("solid-js");

const asks: GeminiLiveAsk[] = [];
const stops: string[] = [];
const kept: string[] = [];
let conversation: LiveConversation | undefined;
let refuseAsk = false;
let hostAsk: ((input: GeminiLiveAsk) => Promise<void>) | undefined;
let hostEvent: (event: GeminiLiveEvent) => void = () => undefined;
let lastAskArrived: () => void = () => undefined;
let holdAsk: Promise<void> | undefined;
const session: GeminiLiveSession = { sessionId: "gemini-session", token: tuned.token, setup: tuned.setup };
const port = {
  startGeminiLive: async () => session,
  askGeminiLive: async (input: GeminiLiveAsk) => {
    asks.push(input);
    await holdAsk;
    if (refuseAsk) throw new Error("The server is not connected.");
    await hostAsk?.(input);
  },
  stopGeminiLive: async ({ sessionId }: { sessionId: string }) => {
    stops.push(sessionId);
  },
  onGeminiLiveEvent: (listener: (event: GeminiLiveEvent) => void) => {
    hostEvent = listener;
    return () => undefined;
  },
};

let disposeConversation: () => void = () => undefined;
interface LiveConversation {
  phase(): string;
  error(): string | null;
  toggleMute(): void;
  interrupt(): void;
}
interface GeminiLiveStoreModule {
  createGeminiLiveConversation(deps: {
    agentId: string;
    serverId: string;
    agentName: () => string;
    end: () => void;
    keepWords: (words: string) => void;
    port: typeof port;
  }): LiveConversation;
}
function isGeminiLiveStoreModule(value: unknown): value is GeminiLiveStoreModule {
  return isDynamicRecord(value) && typeof value.createGeminiLiveConversation === "function";
}
function geminiLiveStoreModule(value: unknown): GeminiLiveStoreModule {
  assert.ok(isGeminiLiveStoreModule(value), "The Gemini live store has no expected exports.");
  return value;
}
const { createGeminiLiveConversation } = geminiLiveStoreModule(await import(pathToFileURL(GEMINI_LIVE_STORE).href));

let endings = 0;
async function startCall(): Promise<SocketStub> {
  const opened = await new Promise<SocketStub>((resolveSocket) => {
    socketOpened = resolveSocket;
    createRoot((dispose) => {
      conversation = createGeminiLiveConversation({
        agentId: agent.id,
        serverId: "local",
        agentName: () => agent.name,
        end: () => {
          endings += 1;
          dispose();
        },
        keepWords: (words) => kept.push(words),
        port,
      });
      disposeConversation = dispose;
    });
  });
  opened.open();
  opened.receive({ setupComplete: {} });
  return opened;
}
const socket = await startCall();
check(
  "the call sends the turn-end setting to Google",
  field(JSON.parse(socket.sent[0] ?? "null"), "setup", "realtimeInputConfig", "automaticActivityDetection") !==
    undefined,
  socket.sent[0],
);

const heardUser = (ask: GeminiLiveAsk | undefined) =>
  ask?.heard
    .filter((line) => line.role === "user")
    .map((line) => line.text)
    .join(" ");
const toolCall = (id: string, request: string): Json => ({
  toolCall: { functionCalls: [{ id, name: "ask_agent", args: { request } }] },
});
const transcript = (text: string): Json => ({ serverContent: { inputTranscription: { text } } });

socket.receive(transcript("ช่วยเช็ค "));
socket.receive(toolCall("call-1", "check the build"));
socket.receive(transcript("build status แล้วบอกฉันเป็นภาษาไทย"));
check("a tool call waits for the transcript before it sends the request", asks.length === 0, asks);
advance(699);
check("the request waits until the transcript is quiet", asks.length === 0, asks);
advance(1);
check(
  "the transcript that arrives after the tool call stays in the same request",
  asks.length === 1 && asks[0]?.callId === "call-1" && heardUser(asks[0]) === "ช่วยเช็ค build status แล้วบอกฉันเป็นภาษาไทย",
  asks,
);

socket.receive(toolCall("call-2", "keep talking"));
for (let spoken = 0; spoken < 6; spoken += 1) {
  advance(300);
  socket.receive(transcript(`word${spoken} `));
}
advance(199);
check("a long transcript still waits less than 2 s", asks.length === 1, asks.length);
advance(1);
check("the request goes 2 s after the tool call when the transcript does not stop", asks.length === 2, asks.length);

socket.receive(toolCall("call-3", "first question"));
socket.receive(transcript("first question"));
socket.receive(toolCall("call-4", "second question"));
socket.receive(transcript("second question"));
advance(700);
check(
  "each tool call keeps its own transcript",
  asks.length === 4 &&
    asks[2]?.callId === "call-3" &&
    heardUser(asks[2])?.endsWith("first question") === true &&
    asks[3]?.callId === "call-4" &&
    heardUser(asks[3]) === "second question",
  asks.slice(2),
);

const turnComplete: Json = { serverContent: { turnComplete: true } };
const speechStarts: Json = { voiceActivity: { type: "ACTIVITY_START", audioOffset: "1.520s" } };
const speechEnds: Json = { voiceActivity: { type: "ACTIVITY_END", audioOffset: "5.640s" } };
const filler: Json = { serverContent: { outputTranscription: { text: "Let me check." } } };
socket.receive(speechStarts);
socket.receive(transcript("check the build status"));
socket.receive(toolCall("call-5", "check the build status and tell me in Thai"));
socket.receive(turnComplete);
socket.receive(filler);
socket.receive(transcript(" and tell me in Thai"));
socket.receive(speechEnds);
check("the end of Gemini's turn does not cut the wait for the transcript", asks.length === 4, asks.slice(4));
advance(700);
check(
  "words that arrive after Gemini's turn ends stay in one line of their own request",
  asks.length === 5 &&
    asks[4]?.callId === "call-5" &&
    asks[4].heard.filter((line) => line.role === "user").length === 1 &&
    heardUser(asks[4]) === "check the build status and tell me in Thai",
  asks.slice(4),
);

socket.receive(toolCall("call-6", "deploy it"));
socket.receive(turnComplete);
socket.receive(transcript("deploy it"));
advance(200);
socket.receive(speechStarts);
check(
  "new speech sends the waiting request at once",
  asks.length === 6 && asks[5]?.callId === "call-6" && heardUser(asks[5]) === "deploy it",
  asks.slice(5),
);
socket.receive(speechEnds);
socket.receive(transcript("and then run the tests"));
socket.receive(toolCall("call-7", "run the tests"));
socket.receive({ serverContent: { interrupted: true, inputTranscription: { text: "no, stop" } } });
check(
  "new speech stays out of the earlier request, and an interruption sends the waiting request first",
  asks.length === 7 && asks[6]?.callId === "call-7" && heardUser(asks[6]) === "and then run the tests",
  asks.slice(6),
);
advance(2_000);

holdAsk = new Promise((resolveAsk) => {
  lastAskArrived = resolveAsk;
});
socket.receive(toolCall("call-8", "last words"));
socket.receive(transcript("words before the call ends"));
disposeConversation();
await Bun.sleep(0);
check(
  "ending the call sends the waiting request before the call stops",
  asks.length === 8 &&
    asks[7]?.callId === "call-8" &&
    heardUser(asks[7])?.endsWith("words before the call ends") === true &&
    stops.length === 0 &&
    timers.size === 0,
  { asks: asks.slice(7), stops, timers: timers.size },
);
lastAskArrived();
await Bun.sleep(0);
advance(5_000);
check(
  "the call stops after the host has the last request, and the request goes once",
  asks.length === 8 && stops.length === 1 && stops[0] === session.sessionId,
  { asks: asks.length, stops },
);

const endingPhrases = [
  "Bye!",
  "Okay, bye Ada.",
  "Hang up",
  "End the call, please.",
  "That's all, thanks.",
  "Thanks, I'm good.",
  "Tschüss!",
  "Do widzenia",
  "Dobra, na razie",
  "Пока!",
];
const otherPhrases = [
  "Thanks",
  "Thanks for the help.",
  "Say bye to Tom in the chat",
  "Hang up the poster in the plan",
  "Bye the way, check the build",
  "Don't hang up",
  "No thanks, I'm good.",
  "Yes, that's it, thanks.",
  "Ja, bis morgen",
  "Nie, na razie nie",
  "Нет, пока нет",
  "好的，先这样吧",
  "",
];
check(
  "a clear goodbye ends the call",
  endingPhrases.every((phrase) => voiceCallEnding(phrase, agent.name) !== null),
  endingPhrases.filter((phrase) => !voiceCallEnding(phrase, agent.name)),
);
check(
  "thanks alone and a request with a goodbye word do not end the call",
  otherPhrases.every((phrase) => voiceCallEnding(phrase, agent.name) === null),
  otherPhrases.filter((phrase) => voiceCallEnding(phrase, agent.name)),
);

const goodbyeSocket = await startCall();
goodbyeSocket.receive(transcript("thanks for the help"));
goodbyeSocket.receive(turnComplete);
advance(10_000);
check("thanks alone keeps the call and the microphone on", endings === 0 && track.enabled, endings);
goodbyeSocket.receive(transcript("okay, "));
goodbyeSocket.receive(toolCall("call-9", "end the call"));
goodbyeSocket.receive(transcript("bye Ada"));
advance(700);
check(
  "a spoken goodbye is not sent to the agent and turns the microphone off",
  asks.length === 8 && !track.enabled && goodbyeSocket.sent.some((message) => message.includes("call-9")),
  { asks: asks.length, microphone: track.enabled },
);
advance(10_000);
await Bun.sleep(0);
check(
  "the call ends once after the goodbye",
  endings === 1 && stops.length === 2 && timers.size === 0 && goodbyeSocket.readyState === 3,
  { endings, stops, timers: timers.size },
);

track.enabled = true;
const failingSocket = await startCall();
failingSocket.receive(transcript("hang up"));
failingSocket.receive(turnComplete);
failingSocket.emit("close");
await Bun.sleep(0);
check(
  "a connection that closes during the goodbye ends the call without an error",
  endings === 2 && stops.length === 3 && timers.size === 0,
  { endings, stops, timers: timers.size },
);

track.enabled = true;
const continuedSocket = await startCall();
continuedSocket.receive(transcript("bye"));
continuedSocket.receive(toolCall("call-10", "Bye"));
continuedSocket.receive({ voiceActivity: { type: "ACTIVITY_START" } });
check(
  "a goodbye is not sent to the agent when the user continues to speak",
  asks.length === 8 && endings === 2 && continuedSocket.sent.some((message) => message.includes("call-10")),
  { asks: asks.length, endings },
);
continuedSocket.receive(transcript("check the mail"));
continuedSocket.receive(turnComplete);
continuedSocket.receive(toolCall("call-11", "Check the mail"));
continuedSocket.receive(transcript("bye"));
advance(700);
check(
  "a request before the goodbye is sent to the agent",
  asks.length === 9 && asks.at(-1)?.request === "Check the mail" && !track.enabled,
  { asks: asks.length, microphone: track.enabled },
);
advance(10_000);
await Bun.sleep(0);
check("the call ends after the request and the goodbye", endings === 3 && timers.size === 0, {
  endings,
  timers: timers.size,
});

track.enabled = true;
const answeredSocket = await startCall();
const answerCall = (callId: string, text: string) => {
  answeredSocket.receive(toolCall(callId, `request ${callId}`));
  advance(700);
  hostEvent({ type: "answer", sessionId: session.sessionId, callId, success: true, text });
};
const toolResponses = (from: SocketStub): Json[] =>
  from.sent.flatMap((message) => {
    const responses = field(JSON.parse(message), "toolResponse", "functionResponses");
    return Array.isArray(responses) ? responses : [];
  });
answerCall("call-12", "You have two mails.");
answeredSocket.receive({ sessionResumptionUpdate: { newHandle: "resume-1", resumable: true } });
answerCall("call-13", GEMINI_LIVE_ANSWERED_MARK);
answerCall("call-14", "Your table is booked.");
const [spoken, silent] = toolResponses(answeredSocket);
check(
  "Google speaks the agent's answer, and starts no speech for a call that another call answers",
  field(spoken, "response", "result") === "You have two mails." &&
    field(spoken, "scheduling") === undefined &&
    field(silent, "id") === "call-13" &&
    field(silent, "response", "result") === GEMINI_LIVE_ANSWERED_MARK &&
    field(silent, "scheduling") === "SILENT",
  toolResponses(answeredSocket),
);
const endingsBeforeRefusal = endings;
const resumed = new Promise<SocketStub>((resolveSocket) => {
  socketOpened = resolveSocket;
});
answeredSocket.emit("close", {
  code: 1007,
  reason: "Function response scheduling is not supported for this model",
});
const resumedSocket = await resumed;
resumedSocket.open();
resumedSocket.receive({ setupComplete: {} });
hostEvent({ type: "answer", sessionId: session.sessionId, callId: "call-13", success: true, text: "twice" });
check(
  "a Google refusal of a silent result resumes the call and sends the refused result and the answers after it again",
  JSON.stringify(toolResponses(resumedSocket)) ===
    JSON.stringify([
      { id: "call-13", name: "ask_agent", response: { result: GEMINI_LIVE_ANSWERED_MARK } },
      {
        id: "call-14",
        name: "ask_agent",
        response: { result: "Your table is booked.", scheduling: "WHEN_IDLE" },
      },
    ]) &&
    field(JSON.parse(resumedSocket.sent[0] ?? "null"), "setup", "sessionResumption", "handle") === "resume-1" &&
    endings === endingsBeforeRefusal,
  resumedSocket.sent,
);
disposeConversation();
await Bun.sleep(0);
advance(5_000);

const heardAs = (text: string): Json[] => [speechStarts, speechEnds, transcript(text)];
const say = (to: SocketStub, text: string) => {
  for (const message of heardAs(text)) to.receive(message);
};
const voiceSays = (to: SocketStub, text: string) => {
  to.receive({ serverContent: { outputTranscription: { text } } });
  to.receive(turnComplete);
};
const audioEnds = (from: SocketStub) => from.sent.filter((message) => message.includes("audioStreamEnd")).length;
async function keptBy(run: (call: SocketStub) => void | Promise<void>): Promise<string[]> {
  kept.length = 0;
  asks.length = 0;
  track.enabled = true;
  const call = await startCall();
  await run(call);
  await Bun.sleep(0);
  const words = [...kept];
  disposeConversation();
  await Bun.sleep(0);
  advance(5_000);
  assert.deepEqual(kept, words, "The end of a dropped call keeps no words twice.");
  return words;
}
const longTask = ["First rename the report.", "Then move it to the archive.", "After that write to Tom."];

const noticesBefore = keptNotices;
const wordsAtEnd = await keptBy((call) => {
  for (const part of longTask) say(call, part);
  disposeConversation();
});
check(
  "ending the call puts the words that the agent did not get in the message box, with a notice",
  wordsAtEnd.join() === longTask.join(" ") && asks.length === 0 && keptNotices === noticesBefore + 1,
  { wordsAtEnd, keptNotices },
);

const veryLong = Array.from({ length: 60 }, (_, part) => `part ${part} ${"word ".repeat(200)}`.trim());
const longWords = await keptBy((call) => {
  for (const part of veryLong) say(call, part);
  disposeConversation();
});
check("a very long request is kept complete", longWords.join() === veryLong.join(" "), longWords.join().length);

let endedBar: { phase: string | undefined; error: string | null | undefined } | undefined;
const wordsAtDrop = await keptBy(async (call) => {
  say(call, "Water the plants.");
  call.emit("close", { code: 1008, reason: "session not found" });
  await Bun.sleep(0);
  endedBar = { phase: conversation?.phase(), error: conversation?.error() };
});
check(
  "a dropped connection keeps the words once, and the voice bar says that the call ended",
  wordsAtDrop.join() === "Water the plants." &&
    endedBar?.phase === "ended" &&
    endedBar.error?.includes("message box") === true,
  { wordsAtDrop, endedBar },
);

let restarted: { phase: string | undefined; error: string | null | undefined } | undefined;
const wordsAfterRestart = await keptBy(async (call) => {
  call.emit("close", { code: 1008, reason: "" });
  await Bun.sleep(0);
  const emptyDrop = conversation?.error();
  const next = new Promise<SocketStub>((resolveSocket) => {
    socketOpened = resolveSocket;
  });
  conversation?.toggleMute();
  const again = await next;
  again.open();
  again.receive({ setupComplete: {} });
  await Bun.sleep(0);
  restarted = { phase: conversation?.phase(), error: conversation?.error() };
  assert.ok(emptyDrop && !emptyDrop.includes("message box"), String(emptyDrop));
});
check(
  "a drop with no words left says only that the call ended, and a restart clears it",
  wordsAfterRestart.length === 0 && restarted?.phase === "listening" && restarted.error === null,
  { wordsAfterRestart, restarted },
);

const wordsAtHostEnd = await keptBy((call) => {
  say(call, "Feed the cat.");
  call.receive(toolCall("call-20", "Feed the cat."));
  hostEvent({ type: "ended", sessionId: session.sessionId, error: null });
});
check(
  "a request that waits when the host ends the session is kept",
  wordsAtHostEnd.join() === "Feed the cat." && asks.length === 0,
  { wordsAtHostEnd, asks },
);

const wordsAfterResume = await keptBy(async (call) => {
  call.receive({ sessionResumptionUpdate: { newHandle: "resume-2", resumable: true } });
  say(call, "Before the reconnect.");
  const next = new Promise<SocketStub>((resolveSocket) => {
    socketOpened = resolveSocket;
  });
  call.emit("close", { code: 1011, reason: "" });
  const again = await next;
  again.open();
  again.receive({ setupComplete: {} });
  say(again, "After it.");
  disposeConversation();
});
check("a reconnect keeps the words", wordsAfterResume.join() === "Before the reconnect. After it.", wordsAfterResume);

let lateCall: SocketStub | undefined;
const lateWords = await keptBy((call) => {
  lateCall = call;
  say(call, "Buy milk.");
  call.receive(speechStarts);
  disposeConversation();
  assert.ok(!call.readyState || call.readyState === SocketStub.OPEN);
  advance(500);
  call.receive(speechEnds);
  call.receive(transcript("And also bread."));
  advance(700);
});
check(
  "the end of the call waits shortly for the last sentence",
  lateWords.join("|") === "Buy milk.|And also bread." &&
    lateCall?.readyState === 3 &&
    lateCall !== undefined &&
    audioEnds(lateCall) === 1,
  { lateWords, state: lateCall?.readyState },
);

let silentCall: SocketStub | undefined;
const silentWords = await keptBy((call) => {
  silentCall = call;
  call.receive(speechStarts);
  disposeConversation();
  advance(2_000);
});
check(
  "the wait for the last sentence ends after 2 s",
  silentWords.length === 0 && silentCall?.readyState === 3 && timers.size === 0,
  { silentWords, state: silentCall?.readyState, timers: timers.size },
);

const sentWords = await keptBy(async (call) => {
  say(call, "Check the calendar.");
  call.receive(toolCall("call-21", "Check the calendar."));
  advance(700);
  await Bun.sleep(0);
  call.receive(transcript("Check the calendar."));
  call.receive(turnComplete);
  disposeConversation();
});
const rewordedWords = await keptBy(async (call) => {
  call.receive(transcript("uh check the, the calendar please"));
  call.receive(toolCall("call-26", "Check my calendar."));
  advance(700);
  await Bun.sleep(0);
  disposeConversation();
});
check(
  "a request that the agent got is not kept, also with a late transcript or other words",
  sentWords.length === 0 && rewordedWords.length === 0 && asks.length === 1,
  { sentWords, rewordedWords, asks: asks.length },
);

refuseAsk = true;
const refusedWords = await keptBy(async (call) => {
  say(call, "Call the bank.");
  call.receive(toolCall("call-22", "Call the bank."));
  disposeConversation();
  await Bun.sleep(0);
});
refuseAsk = false;
check("a last request that the host refuses is kept", refusedWords.join() === "Call the bank.", refusedWords);

const task = "Rename the report and move it to the archive.";
const voiceLines = [
  "Okay.",
  "Okay, go ahead, I'm listening.",
  "Got it, please continue.",
  "Sure, I'll pass that on to Ada.",
  "好的，请继续说。",
  "はい、続けてください。",
  "Dobrze, słucham dalej, mów.",
];
const afterVoiceLines: string[] = [];
for (const line of voiceLines)
  for (const end of ["button", "drop"]) {
    const words = await keptBy((call) => {
      say(call, task);
      voiceSays(call, line);
      say(call, "After that write to Tom.");
      if (end === "button") disposeConversation();
      else call.emit("close", { code: 1008, reason: "" });
    });
    afterVoiceLines.push(words.join("|"));
  }
check(
  "no line of the voice drops words that the agent did not get",
  afterVoiceLines.length === 14 && afterVoiceLines.every((words) => words === `${task} After that write to Tom.`),
  afterVoiceLines,
);

const interruptedWords = await keptBy((call) => {
  say(call, "First rename the report.");
  call.receive({
    serverContent: {
      modelTurn: { parts: [{ inlineData: { data: "AAAAAAAA" } }] },
      outputTranscription: { text: "Sure, I will do" },
    },
  });
  assert.equal(conversation?.phase(), "speaking");
  conversation?.interrupt();
  call.receive({ serverContent: { outputTranscription: { text: " that." } } });
  call.receive(turnComplete);
  say(call, "Then send it.");
  voiceSays(call, "Sure, I will do that too.");
  call.receive(speechStarts);
  call.receive({ serverContent: { interrupted: true } });
  call.receive(turnComplete);
  call.receive(speechEnds);
  call.receive(transcript("And call Ann."));
  disposeConversation();
});
check(
  "the Interrupt button and an interruption by speech drop no words",
  interruptedWords.join() === "First rename the report. Then send it. And call Ann.",
  interruptedWords,
);

const overlappedWords = await keptBy(async (call) => {
  say(call, "First rename the report.");
  call.receive(speechStarts);
  call.receive(toolCall("call-23", "Rename the report."));
  advance(2_000);
  await Bun.sleep(0);
  call.receive(speechEnds);
  call.receive(transcript("Then move it to the archive."));
  disposeConversation();
});
check(
  "a sentence that the user says while Gemini hands over the one before is kept",
  overlappedWords.join() === "Then move it to the archive." && asks.length === 1,
  { overlappedWords, asks },
);

const refusedEarlierWords = await keptBy(async (call) => {
  refuseAsk = true;
  say(call, "Call the bank.");
  call.receive(toolCall("call-24", "Call the bank."));
  advance(700);
  await Bun.sleep(0);
  refuseAsk = false;
  say(call, "Check my mail.");
  call.receive(toolCall("call-25", "Check my mail."));
  advance(700);
  await Bun.sleep(0);
  disposeConversation();
});
check(
  "a refused request is kept, also when a later request reaches the agent",
  refusedEarlierWords.join() === "Call the bank." && asks.length === 2,
  { refusedEarlierWords, asks: asks.length },
);

const retriedWords = await keptBy(async (call) => {
  for (const [callId, refused] of [
    ["call-26", true],
    ["call-27", true],
    ["call-28", false],
  ] as const) {
    refuseAsk = refused;
    if (refused) say(call, "Call the bank.");
    call.receive(toolCall(callId, "Please call the bank now."));
    advance(700);
    await Bun.sleep(0);
  }
  disposeConversation();
});
check(
  "a refused request that reaches the agent on a retry is not kept",
  retriedWords.length === 0 && asks.length === 3,
  { retriedWords, asks: asks.length },
);

const shortAnswers = await keptBy((call) => {
  say(call, "Send it now.");
  voiceSays(call, "Should I also send it to Tom?");
  say(call, "No.");
  call.receive(toolCall("call-30", "No."));
  hostEvent({ type: "ended", sessionId: session.sessionId, error: null });
});
check(
  "a short answer is kept, also when an earlier word has the same letters",
  shortAnswers.join() === "Send it now. No.",
  shortAnswers,
);

const requestWithoutTranscript = await keptBy(async (call) => {
  say(call, "First rename the report.");
  voiceSays(call, "Okay.");
  call.receive(speechStarts);
  call.receive(speechEnds);
  call.receive(toolCall("call-29", "Then send it to Tom."));
  hostEvent({ type: "ended", sessionId: session.sessionId, error: null });
});
check(
  "a request with no transcript yet is kept when the host ends the session",
  requestWithoutTranscript.join() === "First rename the report. Then send it to Tom.",
  requestWithoutTranscript,
);

const endingsBeforeButton = endings;
const wordsAfterCutGoodbye = await keptBy(async (call) => {
  say(call, "Rename the report.");
  voiceSays(call, "Okay.");
  say(call, "Bye!");
  call.receive({
    serverContent: {
      modelTurn: { parts: [{ inlineData: { data: "AAAAAAAA" } }] },
      outputTranscription: { text: "Goodbye, and have a great" },
    },
  });
  conversation?.interrupt();
  call.receive(turnComplete);
  advance(10_000);
  await Bun.sleep(0);
});
check(
  "the Interrupt button during the voice's goodbye still ends the call and drops no words",
  endings === endingsBeforeButton + 1 && wordsAfterCutGoodbye.join() === "Rename the report.",
  { endings, endingsBeforeButton, wordsAfterCutGoodbye },
);

const spokenErrors: string[] = [];
const signedOutHost = geminiVoice(false, {
  send: () => Effect.fail({ cause: new Error("Sign in to Codex.") }),
  emit: (event) => {
    if (event.type === "answer") spokenErrors.push(event.text);
    hostEvent({ ...event, sessionId: session.sessionId });
  },
});
const hostSession = await Effect.runPromise(signedOutHost.start({ agentId: agent.id }));
const undeliveredWords: string[] = [];
for (const endsAtOnce of [false, true]) {
  const words = await keptBy(async (call) => {
    hostAsk = (input) =>
      Effect.runPromise(
        signedOutHost
          .ask({ ...input, callId: `${input.callId}-${endsAtOnce}`, sessionId: hostSession.sessionId })
          .pipe(Effect.mapError((failure) => failure.cause)),
      );
    say(call, "Call the bank.");
    call.receive(toolCall("call-31", "Call the bank."));
    if (!endsAtOnce) advance(700);
    if (!endsAtOnce) await Bun.sleep(5);
    disposeConversation();
    await Bun.sleep(5);
  });
  hostAsk = undefined;
  undeliveredWords.push(words.join("|"));
}
check(
  "a request that the host cannot give to the agent is kept, and the voice still gets the reason",
  undeliveredWords.length === 2 &&
    undeliveredWords.every((words) => words === "Call the bank.") &&
    spokenErrors.length === 2 &&
    spokenErrors.every((text) => text === "Sign in to Codex."),
  { undeliveredWords, spokenErrors },
);

let failSend: () => void = () => undefined;
const slowHost = geminiVoice(false, {
  send: () =>
    Effect.callback<never, { cause: unknown }>((resume) => {
      failSend = () => resume(Effect.fail({ cause: new Error("Sign in to Codex.") }));
    }),
  emit: (event) => hostEvent({ ...event, sessionId: session.sessionId }),
});
const slowSession = await Effect.runPromise(slowHost.start({ agentId: agent.id }));
const repeatedThenFailedWords = await keptBy(async (call) => {
  hostAsk = (input) =>
    Effect.runPromise(
      slowHost.ask({ ...input, sessionId: slowSession.sessionId }).pipe(Effect.mapError((failure) => failure.cause)),
    );
  say(call, "Call the bank.");
  for (const callId of ["call-39", "call-40"]) {
    call.receive(toolCall(callId, "Call the bank."));
    advance(700);
    await Bun.sleep(5);
  }
  failSend();
  await Bun.sleep(5);
  disposeConversation();
});
hostAsk = undefined;
check(
  "a request that Gemini repeats while the host still sends it is kept when the send fails",
  repeatedThenFailedWords.join() === "Call the bank." && asks.length === 2,
  { repeatedThenFailedWords, asks: asks.length },
);

const failedTurnWords = await keptBy(async (call) => {
  say(call, "Call the bank.");
  call.receive(toolCall("call-32", "Call the bank."));
  advance(700);
  await Bun.sleep(0);
  hostEvent({ type: "answer", sessionId: session.sessionId, callId: "call-32", success: false, text: "It stopped." });
  disposeConversation();
});
check("a request in the chat whose turn failed is not kept", failedTurnWords.length === 0, failedTurnWords);

const speech = (sentences: number) =>
  Array.from({ length: sentences }, (_, at) => `Step ${at} moves file number ${at} to the archive.`).join(" ");
async function longSpeech(text: string): Promise<{ kept: string; prompt: string; lines: readonly GeminiLiveLine[] }> {
  const words = await keptBy(async (call) => {
    say(call, text);
    voiceSays(call, "Okay.");
    say(call, "Start now.");
    call.receive(toolCall("call-33", "Start now."));
    advance(700);
    await Bun.sleep(0);
    disposeConversation();
  });
  const [ask] = asks;
  assert.ok(ask, "The request reaches the host.");
  const delivery: QueueDelivery = {
    id: "delivery",
    messageId: "message",
    recipientAgentId: agent.id,
    sender: { kind: "user" },
    text: ask.heard.flatMap((line) => (line.role === "user" ? [line.text] : [])).join("\n"),
    attachments: [],
    replyToMessageId: null,
    status: "queued",
    position: null,
    turnId: null,
    error: null,
    createdAt: "2026-12-24T00:00:00.000Z",
  };
  const prompt = deliveryPromptInput(
    { delivery, managedAttachments: [] },
    {
      agentNames: new Map(),
      snapshot: { agentId: agent.id, threadId: null, activeTurnId: null, revision: 0, messages: [] },
      routineRun: null,
      liveVoice: { shown: delivery.text, request: ask.request, heard: ask.heard },
    },
  ).flatMap((item) => (item.type === "text" ? [item.text] : []));
  return { kept: words.join("|"), prompt: prompt.join("\n"), lines: ask.heard };
}
const minutes = speech(75);
const longCall = await longSpeech(minutes);
const tooLong = speech(150);
const tooLongCall = await longSpeech(tooLong);
check(
  "the agent reads each sentence of a long speech, and a speech over the limit of its prompt is kept",
  minutes.length > 3_000 &&
    longCall.kept === "" &&
    minutes.split(/(?<=\.) /u).every((sentence) => longCall.prompt.includes(sentence)) &&
    longCall.lines.every((line) => /[.]$/u.test(line.text)) &&
    tooLong.length > 6_000 &&
    tooLongCall.kept === tooLong,
  {
    kept: longCall.kept.length,
    lines: longCall.lines.map((line) => line.text.length),
    tooLong: tooLongCall.kept.length,
  },
);

const manyLines = Array.from({ length: 30 }, (_, line) => `Task number ${line} here.`);
const manyLineWords = await keptBy(async (call) => {
  for (const line of manyLines) {
    say(call, line);
    voiceSays(call, "Okay.");
  }
  say(call, "Start now.");
  call.receive(toolCall("call-34", "Start now."));
  advance(700);
  await Bun.sleep(0);
  disposeConversation();
});
const sentLines = asks[0]?.heard ?? [];
check(
  "lines over the limit of the host are kept",
  sentLines.length === 20 &&
    manyLines.every((line) => manyLineWords.join().includes(line) !== sentLines.some((sent) => sent.text === line)),
  { sentLines: sentLines.length, manyLineWords },
);

const repeatedWords: string[] = [];
for (const [request, next] of [
  ["Run the tests.", "Run the tests."],
  ["Rename the report and send it to Tom.", "Send it to Tom."],
]) {
  const words = await keptBy(async (call) => {
    call.receive(transcript(request ?? ""));
    call.receive(toolCall("call-35", request ?? ""));
    advance(700);
    await Bun.sleep(0);
    hostEvent({ type: "answer", sessionId: session.sessionId, callId: "call-35", success: true, text: "Done." });
    voiceSays(call, "Done.");
    call.receive(transcript(next ?? ""));
    voiceSays(call, "Sure, I will do that.");
    disposeConversation();
  });
  repeatedWords.push(words.join("|"));
}
check(
  "with no speech events, a new request with words of an answered request is kept",
  repeatedWords.join("|") === "Run the tests.|Send it to Tom.",
  repeatedWords,
);

const joinedWords = await keptBy(async (call) => {
  say(call, "Check my mail.");
  call.receive(toolCall("call-36", "Check my mail."));
  advance(700);
  await Bun.sleep(0);
  say(call, "And call Ann.");
  voiceSays(call, "Okay.");
  call.receive(toolCall("call-37", "Check my mail."));
  advance(700);
  await Bun.sleep(0);
  disposeConversation();
});
const lateWordsOfRequest = await keptBy(async (call) => {
  call.receive(speechStarts);
  call.receive(speechEnds);
  call.receive(toolCall("call-38", "Rename the report."));
  advance(2_000);
  await Bun.sleep(0);
  disposeConversation();
  call.receive(transcript("Rename the report and move it to the archive."));
  advance(700);
});
check(
  "words that a repeated hand-off or a short request leaves out are kept",
  joinedWords.join() === "And call Ann." &&
    lateWordsOfRequest.join() === "Rename the report and move it to the archive.",
  { joinedWords, lateWordsOfRequest },
);

const goodbyeWords = await keptBy((call) => {
  say(call, "Bye!");
  call.receive(speechStarts);
  call.receive(speechEnds);
  call.receive(transcript("..."));
  disposeConversation();
});
check("a goodbye and a line with no words are not kept", goodbyeWords.length === 0, goodbyeWords);
const wordsBeforeGoodbye = await keptBy(async (call) => {
  say(call, "Rename the report.");
  voiceSays(call, "Okay.");
  say(call, "Bye!");
  voiceSays(call, "Goodbye, and have a great day!");
  advance(10_000);
  await Bun.sleep(0);
});
check(
  "the voice's goodbye does not drop words",
  wordsBeforeGoodbye.join() === "Rename the report.",
  wordsBeforeGoodbye,
);

await mkdir(OUT, { recursive: true });
await writeFile(join(OUT, "report.json"), `${JSON.stringify({ checks, asks }, null, 2)}\n`);
process.stdout.write(
  `Gemini live transcript settle E2E passed: ${checks.length} checks. Report: ${join(OUT, "report.json")}\n`,
);
