import {
  GEMINI_LIVE_ANSWERED_MARK,
  type GeminiLiveEvent,
  type GeminiLiveLine,
  type OpenBotDesktopApi,
} from "@openbot/contracts/ipc";
import { type GoodbyeWait, voiceCallEnding, waitForGoodbye } from "@openbot/contracts/voice-call-ending";
import { toast } from "@openbot/ui";
import type { VoicePhase } from "@openbot/ui/features/conversation/VoicePill";
import { currentText } from "@openbot/ui/text";
import { Option, Schema } from "effect";
import { createStore, onCleanup } from "solid-js";
import { voiceCaptureError } from "../voice-status";
import { createTalkControl } from "../voice-talk-mode";
import {
  LEVEL_INTERVAL_MS,
  type LiveConversationDeps,
  type LiveState,
  type LiveStep,
  loudness,
  quietLevels,
} from "./live-voice-levels";

const GEMINI_LIVE_URL =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained";
const INPUT_RATE = 16_000;
const OUTPUT_RATE = 24_000;
const CAPTURE_FRAMES = 4_096;
const ASK_TOOL = "ask_agent";
const HEARD_LIMIT = 40;
const HEARD_LINE_LIMIT = 4_000;
const SENT_LINE_LIMIT = 20;
const SPOKEN_LINE_LIMIT = 980;
const PROMPT_LINE_LIMIT = 1_000;
const PROMPT_CALL_LIMIT = 4_000;
const PROMPT_SPEAKERS = { user: "User: ", assistant: "Voice assistant: " } as const;
const REQUEST_LIMIT = 20_000;
const RECONNECT_LIMIT = 3;
const TRANSCRIPT_QUIET_MS = 700;
const TRANSCRIPT_WAIT_MS = 2_000;
const GOODBYE_RESULT = "The user ended the call. Say only a short goodbye in the user's language.";
const REFUSED_CLOSE_CODES: ReadonlySet<number> = new Set([1007, 1008]);
const SCHEDULING_REFUSAL = /\bscheduling\b/i;

export type GeminiLivePort = Pick<
  OpenBotDesktopApi["voice"],
  "startGeminiLive" | "askGeminiLive" | "stopGeminiLive" | "onGeminiLiveEvent"
>;

function geminiLivePort(): GeminiLivePort {
  return window.openbot.voice;
}

interface SettlingAsk {
  readonly callId: string;
  readonly request: string;
  readonly calledAt: number;
  timer: ReturnType<typeof setTimeout> | undefined;
}

interface LastCall {
  readonly callId: string;
  readonly carried: string;
}

interface RefusedAsk {
  readonly request: string;
  readonly words: readonly string[];
  readonly lines: readonly GeminiLiveLine[];
}

interface ToolAnswer {
  readonly id: string;
  readonly name: string;
  readonly response: Readonly<Record<string, string>>;
  readonly silent?: boolean;
}

function downsampled(input: Float32Array, rate: number): Int16Array<ArrayBuffer> {
  const ratio = rate / INPUT_RATE;
  const output = new Int16Array(Math.floor(input.length / ratio));
  for (let index = 0; index < output.length; index += 1) {
    const start = Math.floor(index * ratio);
    const end = Math.min(input.length, Math.floor((index + 1) * ratio));
    let sum = 0;
    for (let at = start; at < end; at += 1) sum += input[at] ?? 0;
    const sample = end > start ? sum / (end - start) : (input[start] ?? 0);
    output[index] = Math.round(Math.max(-1, Math.min(1, sample)) * 0x7fff);
  }
  return output;
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(binary);
}

function pcmSamples(data: string): Float32Array<ArrayBuffer> {
  const binary = atob(data);
  const samples = new Float32Array(Math.floor(binary.length / 2));
  for (let index = 0; index < samples.length; index += 1) {
    const value = binary.charCodeAt(index * 2) | (binary.charCodeAt(index * 2 + 1) << 8);
    samples[index] = (value >= 0x8000 ? value - 0x10000 : value) / 0x8000;
  }
  return samples;
}

const Transcription = Schema.Struct({ text: Schema.optionalKey(Schema.String) });
const ServerContent = Schema.Struct({
  modelTurn: Schema.optionalKey(
    Schema.Struct({
      parts: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({ inlineData: Schema.optionalKey(Schema.Struct({ data: Schema.optionalKey(Schema.String) })) }),
        ),
      ),
    }),
  ),
  inputTranscription: Schema.optionalKey(Transcription),
  outputTranscription: Schema.optionalKey(Transcription),
  interrupted: Schema.optionalKey(Schema.Boolean),
  turnComplete: Schema.optionalKey(Schema.Boolean),
});
const FunctionCall = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  args: Schema.optionalKey(Schema.Struct({ request: Schema.optionalKey(Schema.Unknown) })),
});
const ServerMessage = Schema.Struct({
  setupComplete: Schema.optionalKey(Schema.Unknown),
  sessionResumptionUpdate: Schema.optionalKey(
    Schema.Struct({
      newHandle: Schema.optionalKey(Schema.NullOr(Schema.String)),
      resumable: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  toolCall: Schema.optionalKey(Schema.Struct({ functionCalls: Schema.optionalKey(Schema.Array(FunctionCall)) })),
  serverContent: Schema.optionalKey(ServerContent),
  voiceActivity: Schema.optionalKey(Schema.Struct({ type: Schema.optionalKey(Schema.String) })),
});
const decodeServerMessage = Schema.decodeUnknownOption(Schema.fromJsonString(ServerMessage));

function serverMessage(data: unknown): typeof ServerMessage.Type | null {
  const raw = typeof data === "string" ? data : data instanceof ArrayBuffer ? new TextDecoder().decode(data) : null;
  return raw === null ? null : Option.getOrNull(decodeServerMessage(raw));
}

type GeminiServerContent = typeof ServerContent.Type;
type GeminiFunctionCall = typeof FunctionCall.Type;

const comparableWords = (text: string) =>
  text
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

function speechPartLength(text: string): number {
  const part = text.slice(0, SPOKEN_LINE_LIMIT);
  const sentences = /^.*(?:[.!?](?=\s)|[。！？])/su.exec(part)?.[0].length;
  const words = part.lastIndexOf(" ");
  return sentences ?? (words > 0 ? words : SPOKEN_LINE_LIMIT);
}

function heardLines(role: GeminiLiveLine["role"], text: string): GeminiLiveLine[] {
  const lines: GeminiLiveLine[] = [];
  let rest = text.trim();
  while (role === "user" && rest.length > SPOKEN_LINE_LIMIT) {
    const end = speechPartLength(rest);
    lines.push({ role, text: rest.slice(0, end) });
    rest = rest.slice(end).trim();
  }
  if (rest) lines.push({ role, text: rest.slice(0, HEARD_LINE_LIMIT) });
  return lines;
}

function wordsInPrompt(lines: readonly GeminiLiveLine[]): string[] {
  const said: string[] = [];
  let length = 0;
  for (const [index, line] of lines.toReversed().entries()) {
    length += Math.min(PROMPT_SPEAKERS[line.role].length + line.text.length, PROMPT_LINE_LIMIT) + 1;
    if (length > PROMPT_CALL_LIMIT && index > 0) break;
    if (line.role === "user") said.unshift(line.text);
  }
  return said;
}

const sameWords = (one: string, other: string) => comparableWords(one) === comparableWords(other);
const includesWords = (request: string, said: string) =>
  ` ${comparableWords(request)} `.includes(` ${comparableWords(said)} `);

function withResumption(setup: string, handle: string | null): string {
  if (!handle) return setup;
  return JSON.stringify(
    JSON.parse(setup, (key: string, value: unknown) => (key === "sessionResumption" ? { handle } : value)),
  );
}

export function createGeminiLiveConversation(
  deps: LiveConversationDeps & { keepWords: (words: string) => void; port?: GeminiLivePort },
) {
  const port = deps.port ?? geminiLivePort();
  const [state, setState] = createStore<LiveState & { ended: boolean }>({
    step: "starting",
    muted: false,
    error: null,
    levels: quietLevels(),
    ended: false,
  });
  let disposed = false;
  let failed = false;
  let starting = false;
  let sessionId: string | null = null;
  let token = "";
  let setup = "";
  let resumeHandle: string | null = null;
  let reconnects = 0;
  let socket: WebSocket | null = null;
  let ready = false;
  const endedEarly = new Map<string, string | null>();
  let microphone: MediaStream | undefined;
  let context: AudioContext | undefined;
  let capture: ScriptProcessorNode | undefined;
  let captureSource: MediaStreamAudioSourceNode | undefined;
  let captureSink: GainNode | undefined;
  let output: GainNode | undefined;
  let microphoneMeter: AnalyserNode | undefined;
  let replyMeter: AnalyserNode | undefined;
  let meterTimer: ReturnType<typeof setInterval> | undefined;
  const playing = new Set<AudioBufferSourceNode>();
  let playAt = 0;
  let turnDone = true;
  let silenced = false;
  const asking = new Map<string, string>();
  const answered = new Set<string>();
  const heldResponses: ToolAnswer[] = [];
  let answersSinceSilent: ToolAnswer[] = [];
  let silentRefused = false;
  let heard: GeminiLiveLine[] = [];
  let userLine = "";
  let assistantLine = "";
  let heardAt = 0;
  let unsentWords: string[] = [];
  let refusedAsks: RefusedAsk[] = [];
  let lastCall: LastCall | null = null;
  let spokeSinceRequest = false;
  let reportsSpeech = false;
  let hearing = false;
  let transcriptDue = false;
  let keptWords = false;
  let settling: SettlingAsk | null = null;
  let step: LiveStep = "starting";
  let muted = false;
  let interruptedTurn = false;
  let ending: GoodbyeWait | null = null;

  function setStep(next: LiveStep): void {
    step = next;
    setState((draft) => {
      draft.step = next;
    });
  }

  function settledStep(): LiveStep {
    return asking.size > 0 ? "thinking" : "listening";
  }

  const endedToastId = `gemini-live-ended-${deps.serverId}-${deps.agentId}`;
  const keptToastId = `gemini-live-kept-${crypto.randomUUID()}`;

  function showCallEnded(): void {
    const { t } = currentText();
    setState((draft) => {
      draft.ended = true;
      draft.error = t(keptWords ? "conversation.voice.endedWordsKept" : "conversation.voice.ended");
    });
  }

  function keepWords(lines: readonly string[]): boolean {
    const words = lines.filter((line) => /[\p{L}\p{N}]/u.test(line) && !isGoodbye(line)).join(" ");
    if (!words) return false;
    deps.keepWords(words);
    if (disposed || !failed) {
      toast.info(currentText().t("conversation.voice.wordsKept"), { id: keptToastId });
      return true;
    }
    keptWords = true;
    showCallEnded();
    return true;
  }

  function wasSent(text: string): boolean {
    return lastCall !== null && !spokeSinceRequest && includesWords(lastCall.carried, text);
  }

  function fail(message: string | null): void {
    failed = true;
    release();
    setStep("listening");
    muted = true;
    setState((draft) => {
      draft.muted = true;
      draft.error = message;
      draft.levels = quietLevels();
    });
  }

  function failEnded(error: string | null): void {
    if (ending) {
      deps.end();
      return;
    }
    const { t, errorMessage } = currentText();
    fail(null);
    showCallEnded();
    toast.error(
      error ? errorMessage(new Error(error), t("error.voice.live.disconnected")) : t("error.voice.live.disconnected"),
      { id: endedToastId },
    );
  }

  const stopEvents = port.onGeminiLiveEvent((event: GeminiLiveEvent) => {
    if (disposed) return;
    if (event.sessionId !== sessionId) {
      if (event.type === "ended" && starting) endedEarly.set(event.sessionId, event.error);
      return;
    }
    if (event.type === "ended") {
      sessionId = null;
      failEnded(event.error);
      return;
    }
    if (event.success && event.text !== GEMINI_LIVE_ANSWERED_MARK) answered.add(event.callId);
    if (!reportsSpeech && lastCall?.callId === event.callId) lastCall = null;
    if (!asking.delete(event.callId)) return;
    respond(
      event.text === GEMINI_LIVE_ANSWERED_MARK
        ? { id: event.callId, name: ASK_TOOL, response: { result: event.text }, silent: true }
        : { id: event.callId, name: ASK_TOOL, response: { result: event.text, scheduling: "WHEN_IDLE" } },
    );
    if (asking.size === 0 && step === "thinking") setStep("listening");
  });

  function send(message: unknown): void {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  }

  function respond(answer: ToolAnswer): void {
    if (ready && socket?.readyState === WebSocket.OPEN) sendAnswers([answer]);
    else heldResponses.push(answer);
  }

  function sendHeldResponses(): void {
    const answers = heldResponses.splice(0);
    if (answers.length > 0) sendAnswers(answers);
  }

  function sendAnswers(answers: readonly ToolAnswer[]): void {
    const functionResponses = answers.map(({ silent, ...answer }) =>
      silent && !silentRefused ? { ...answer, scheduling: "SILENT" } : answer,
    );
    if (answersSinceSilent.length > 0 || answers.some((answer) => answer.silent)) answersSinceSilent.push(...answers);
    send({ toolResponse: { functionResponses } });
  }

  function resendAfterSchedulingRefusal(event: CloseEvent): boolean {
    if (silentRefused || answersSinceSilent.length === 0 || !SCHEDULING_REFUSAL.test(event.reason)) return false;
    silentRefused = true;
    heldResponses.unshift(...answersSinceSilent);
    return true;
  }

  function flushLines(): void {
    const said = userLine.trim();
    if (said && !wasSent(said)) unsentWords.push(said);
    heard.push(...heardLines("user", userLine), ...heardLines("assistant", assistantLine));
    userLine = "";
    assistantLine = "";
    if (heard.length > HEARD_LIMIT) heard = heard.slice(-HEARD_LIMIT);
  }

  function settleTranscript(pending: SettlingAsk): void {
    clearTimeout(pending.timer);
    const quietFrom = Math.max(heardAt, pending.calledAt);
    const sendAt = Math.min(quietFrom + TRANSCRIPT_QUIET_MS, pending.calledAt + TRANSCRIPT_WAIT_MS);
    const wait = sendAt - performance.now();
    if (wait <= 0) {
      endOrSendSettled();
      return;
    }
    pending.timer = setTimeout(endOrSendSettled, wait);
  }

  function endOrSendSettled(): void {
    const pending = settling;
    if (!pending) return;
    const said = userLine.trim() || pending.request;
    void sendSettled();
    endWhenAsked(said);
  }

  function isGoodbye(said: string): boolean {
    return voiceCallEnding(said, deps.agentName()) !== null;
  }

  function endWhenAsked(said: string): void {
    if (disposed || failed || ending || !isGoodbye(said)) return;
    ending = waitForGoodbye(deps.end, step === "speaking");
    updateMicrophone();
    if (ready) send({ realtimeInput: { audioStreamEnd: true } });
  }

  function updateMicrophone(): void {
    for (const track of microphone?.getAudioTracks() ?? []) track.enabled = !muted && !ending;
  }

  function replyPlayed(): void {
    if (step === "speaking") setStep(settledStep());
    ending?.replyDone();
  }

  function sendSettled(): Promise<void> | undefined {
    const pending = settling;
    if (!pending) return;
    clearTimeout(pending.timer);
    settling = null;
    if (!isGoodbye(pending.request) || (userLine.trim() && !isGoodbye(userLine)))
      return ask(pending.callId, pending.request);
    asking.delete(pending.callId);
    flushLines();
    lastCall = null;
    respond({ id: pending.callId, name: ASK_TOOL, response: { result: GOODBYE_RESULT, scheduling: "WHEN_IDLE" } });
  }

  function hold(callId: string, request: string): void {
    void sendSettled();
    if (!userLine.trim()) flushLines();
    asking.set(callId, request);
    if (step !== "speaking") setStep("thinking");
    lastCall = { callId, carried: request };
    spokeSinceRequest = hearing;
    settling = { callId, request, calledAt: performance.now(), timer: undefined };
    settleTranscript(settling);
  }

  function takeRetried(request: string): RefusedAsk[] {
    const carried = `${userLine} ${request}`;
    const retried = refusedAsks.filter(
      (refused) => sameWords(refused.request, request) || includesWords(carried, refused.words.join(" ")),
    );
    refusedAsks = refusedAsks.filter((refused) => !retried.includes(refused));
    return retried;
  }

  function requestWords(request: string, retried: readonly RefusedAsk[]): string[] {
    const retriedWords = retried.flatMap((refused) => refused.words);
    const words = [...retriedWords, ...unsentWords];
    const said = userLine.trim();
    if (said && !retriedWords.some((line) => sameWords(line, said))) words.push(said);
    const transcriptArrived = said !== "" && (hearing || !transcriptDue);
    const requestKept = words.some((line) => sameWords(line, request)) || sameWords(words.join(" "), request);
    if (!transcriptArrived && !requestKept) words.push(request);
    return words;
  }

  function carriedBy(callId: string, request: string, lines: readonly GeminiLiveLine[]): string {
    if (!request.trim()) return "";
    const joinsWaitingRequest = [...asking].some(([id, waiting]) => id !== callId && sameWords(waiting, request));
    const said = joinsWaitingRequest ? [] : wordsInPrompt(lines);
    return [request.slice(0, REQUEST_LIMIT), ...said].join(" ");
  }

  function ask(callId: string, request: string): Promise<void> | undefined {
    if (!asking.has(callId)) return;
    const current = sessionId;
    const retried = takeRetried(request);
    const words = requestWords(request, retried);
    flushLines();
    unsentWords = words;
    if (!current) return;
    const lines = [...retried.flatMap((refused) => refused.lines), ...heard].slice(-SENT_LINE_LIMIT);
    heard = [];
    const carried = carriedBy(callId, request, lines);
    if (lastCall?.callId === callId) lastCall = { callId, carried };
    const sentWords = words.filter((line) => includesWords(carried, line));
    unsentWords = words.filter((line) => !includesWords(carried, line));
    return port
      .askGeminiLive({ sessionId: current, callId, request: request.slice(0, REQUEST_LIMIT), heard: lines })
      .catch((error: unknown) => {
        if (!answered.has(callId)) refuse(current, { request, words: sentWords, lines });
        if (lastCall?.callId === callId) lastCall = null;
        if (current !== sessionId || !asking.delete(callId)) return;
        const { t, errorMessage } = currentText();
        respond({
          id: callId,
          name: ASK_TOOL,
          response: { error: errorMessage(error, t("error.voice.live.disconnected")) },
        });
      });
  }

  function refuse(askedIn: string, refused: RefusedAsk): void {
    if (askedIn === sessionId) refusedAsks.push(refused);
    else keepWords(refused.words);
  }

  function onToolCall(calls: readonly GeminiFunctionCall[]): void {
    for (const call of calls) {
      if (!call.id) continue;
      const request = call.args?.request;
      if (call.name !== ASK_TOOL || typeof request !== "string") {
        respond({ id: call.id, name: call.name ?? ASK_TOOL, response: { error: "Only ask_agent is available." } });
        continue;
      }
      hold(call.id, request);
    }
  }

  function play(data: string): void {
    if (!context || !output) return;
    const samples = pcmSamples(data);
    if (samples.length === 0) return;
    const buffer = context.createBuffer(1, samples.length, OUTPUT_RATE);
    buffer.copyToChannel(samples, 0);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(output);
    const at = Math.max(context.currentTime, playAt);
    source.start(at);
    playAt = at + buffer.duration;
    playing.add(source);
    source.onended = () => {
      playing.delete(source);
      if (playing.size === 0 && turnDone) replyPlayed();
    };
    if (step !== "speaking") setStep("speaking");
    ending?.replyStarted();
  }

  function stopPlayback(): void {
    for (const source of playing) {
      source.onended = null;
      try {
        source.stop();
      } catch {}
    }
    playing.clear();
    playAt = 0;
  }

  function onContent(content: GeminiServerContent): void {
    if (content.interrupted === true) {
      void sendSettled();
      stopPlayback();
      silenced = false;
      interruptedTurn = true;
      spokeSinceRequest = true;
      if (step === "speaking") setStep(settledStep());
    }
    const heardText = content.inputTranscription?.text;
    if (heardText) {
      if (!settling && assistantLine.trim()) flushLines();
      userLine += heardText;
      if (!hearing) transcriptDue = false;
      heardAt = performance.now();
      if (settling) settleTranscript(settling);
    }
    const spoken = content.outputTranscription?.text;
    if (spoken && !silenced) assistantLine += spoken;
    for (const part of content.modelTurn?.parts ?? []) {
      const audio = part.inlineData?.data;
      if (audio && !silenced) {
        turnDone = false;
        interruptedTurn = false;
        play(audio);
      }
    }
    if (content.turnComplete === true) {
      if (!settling && !interruptedTurn) {
        endWhenAsked(userLine);
        flushLines();
      }
      interruptedTurn = false;
      silenced = false;
      turnDone = true;
      if (playing.size === 0) replyPlayed();
    }
  }

  function onVoiceActivity(type: string | undefined): void {
    if (type === "ACTIVITY_END") hearing = false;
    if (type !== "ACTIVITY_START") return;
    void sendSettled();
    if (/\S$/u.test(userLine)) userLine += " ";
    reportsSpeech = true;
    hearing = true;
    transcriptDue = true;
    spokeSinceRequest = true;
  }

  function onMessage(data: unknown): void {
    const message = serverMessage(data);
    if (!message) return;
    if (message.setupComplete !== undefined) {
      ready = true;
      reconnects = 0;
      startCapture();
      sendHeldResponses();
      if (step === "starting") setStep("listening");
    }
    const update = message.sessionResumptionUpdate;
    if (update?.newHandle && update.resumable !== false) resumeHandle = update.newHandle;
    if (message.voiceActivity) onVoiceActivity(message.voiceActivity.type);
    if (message.toolCall?.functionCalls) onToolCall(message.toolCall.functionCalls);
    if (message.serverContent) onContent(message.serverContent);
  }

  function connect(): void {
    const next = new WebSocket(`${GEMINI_LIVE_URL}?access_token=${encodeURIComponent(token)}`);
    next.binaryType = "arraybuffer";
    socket = next;
    ready = false;
    answersSinceSilent = [];
    next.addEventListener("open", () => {
      try {
        next.send(withResumption(setup, resumeHandle));
      } catch {
        next.close();
      }
    });
    next.addEventListener("message", (event) => {
      if (socket === next) onMessage(event.data);
    });
    next.addEventListener("close", (event) => {
      if (socket !== next) return;
      socket = null;
      ready = false;
      if (disposed || failed) return;
      const canReconnect = !REFUSED_CLOSE_CODES.has(event.code) || resendAfterSchedulingRefusal(event);
      if (resumeHandle && reconnects < RECONNECT_LIMIT && canReconnect) {
        reconnects += 1;
        connect();
        return;
      }
      const { t } = currentText();
      failEnded(
        event.reason
          ? t("error.voice.live.failed", { reason: event.reason })
          : t("error.voice.geminiLive.connectionLost"),
      );
    });
  }

  function startCapture(): void {
    if (capture || !context || !microphone) return;
    const audio = context;
    captureSource = audio.createMediaStreamSource(microphone);
    capture = audio.createScriptProcessor(CAPTURE_FRAMES, 1, 1);
    captureSink = audio.createGain();
    captureSink.gain.value = 0;
    capture.addEventListener("audioprocess", (event) => {
      if (muted || ending || !ready) return;
      const pcm = downsampled(event.inputBuffer.getChannelData(0), audio.sampleRate);
      send({
        realtimeInput: {
          audio: { data: base64(new Uint8Array(pcm.buffer)), mimeType: `audio/pcm;rate=${INPUT_RATE}` },
        },
      });
    });
    captureSource.connect(capture);
    capture.connect(captureSink);
    captureSink.connect(audio.destination);
  }

  function startMeter(): void {
    const samples = new Float32Array(512);
    meterTimer = setInterval(() => {
      const analyser = step === "speaking" ? replyMeter : microphoneMeter;
      const level = analyser && !(step !== "speaking" && muted) ? loudness(analyser, samples) : 0;
      setState((draft) => {
        draft.levels = [...draft.levels.slice(1), level];
      });
    }, LEVEL_INTERVAL_MS);
  }

  async function start(): Promise<void> {
    failed = false;
    silenced = false;
    interruptedTurn = false;
    turnDone = true;
    resumeHandle = null;
    reconnects = 0;
    heard = [];
    userLine = "";
    assistantLine = "";
    heardAt = 0;
    unsentWords = [];
    refusedAsks = [];
    lastCall = null;
    spokeSinceRequest = false;
    reportsSpeech = false;
    hearing = false;
    transcriptDue = false;
    keptWords = false;
    asking.clear();
    answered.clear();
    try {
      microphone = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
    } catch (error) {
      if (!disposed) fail(voiceCaptureError(error));
      return;
    }
    if (disposed) {
      release();
      return;
    }
    updateMicrophone();
    try {
      context = new AudioContext();
      microphoneMeter = context.createAnalyser();
      microphoneMeter.fftSize = 512;
      context.createMediaStreamSource(microphone).connect(microphoneMeter);
      output = context.createGain();
      replyMeter = context.createAnalyser();
      replyMeter.fftSize = 512;
      output.connect(replyMeter);
      output.connect(context.destination);
      starting = true;
      endedEarly.clear();
      const thread = deps.taskId === null ? {} : { taskId: deps.taskId };
      const session = await port.startGeminiLive({ agentId: deps.agentId, ...thread }, deps.serverId).finally(() => {
        starting = false;
      });
      if (disposed) {
        void port.stopGeminiLive({ sessionId: session.sessionId }).catch(() => undefined);
        return;
      }
      if (endedEarly.has(session.sessionId)) {
        failEnded(endedEarly.get(session.sessionId) ?? null);
        endedEarly.clear();
        return;
      }
      endedEarly.clear();
      sessionId = session.sessionId;
      token = session.token;
      setup = session.setup;
      connect();
      startMeter();
    } catch (error) {
      if (disposed) return;
      const { t, errorMessage } = currentText();
      fail(errorMessage(error, t("conversation.voice.error")));
    }
  }

  function keepLateWords(from: WebSocket, usesRequest: boolean): void {
    const carried = spokeSinceRequest ? null : lastCall?.carried;
    let transcript = "";
    let request = "";
    let timer = setTimeout(finish, TRANSCRIPT_WAIT_MS);
    const until = performance.now() + TRANSCRIPT_WAIT_MS;
    function finish(): void {
      clearTimeout(timer);
      from.removeEventListener("message", listen);
      from.removeEventListener("close", finish);
      from.close();
      const line = transcript.trim() || (usesRequest ? request : "");
      if (line && !(carried && includesWords(carried, line))) keepWords([line]);
    }
    function listen(event: MessageEvent): void {
      const message = serverMessage(event.data);
      const heardText = message?.serverContent?.inputTranscription?.text;
      for (const call of message?.toolCall?.functionCalls ?? [])
        if (call.name === ASK_TOOL && typeof call.args?.request === "string") request = call.args.request;
      if (!heardText) return;
      transcript += heardText;
      clearTimeout(timer);
      timer = setTimeout(finish, Math.min(TRANSCRIPT_QUIET_MS, until - performance.now()));
    }
    from.addEventListener("message", listen);
    from.addEventListener("close", finish);
    from.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
  }

  function release(): void {
    const saidGoodbye = ending !== null;
    ending?.cancel();
    ending = null;
    if (meterTimer) clearInterval(meterTimer);
    meterTimer = undefined;
    const lastAsk = sendSettled();
    flushLines();
    const keptEarlier = keepWords([...refusedAsks.splice(0).flatMap(({ words }) => words), ...unsentWords.splice(0)]);
    const stopping = sessionId;
    sessionId = null;
    if (stopping) {
      const stop = () => port.stopGeminiLive({ sessionId: stopping }).catch(() => undefined);
      void (lastAsk ? lastAsk.then(stop) : stop());
    }
    const closing = socket;
    const awaitsWords = ready && !saidGoodbye && (transcriptDue || !reportsSpeech);
    socket = null;
    ready = false;
    if (closing && awaitsWords && closing.readyState === WebSocket.OPEN)
      keepLateWords(closing, reportsSpeech || !keptEarlier);
    else closing?.close();
    stopPlayback();
    capture?.disconnect();
    captureSource?.disconnect();
    captureSink?.disconnect();
    capture = undefined;
    captureSource = undefined;
    captureSink = undefined;
    for (const track of microphone?.getTracks() ?? []) track.stop();
    microphone = undefined;
    microphoneMeter = undefined;
    replyMeter = undefined;
    output = undefined;
    void context?.close().catch(() => undefined);
    context = undefined;
    asking.clear();
    heldResponses.length = 0;
  }

  function applyMute(next: boolean): void {
    muted = next;
    updateMicrophone();
    setState((draft) => {
      draft.muted = muted;
    });
    if (muted && ready) send({ realtimeInput: { audioStreamEnd: true } });
    if (!muted && failed && !disposed) {
      failed = false;
      toast.dismiss(endedToastId);
      setState((draft) => {
        draft.error = null;
        draft.ended = false;
      });
      setStep("starting");
      void start();
    }
  }

  function toggleMute(): void {
    applyMute(!muted);
  }

  const talk = createTalkControl({
    modeChanged(push) {
      if (muted !== push) applyMute(push);
    },
    pressed() {
      interrupt();
      if (muted) applyMute(false);
    },
    released() {
      if (!muted) applyMute(true);
    },
  });

  function interrupt(): void {
    if (ending) {
      deps.end();
      return;
    }
    if (step !== "speaking") return;
    stopPlayback();
    silenced = !turnDone;
    assistantLine = "";
    setStep(settledStep());
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    toast.dismiss(endedToastId);
    stopEvents();
    release();
  }
  onCleanup(dispose);

  void start();

  const phase = (): VoicePhase => (state.ended ? "ended" : state.step);
  return {
    phase,
    muted: () => state.muted,
    ...talk.actions,
    error: () => state.error,
    downloadProgress: () => null,
    levels: () => state.levels,
    toggleMute,
    interrupt,
  };
}
