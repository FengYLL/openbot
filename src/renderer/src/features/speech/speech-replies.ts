import {
  type AgentEvent,
  type AgentTurnCompletedEvent,
  type ChannelMessage,
  type ChannelTask,
  type ConversationMessage,
  isAgentAnswer,
  isSpeechLanguage,
  latestTurnAnswer,
  type QueueDelivery,
  type QueueDeliveryStatus,
  type SpeechLanguage,
  type SpeechVoice,
} from "@openbot/contracts/ipc";
import { speechLanguageOf, writtenInNorwegian } from "@openbot/contracts/speech-language";
import { speechTextFromMarkdown } from "@openbot/contracts/speech-text";
import type { VoiceCallEnding } from "@openbot/contracts/voice-call-ending";
import { toast } from "@openbot/ui";
import { currentText } from "@openbot/ui/text";
import { desktopAnalytics } from "../../analytics";
import { followSpeechModel, localSpeechReady, speechModelFindsLanguage } from "./speech-model";
import {
  loadRecording,
  pauseSpeech,
  playRecording,
  playSpokenReply,
  prepareFirstPart,
  readAloud,
  recordingSummary,
  releaseSpeech,
  resumeSpeech,
  type SpeechAgent,
  type SpeechSource,
  seekSpeech,
  setUpcomingReading,
  speechReading,
  stopSpeech,
  type UpcomingReading,
  untilSpeechStopsPlaying,
  type VoiceRecordingSummary,
} from "./speech-playback";
import { speechPort } from "./speech-port";
import { loadSpeechSpeed } from "./speech-speed";
import { voiceServer, voiceServerLoaded } from "./voice-server";

const DICTATION_LIFETIME_MS = 10 * 60_000;
const ANSWER_LOOKUP_LIMIT = 50;

export interface ChannelReplyView {
  messages: readonly ChannelMessage[];
  tasks: readonly ChannelTask[];
}

export interface ThreadReplyView {
  messages: readonly ConversationMessage[];
  activeTurnId: string | null;
  queuedMessageIds: readonly string[];
  idle: boolean;
}

const WORKING_TASK_STATES: ReadonlySet<ChannelTask["state"]> = new Set(["queued", "running", "waiting"]);

const STOPPED_DELIVERY_STATUSES: ReadonlySet<QueueDeliveryStatus> = new Set(["cancelled", "failed", "interrupted"]);

const ENDED_DELIVERY_STATUSES: ReadonlySet<QueueDeliveryStatus> = new Set(["completed", ...STOPPED_DELIVERY_STATUSES]);

export type DictatedReplyEnd = "finished" | "failed";

function turnReplyEnd(status: string): DictatedReplyEnd {
  return status === "failed" ? "failed" : "finished";
}

interface DictatedMessage {
  dictatedAt: number;
  language: SpeechLanguage;
  turnId: string | undefined;
  startedTurnId: string | undefined;
  sending: boolean;
  messageId: string | undefined;
  deliveries: readonly QueueDelivery[];
  deliveryTurnId: string | undefined;
  continuedTurnId: string | undefined;
  queued: boolean;
  prepared: UpcomingReading | undefined;
  always: boolean;
  progressUpdate: ((message: ConversationMessage) => boolean) | undefined;
  channel: boolean;
}

type SpeechTrigger = "voice_conversation" | "progress_update" | "dictation" | "read_aloud";

export type { SpeechAgent };

function agentKey(agent: SpeechAgent): string {
  return `${agent.serverId}\n${agent.agentId}\n${agent.taskId ?? ""}`;
}

const dictated = new Map<string, DictatedMessage>();
const followed = new Map<string, DictatedMessage>();
let spoken: SpeechAgent | undefined;
const loading = new Set<SpeechAgent>();
const replyStartListeners = new Set<(agent: SpeechAgent) => void>();
const replyEndListeners = new Set<(agent: SpeechAgent, end: DictatedReplyEnd) => void>();
const drops = new Map<string, number>();
let readings: Promise<void> = Promise.resolve();
let readingsGeneration = 0;
const queuedReplies: QueuedReply[] = [];
const readUpdates = new Map<string, { turnId: string; ids: Set<string> }>();

interface QueuedReply {
  source: SpeechSource;
  input: UpcomingReading | undefined;
  drop: () => void;
}

type AgentSpeechVoiceLookup = (serverId: string, agentId: string) => SpeechVoice | undefined;

let agentSpeechVoiceLookup: AgentSpeechVoiceLookup | undefined;

export function setAgentSpeechVoices(lookup: AgentSpeechVoiceLookup | undefined): void {
  agentSpeechVoiceLookup = lookup;
}

function agentSpeechVoice(source: SpeechSource): SpeechVoice | undefined {
  return agentSpeechVoiceLookup?.(source.serverId, source.speakerId ?? source.agentId);
}

function afterReadings(read: () => Promise<void>): Promise<void> {
  const own = readingsGeneration;
  const next = readings.then(() => (own === readingsGeneration ? read() : undefined));
  readings = next.catch(() => undefined);
  return next;
}

function readAfterReadings(
  markdown: string,
  source: SpeechSource,
  fallback: SpeechLanguage,
  trigger: SpeechTrigger,
  prepared?: UpcomingReading,
): Promise<void> {
  const waiting = speechInput(markdown, fallback, agentSpeechVoice(source));
  if (waiting) {
    if (trigger === "voice_conversation") waiting.startOfVoiceReply = true;
    if (
      prepared?.first &&
      localSpeechReady() &&
      prepared.text === waiting.text &&
      prepared.language === waiting.language &&
      prepared.voice === waiting.voice
    )
      waiting.first = prepared.first;
  }
  const queued: QueuedReply = { source, input: waiting, drop: () => undefined };
  const dropped = new Promise<void>((resolve) => {
    queued.drop = resolve;
  });
  queuedReplies.push(queued);
  followNextQueuedReply();
  return afterReadings(async () => {
    await Promise.race([untilSpeechStopsPlaying(), dropped]);
    const index = queuedReplies.indexOf(queued);
    if (index < 0) return;
    queuedReplies.splice(index, 1);
    const read = speak(markdown, source, fallback, trigger, waiting);
    followNextQueuedReply();
    return read;
  });
}

function followNextQueuedReply(): void {
  setUpcomingReading(queuedReplies.find((reply) => reply.input)?.input);
}

function dropQueuedReplies(replies: readonly QueuedReply[]): void {
  for (const reply of replies) {
    queuedReplies.splice(queuedReplies.indexOf(reply), 1);
    reply.drop();
  }
  followNextQueuedReply();
}

function isSpoken(agent: SpeechAgent): boolean {
  return spoken !== undefined && agentKey(spoken) === agentKey(agent);
}

function stopRepliesOf(agent: SpeechAgent): void {
  const key = agentKey(agent);
  dropQueuedReplies(queuedReplies.filter((reply) => agentKey(reply.source) === key));
  if (!isSpoken(agent)) return;
  for (const item of loading) if (agentKey(item) === key) loading.delete(item);
  spoken = undefined;
  stopSpeech();
}

export function noteDictatedMessage(
  agent: SpeechAgent,
  transcript: string,
  options?: {
    always?: boolean;
    progressUpdate?: (message: ConversationMessage) => boolean;
    channel?: boolean;
  },
): void {
  const key = agentKey(agent);
  followed.delete(key);
  dictated.set(key, {
    dictatedAt: Date.now(),
    language: speechLanguageOf(transcript, "en") ?? "en",
    turnId: undefined,
    startedTurnId: undefined,
    sending: false,
    messageId: undefined,
    deliveries: [],
    deliveryTurnId: undefined,
    continuedTurnId: undefined,
    queued: false,
    prepared: undefined,
    always: options?.always ?? false,
    progressUpdate: options?.progressUpdate,
    channel: options?.channel ?? false,
  });
  followSpeechModel();
  void warmSpeech(options?.always ?? false);
}

async function warmSpeech(always: boolean): Promise<void> {
  const voice = speechPort().voice;
  try {
    if (!always && !(await voice.getSpeechSettings()).readReplies) return;
    await voice.warmSpeech();
  } catch {}
}

export function claimDictatedSend(agent: SpeechAgent): ((messageId: string) => void) | undefined {
  const message = dictated.get(agentKey(agent));
  if (!message || message.sending) return undefined;
  message.sending = true;
  if (message.channel) endChannelReplyAfterLifetime(agent, message);
  return (messageId) => {
    message.messageId = messageId;
    if (dictated.get(agentKey(agent)) === message) followDelivery(agent, message);
  };
}

function endChannelReplyAfterLifetime(channel: SpeechAgent, message: DictatedMessage): void {
  const key = agentKey(channel);
  setTimeout(
    () => {
      if (dictated.get(key) !== message) return;
      dictated.delete(key);
      endAfterReadings(channel);
    },
    Math.max(0, message.dictatedAt + DICTATION_LIFETIME_MS - Date.now()),
  );
}

function endAfterReadings(agent: SpeechAgent, end: DictatedReplyEnd = "finished"): void {
  void afterReadings(async () => {}).finally(replyEndedUnlessDropped(agent, end));
}

export function followDictatedChannelReply(channel: SpeechAgent, view: ChannelReplyView): void {
  const key = agentKey(channel);
  const message = dictated.get(key);
  if (!message?.channel || !message.messageId) return;
  const sent = view.messages.find((entry) => entry.id === message.messageId);
  const taskId = sent?.taskId;
  if (!sent || !taskId) return;
  const task = view.tasks.find((entry) => entry.id === taskId);
  if (!task || WORKING_TASK_STATES.has(task.state)) return;
  const answer = view.messages.findLast(
    (entry) =>
      entry.sequence > sent.sequence &&
      entry.taskId === taskId &&
      !entry.superseded &&
      entry.author.kind === "agent" &&
      isAgentAnswer(entry.message),
  );
  dictated.delete(key);
  if (answer?.message.status === "completed") void readChannelReply(channel, answer, message);
  else endAfterReadings(channel, task.state === "failed" ? "failed" : "finished");
}

export function followDictatedThreadReply(thread: SpeechAgent, view: ThreadReplyView): void {
  const key = agentKey(thread);
  const message = dictated.get(key);
  if (!message?.messageId) return;
  const index = view.messages.findIndex((entry) => entry.id === message.messageId);
  const sent = view.messages[index];
  if (!sent) {
    if (view.queuedMessageIds.includes(message.messageId)) message.queued = true;
    else if (message.queued && view.idle) {
      dictated.delete(key);
      endAfterReadings(thread);
    }
    return;
  }
  const turnId = sent.turnId;
  message.queued = false;
  message.turnId = turnId;
  prepareReplyAndReadUpdates(view.messages, thread);
  const status = sent.delivery?.status;
  if (!status || !ENDED_DELIVERY_STATUSES.has(status) || (turnId && view.activeTurnId === turnId)) return;
  dictated.delete(key);
  if (status !== "completed" || !turnId) {
    endAfterReadings(thread, turnReplyEnd(status));
    return;
  }
  const later = view.messages.slice(index + 1);
  const next = later.findIndex((entry) => entry.author === "user" && entry.turnId !== turnId);
  const answer = later.slice(0, next < 0 ? undefined : next).findLast(isAgentAnswer);
  void readReply(thread, turnId, message, async () => answer);
}

function deliveryOf(message: DictatedMessage): QueueDelivery | undefined {
  return message.deliveries.find((delivery) => delivery.id === message.messageId);
}

function followDelivery(agent: SpeechAgent, message: DictatedMessage): void {
  const delivery = deliveryOf(message);
  if (!delivery && !message.queued) return;
  const status = delivery?.status ?? "cancelled";
  message.queued = status === "queued";
  if (delivery?.turnId) {
    message.deliveryTurnId = delivery.turnId;
    if (delivery.turnId === message.startedTurnId) message.turnId = delivery.turnId;
  }
  if (message.turnId && message.turnId === message.deliveryTurnId) return;
  const stopped = STOPPED_DELIVERY_STATUSES.has(status);
  if (!stopped && !message.queued) return;
  message.turnId = undefined;
  message.prepared = undefined;
  if (!stopped) return;
  dictated.delete(agentKey(agent));
  endAfterReadings(agent, turnReplyEnd(status));
}

function waitsForTurn(message: DictatedMessage, turnId: string): boolean {
  const delivery = deliveryOf(message);
  const answeredElsewhere =
    delivery?.status === "completed" && delivery.turnId !== turnId && delivery.turnId !== message.continuedTurnId;
  if (answeredElsewhere) return false;
  return message.always || Date.now() - message.dictatedAt <= DICTATION_LIFETIME_MS;
}

export function forgetDictatedMessage(agent: SpeechAgent): void {
  const key = agentKey(agent);
  if (!dictated.get(key)?.turnId) dictated.delete(key);
}

export function dropDictatedReply(agent: SpeechAgent): void {
  const key = agentKey(agent);
  drops.set(key, (drops.get(key) ?? 0) + 1);
  releaseSpeech(agent, false);
  dictated.delete(key);
  followed.delete(key);
  for (const item of loading) if (agentKey(item) === key) loading.delete(item);
  stopRepliesOf(agent);
}

function skipWaitingReadings(): void {
  readingsGeneration += 1;
  dropQueuedReplies([...queuedReplies]);
}

export function stopSpokenReply(): void {
  skipWaitingReadings();
  loading.clear();
  spoken = undefined;
  stopSpeech();
}

export function onDictatedReplyStart(listener: (agent: SpeechAgent) => void): () => void {
  replyStartListeners.add(listener);
  return () => replyStartListeners.delete(listener);
}

export function onDictatedReplyEnd(listener: (agent: SpeechAgent, end: DictatedReplyEnd) => void): () => void {
  replyEndListeners.add(listener);
  return () => replyEndListeners.delete(listener);
}

function replyEnded(agent: SpeechAgent, end: DictatedReplyEnd = "finished"): void {
  for (const listener of replyEndListeners) listener(agent, end);
}

function replyEndedUnlessDropped(agent: SpeechAgent, end: DictatedReplyEnd = "finished"): () => void {
  const key = agentKey(agent);
  const before = drops.get(key);
  return () => {
    if (drops.get(key) === before) replyEnded(agent, end);
  };
}

export function readDictatedReplies(
  event: AgentEvent,
  serverId: string,
  isMainThread: (agentId: string, threadId: string) => boolean,
): void {
  if (event.type === "conversation") {
    prepareReplyAndReadUpdates(event.snapshot.messages, { serverId, agentId: event.snapshot.agentId });
    return;
  }
  if (event.type === "conversation-page") {
    prepareReplyAndReadUpdates(event.page.messages, { serverId, agentId: event.page.agentId });
    return;
  }
  if (event.type === "queue-changed") {
    const agent = { serverId, agentId: event.snapshot.agentId };
    const message = dictated.get(agentKey(agent));
    if (!message) return;
    message.deliveries = event.snapshot.deliveries;
    followDelivery(agent, message);
    return;
  }
  if (event.type !== "turn-started" && event.type !== "turn-completed") return;
  const agent = { serverId, agentId: event.agentId };
  const key = agentKey(agent);
  if (event.type === "turn-started") {
    if (isMainThread(event.agentId, event.threadId)) {
      if (event.origin === "unknown") followTurn(key, event.turnId);
      else if (event.origin === "user") followed.delete(key);
    }
    if (event.origin === "routine" || event.origin === "agent" || event.origin === "unknown") return;
    if (isMainThread(event.agentId, event.threadId)) stopRepliesOf(agent);
    const message = dictated.get(key);
    if (!message || message.turnId) return;
    if (waitsForTurn(message, event.turnId)) {
      message.startedTurnId = event.turnId;
      message.turnId = event.turnId;
    } else {
      dictated.delete(key);
      replyEnded(agent);
    }
    return;
  }
  if (readFollowedTurn(agent, event)) return;
  const message = dictated.get(key);
  if (!message || message.turnId !== event.turnId) return;
  if (event.status === "completed" && event.continues) {
    message.continuedTurnId = event.turnId;
    message.turnId = undefined;
    message.startedTurnId = undefined;
    message.prepared = undefined;
    return;
  }
  dictated.delete(key);
  if (event.status === "completed" && message.always && !message.channel)
    followed.set(key, { ...message, turnId: undefined, prepared: undefined });
  if (event.status === "completed" && !event.quiet) void readReply(agent, event.turnId, message);
  else endAfterReadings(agent, turnReplyEnd(event.status));
}

function followTurn(key: string, turnId: string): void {
  const message = followed.get(key);
  if (!message || message.turnId) return;
  if (Date.now() - message.dictatedAt > DICTATION_LIFETIME_MS) followed.delete(key);
  else message.turnId = turnId;
}

function readFollowedTurn(agent: SpeechAgent, event: AgentTurnCompletedEvent): boolean {
  const key = agentKey(agent);
  const message = followed.get(key);
  if (!message?.turnId || message.turnId !== event.turnId) return false;
  message.turnId = undefined;
  if (event.status === "failed") {
    followed.delete(key);
    for (const listener of replyStartListeners) listener(agent);
    endAfterReadings(agent, "failed");
  } else if (event.status !== "completed") followed.delete(key);
  else if (!event.quiet && !event.continues) {
    followed.delete(key);
    for (const listener of replyStartListeners) listener(agent);
    void readReply(agent, event.turnId, message);
  }
  return true;
}

function prepareReplyAndReadUpdates(messages: readonly ConversationMessage[], agent: SpeechAgent): void {
  const key = agentKey(agent);
  const message = dictated.get(key);
  const progressUpdate = message?.progressUpdate;
  const turnId = message?.turnId;
  if (!message || !turnId) return;
  if (message.always && !message.channel && !message.prepared && localSpeechReady()) {
    const answer = latestTurnAnswer(messages, turnId);
    if (answer?.status === "completed" && answer.itemType === "final_answer") {
      const input = speechInput(answer.text, message.language, agentSpeechVoice({ ...agent, messageId: answer.id }));
      if (input) {
        input.startOfVoiceReply = true;
        prepareFirstPart(input, true);
        message.prepared = input;
      }
    }
  }
  if (!progressUpdate) return;
  let read = readUpdates.get(key);
  if (read?.turnId !== turnId) {
    read = { turnId, ids: new Set() };
    readUpdates.set(key, read);
  }
  for (const update of messages) {
    if (
      update.turnId !== turnId ||
      update.author !== "assistant" ||
      update.itemType !== "commentary" ||
      update.status !== "completed" ||
      read.ids.has(update.id) ||
      !progressUpdate(update)
    )
      continue;
    read.ids.add(update.id);
    const source = { ...agent, messageId: update.id };
    void readAfterReadings(update.text, source, message.language, "progress_update");
  }
}

async function loadTurnAnswer(agent: SpeechAgent, turnId: string): Promise<ConversationMessage | undefined> {
  const page = await speechPort().agent.readConversationPage(
    { agentId: agent.agentId, anchor: { type: "latest" }, limit: ANSWER_LOOKUP_LIMIT },
    agent.serverId,
  );
  return latestTurnAnswer(page.messages, turnId);
}

async function readReply(
  agent: SpeechAgent,
  turnId: string,
  message: DictatedMessage,
  loadAnswer = () => loadTurnAnswer(agent, turnId),
): Promise<void> {
  const own = { ...agent };
  const ended = replyEndedUnlessDropped(agent);
  loading.add(own);
  try {
    if (!message.always && !(await speechPort().voice.getSpeechSettings()).readReplies) return;
    const answer = await loadAnswer();
    if (!loading.has(own)) return;
    loading.delete(own);
    const read = readUpdates.get(agentKey(agent));
    const heard = answer !== undefined && read?.turnId === turnId && read.ids.has(answer.id);
    await readAfterReadings(
      heard ? "" : (answer?.text ?? ""),
      { ...agent, messageId: answer?.id ?? null },
      message.language,
      message.always ? "voice_conversation" : "dictation",
      message.prepared,
    );
  } catch (error) {
    if (!loading.has(own)) return;
    desktopAnalytics.track("speech_reply", {
      trigger: message.always ? "voice_conversation" : "dictation",
      result: "failed",
      failure_code: "load_failed",
    });
    reportReadFailure(error);
  } finally {
    loading.delete(own);
    ended();
  }
}

async function readChannelReply(channel: SpeechAgent, entry: ChannelMessage, message: DictatedMessage): Promise<void> {
  const own = { ...channel };
  const ended = replyEndedUnlessDropped(channel);
  const trigger = message.always ? "voice_conversation" : "dictation";
  loading.add(own);
  try {
    if (!message.always && !(await speechPort().voice.getSpeechSettings()).readReplies) return;
    if (!loading.has(own)) return;
    loading.delete(own);
    await readAfterReadings(
      entry.message.text,
      { ...channel, messageId: entry.id, speakerId: entry.author.id },
      message.language,
      trigger,
    );
  } catch (error) {
    if (!loading.has(own)) return;
    desktopAnalytics.track("speech_reply", { trigger, result: "failed", failure_code: "load_failed" });
    reportReadFailure(error);
  } finally {
    loading.delete(own);
    ended();
  }
}

export function toggleReadAloud(source: SpeechSource & { messageId: string }, markdown: string): void {
  if (speechReading()?.messageId === source.messageId) {
    stopSpokenReply();
    return;
  }
  skipWaitingReadings();
  void speak(markdown, source, "en", "read_aloud");
}

export async function sayGoodbye(agent: SpeechAgent, ending: VoiceCallEnding): Promise<void> {
  const source = { ...agent, messageId: null };
  const language = isSpeechLanguage(ending.language) ? ending.language : "en";
  if (!speechInput(ending.goodbye, language, agentSpeechVoice(source))) return;
  await speak(ending.goodbye, source, language, "voice_conversation");
}

function pauseOrResumeSpeech(messageId: string): boolean {
  const reading = speechReading();
  if (reading?.messageId !== messageId) return false;
  if (reading.paused) resumeSpeech();
  else pauseSpeech();
  return true;
}

export function toggleRecording(messageId: string, url: string): void {
  if (pauseOrResumeSpeech(messageId)) return;
  skipWaitingReadings();
  startRecording(messageId, url, 0);
}

export function toggleSpokenReply(source: SpeechSource & { messageId: string }, markdown: string): void {
  if (pauseOrResumeSpeech(source.messageId)) return;
  skipWaitingReadings();
  if (!playSpokenReply(source.messageId)) void speak(markdown, source, "en", "read_aloud");
}

export function seekSpokenReply(messageId: string, seconds: number): void {
  if (speechReading()?.messageId === messageId) seekSpeech(seconds);
  else {
    skipWaitingReadings();
    playSpokenReply(messageId, seconds);
  }
}

export function seekRecording(messageId: string, url: string, seconds: number): void {
  if (speechReading()?.messageId === messageId) seekSpeech(seconds);
  else {
    skipWaitingReadings();
    startRecording(messageId, url, seconds);
  }
}

export function recordingWaveform(url: string): VoiceRecordingSummary | undefined {
  const summary = recordingSummary(url);
  if (!summary) loadRecording(url).catch(() => undefined);
  return summary;
}

function startRecording(messageId: string, url: string, from: number): void {
  playRecording(messageId, url, from).catch(() => {
    toast.error(currentText().t("chat.voice.playFailed"), {
      report: { operation: "voice", source: "system", cause_code: "unknown" },
    });
  });
}

function speechInput(markdown: string, fallback: SpeechLanguage, voice?: SpeechVoice): UpcomingReading | undefined {
  const text = markdown ? speechTextFromMarkdown(markdown) : "";
  if (!text) return undefined;
  const spoken = voice ? { voice } : {};
  const language = speechLanguageOf(text, fallback);
  if (language === "da" && cloudSpeechFindsLanguage() && writtenInNorwegian(text))
    return { text, language: null, ...spoken };
  if (language) return { text, language, ...spoken };
  if (voiceServer()?.routes.speech) return { text, language: fallback, ...spoken };
  if (speechModelFindsLanguage()) return { text, language: null, ...spoken };
  return undefined;
}

function cloudSpeechFindsLanguage(): boolean {
  return !voiceServer()?.routes.speech && speechModelFindsLanguage();
}

async function speak(
  markdown: string,
  source: SpeechSource,
  fallback: SpeechLanguage,
  trigger: SpeechTrigger,
  prepared?: UpcomingReading,
): Promise<void> {
  const own = { serverId: source.serverId, agentId: source.agentId, taskId: source.taskId };
  const analytics = desktopAnalytics.scope();
  try {
    if (voiceServer() === undefined) {
      spoken = own;
      const generation = readingsGeneration;
      await voiceServerLoaded();
      if (generation !== readingsGeneration || spoken !== own) return;
    }
    const input = speechInput(markdown, fallback, agentSpeechVoice(source));
    if (!input) {
      if (markdown && speechTextFromMarkdown(markdown)) reportUnreadableLanguage();
      return;
    }
    spoken = own;
    void loadSpeechSpeed();
    const result = await readAloud(input.text, input.language, source, prepared, input.voice);
    analytics.track("speech_reply", {
      trigger,
      result: "succeeded",
      completed: result.completed,
      ...(result.firstAudioMs === null ? {} : { first_audio_ms: result.firstAudioMs }),
      audio_duration_seconds: Math.round(result.seconds * 10) / 10,
    });
  } catch (error) {
    analytics.track("speech_reply", { trigger, result: "failed", failure_code: "speech_failed" });
    reportReadFailure(error);
  } finally {
    if (spoken === own) spoken = undefined;
  }
}

export function reportSpeechVoiceMissing(openVoiceSettings: (() => void) | undefined): void {
  const { t } = currentText();
  toast.info(t("chat.actions.readAloudVoiceMissing"), {
    id: "speech-voice-missing",
    ...(openVoiceSettings ? { action: { label: t("chat.actions.readAloudSetUp"), onClick: openVoiceSettings } } : {}),
  });
}

function reportUnreadableLanguage(): void {
  toast.warning(currentText().t("composer.voice.languageUnsupported"), {
    id: "speech-unsupported-language",
    report: { operation: "voice", source: "system", cause_code: "unknown" },
  });
}

function reportReadFailure(error: unknown): void {
  const { t, errorMessage } = currentText();
  toast.error(errorMessage(error, t("composer.voice.readFailed")), {
    report: { operation: "voice", source: "system", cause_code: "unknown" },
  });
}
