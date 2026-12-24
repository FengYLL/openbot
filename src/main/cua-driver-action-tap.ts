import { rmSync } from "node:fs";
import { chmod } from "node:fs/promises";
import { connect, createServer, type Server, type Socket } from "node:net";
import { Transform, type TransformCallback } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { type DynamicRecord, isDynamicRecord } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import { createOpenBotLogger, type Logger, toLogValue } from "@openbot/logging";
import { Effect, Result } from "effect";
import {
  type ExecutableLaunch,
  executableLaunch,
  launchOfRequestedExecutable,
  launchStartedNothing,
} from "./cua-driver-app-launch";
import { CuaDriverDaemonClient } from "./cua-driver-daemon-client";
import { CuaDriverFailure, cuaIO } from "./cua-driver-effects";
import {
  type ElementFrame,
  type ElementSnapshot,
  type ElementTarget,
  elementCenterInWindow,
  elementOf,
  readScopeOf,
  roleMatches,
  snapshotIn,
  snapshotKey,
  type WindowReadScope,
} from "./cua-driver-element-cursor";
import { takesWindowPicture, withoutLockedScreenPicture, writesPictureInScript } from "./cua-driver-locked-screen";
import { parseAnswerLine, rewriteCallAnswer } from "./cua-driver-structured-text";

const MAX_REQUEST_LINE_BYTES = 1_048_576;

const MAX_ANSWER_LINE_BYTES = 33_554_432;
const NEWLINE = 0x0a;

const SLOW_CALL_MS = 5_000;

const MAX_SCREENSHOT_WINDOWS = 32;

const MAX_PICTURED_SESSIONS = 64;

const COMPUTER_USE_SESSION_IDLE_MS = 60_000;

const SESSION_CALL_TIMEOUT_MS = 2_000;
const CONNECTION_SESSION_REFRESH_MS = 20_000;
const TYPING_WAIT_MAX_MS = 30_000;

const MAX_ELEMENT_SNAPSHOTS = 64;

const ELEMENT_READ_SESSION_ID = "openbot-agent-cursor";
const APP_READ_SESSION_ID = "openbot-app-launch";
const APP_READ_TIMEOUT_MS = 5_000;

const defaultLogger = createOpenBotLogger("cua-driver-tap");

export interface ObservedAction {
  tool: string;
  pid: number | null;
  windowId: number | null;
  at: number;
  sessionKey?: string | undefined;
}

export interface ObservedPointer {
  tool: string;
  windowId: number | null;
  screenshotWidth: number | null;
  x: number;
  y: number;
  at: number;
  sessionKey?: string | undefined;
}

export interface ComputerUseAgentSession {
  agentId: string;
  lastCallAt: number;
  action: ObservedAction | null;
  pointer: ObservedPointer | null;
  ownWindow?: ObservedAction | null;
  endedSessionKeys?: ReadonlySet<string>;
}

interface ObservedRequest {
  tool: string | null;
  list: boolean;
  action: ObservedAction | null;
  pointer: ObservedPointer | "unplaced" | null;
  sessionId: string | null;
  session: DriverSession | null;
  connection: "begins" | "ends" | null;
  typesText: boolean;
  input: boolean;
  controls: boolean;
  element: ElementTarget | null;
  readScope: WindowReadScope | null;
}

interface DriverSession {
  connectionId: string;
  label: string | null;
}

interface UsedSession extends DriverSession {
  lastCallAt: number | null;
  lastControlAt: number | null;
  window: ObservedAction | null;
  action: ObservedAction | null;
  pointer: ObservedPointer | null;
}

interface AgentTap {
  agentId: string;
  address: string;
  server: Server;
  sockets: Set<Socket>;
  sessions: Map<string, UsedSession>;
  endedSessions: Map<string, DriverSession>;
  reviveSessions: Set<string>;
  action: ObservedAction | null;
  pointer: ObservedPointer | null;
  lastCallAt: number | null;
  lastSession: UsedSession | null;
  endedSessionKeys: Set<string>;
  stoppedThreadIds: Set<string>;
}

interface TypingWaiter {
  agent: AgentTap | null;
  resume: () => void;
}

function driverSession(connectionId: string | null, args: DynamicRecord): DriverSession | null {
  if (connectionId === null) return null;
  return { connectionId, label: typeof args.session === "string" && args.session !== "" ? args.session : null };
}

function driverSessionKey({ connectionId, label }: DriverSession): string {
  return JSON.stringify([connectionId, label]);
}

function revivalKey({ connectionId, label }: DriverSession): string {
  return label === null ? driverSessionKey({ connectionId, label }) : JSON.stringify([label]);
}

const UNUSED = { lastCallAt: null, lastControlAt: null, window: null, action: null, pointer: null };

function useSession(agent: AgentTap, session: DriverSession): UsedSession {
  const key = driverSessionKey(session);
  const used = agent.sessions.get(key) ?? { ...session, ...UNUSED };
  agent.sessions.set(key, used);
  return used;
}

function lastWindowOf({ window }: UsedSession, { action, pointer }: ObservedRequest): ObservedAction | null {
  if (action) {
    const sameApp = action.windowId === null && action.pid !== null && action.pid === window?.pid;
    return sameApp ? { ...action, windowId: window.windowId } : action;
  }
  const desktopPoint = pointer !== null && pointer !== "unplaced" && pointer.windowId === null;
  return desktopPoint ? null : window;
}

function withSessionKey(request: ObservedRequest): ObservedRequest {
  if (!request.session) return request;
  const sessionKey = driverSessionKey(request.session);
  const { action, pointer } = request;
  return {
    ...request,
    action: action && { ...action, sessionKey },
    pointer: pointer && pointer !== "unplaced" ? { ...pointer, sessionKey } : pointer,
  };
}

function stillUsesDesktop(session: UsedSession, ended: DriverSession, now: number): boolean {
  const recent = (at: number | null) => at !== null && now - at <= COMPUTER_USE_SESSION_IDLE_MS;
  if (recent(session.lastControlAt)) return true;
  if (session.label === null && session.connectionId === ended.connectionId) return false;
  return recent(session.lastCallAt) && (session.action !== null || session.pointer !== null);
}

function lastUsedSession(agent: AgentTap, ended: DriverSession, now: number): UsedSession | null {
  let last: UsedSession | null = null;
  for (const session of agent.sessions.values()) {
    if (!stillUsesDesktop(session, ended, now)) continue;
    if (last === null || (session.lastCallAt ?? 0) >= (last.lastCallAt ?? 0)) last = session;
  }
  return last;
}

function forgetRefusedSession(agent: AgentTap, session: DriverSession, heldByOther: boolean): void {
  const key = driverSessionKey(session);
  agent.sessions.delete(key);
  if (heldByOther) agent.endedSessions.delete(key);
}

function forgetSession(agent: AgentTap, session: DriverSession): void {
  const key = driverSessionKey(session);
  agent.sessions.delete(key);
  agent.endedSessions.delete(key);
  agent.reviveSessions.delete(revivalKey(session));
}

function forgetConnection(agent: AgentTap, connectionId: string): void {
  for (const [key, session] of agent.sessions) if (session.connectionId === connectionId) agent.sessions.delete(key);
  forgetSession(agent, { connectionId, label: null });
}

function isStopped(agent: AgentTap | null): boolean {
  return agent !== null && agent.stoppedThreadIds.size > 0;
}

const NOTHING: ObservedRequest = {
  tool: null,
  list: false,
  action: null,
  pointer: null,
  sessionId: null,
  session: null,
  connection: null,
  typesText: false,
  input: false,
  controls: false,
  element: null,
  readScope: null,
};
const TOOL_LIST: ObservedRequest = { ...NOTHING, list: true };

const DRIVER_CURSOR_TOOLS = new Set([
  "move_cursor",
  "set_agent_cursor_enabled",
  "set_agent_cursor_motion",
  "set_agent_cursor_theme",
  "set_agent_cursor_badge",
  "get_agent_cursor_state",
]);

const UNSHIPPED_EXTENSION_TOOLS = ["install_extension", "parse_visual_regions"];

export const HIDDEN_TOOLS: ReadonlySet<string> = new Set([...DRIVER_CURSOR_TOOLS, ...UNSHIPPED_EXTENSION_TOOLS]);

const FOREGROUND_HIDDEN_TOOLS = new Set([...HIDDEN_TOOLS, "parallel_mouse_drag"]);

const FOREGROUND = "foreground";

const POINTER_TOOLS = new Set(["click", "move_cursor", "scroll"]);

const INPUT_TOOLS = new Set([
  "click",
  "double_click",
  "right_click",
  "drag",
  "mouse_drag",
  "parallel_mouse_drag",
  "mouse_button_down",
  "mouse_button_up",
  "scroll",
  "type_text",
  "press_key",
  "hotkey",
]);

const CONTROL_TOOLS = new Set([
  ...INPUT_TOOLS,
  "set_value",
  "invoke_menu",
  "page",
  "run_script",
  "browser_navigate",
  "browser_click",
  "browser_type",
  "browser_select",
  "browser_dialog",
  "browser_set_input_files",
  "browser_download",
  "browser_pointer",
]);

function readRequest(line: string, at: number, screenshotWidth: (windowId: number) => number | null): ObservedRequest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return NOTHING;
  }
  if (!isDynamicRecord(parsed)) return NOTHING;
  const sessionId = typeof parsed.session_id === "string" ? parsed.session_id : null;
  if (parsed.method === "list") return { ...TOOL_LIST, sessionId };
  if (parsed.method === "session_begin") return { ...NOTHING, sessionId, connection: "begins" };
  if (parsed.method === "session_end") return { ...NOTHING, sessionId, connection: "ends" };
  if (parsed.method !== "call") return { ...NOTHING, sessionId };
  const tool = parsed.name;
  if (typeof tool !== "string") return { ...NOTHING, sessionId };
  const args: DynamicRecord = isDynamicRecord(parsed.args) ? parsed.args : {};
  const readScope = readScopeOf(tool, args);
  const session = driverSession(sessionId, args);
  if (tool === RUN_STEPS_TOOL)
    return {
      tool,
      list: false,
      sessionId,
      session,
      connection: null,
      readScope,
      ...readSteps(args, at, screenshotWidth, sessionId),
    };
  return {
    tool,
    list: false,
    sessionId,
    session,
    connection: null,
    action: readTarget(tool, args, at),
    pointer: readPointer(tool, args, at, screenshotWidth),
    typesText: tool === TYPE_TEXT_TOOL,
    input: INPUT_TOOLS.has(tool),
    controls: CONTROL_TOOLS.has(tool),
    element: elementOf(tool, args, sessionId, at),
    readScope,
  };
}

const START_SESSION_TOOL = "start_session";
const END_SESSION_TOOL = "end_session";
const SESSION_TOOLS: ReadonlySet<string> = new Set([
  START_SESSION_TOOL,
  END_SESSION_TOOL,
  "get_session",
  "list_sessions",
]);
const GET_CONFIG_TOOL = "get_config";
const RUN_STEPS_TOOL = "run_steps";
const TYPE_TEXT_TOOL = "type_text";
const STEP_KEYS = new Set(["tool", "args", "wait_for", "expect", "timeout_ms"]);
const WINDOW_KEYS = ["pid", "window_id", "app", "window"] as const;

function readSteps(
  args: DynamicRecord,
  at: number,
  screenshotWidth: (windowId: number) => number | null,
  sessionId: string | null,
): Pick<ObservedRequest, "action" | "pointer" | "typesText" | "input" | "controls" | "element"> {
  let context = windowOf(args);
  let action: ObservedAction | null = null;
  let pointer: ObservedPointer | "unplaced" | null = null;
  let element: ElementTarget | null = null;
  let typesText = false;
  let input = false;
  let controls = false;
  for (const raw of Array.isArray(args.steps) ? args.steps : []) {
    const step = readStep(raw);
    if (!step) continue;
    const named = windowOf(step.args);
    if (named) context = named;
    const stepArgs = named || !context ? step.args : { ...context, ...step.args };
    action = readTarget(step.tool, stepArgs, at) ?? action;
    const stepPointer = readPointer(step.tool, stepArgs, at, screenshotWidth);
    const stepElement = elementOf(step.tool, stepArgs, sessionId, at);
    if (stepPointer) {
      pointer = stepPointer;
      element = null;
    } else if (stepElement) {
      element = stepElement;
      pointer = null;
    }
    typesText ||= step.tool === TYPE_TEXT_TOOL;
    input ||= INPUT_TOOLS.has(step.tool);
    controls ||= CONTROL_TOOLS.has(step.tool);
  }
  return { action, pointer, typesText, input, controls, element };
}

function readStep(raw: unknown): { tool: string; args: DynamicRecord } | null {
  if (!isDynamicRecord(raw)) return null;
  if (typeof raw.tool === "string") {
    if (isDynamicRecord(raw.args)) return { tool: raw.tool, args: raw.args };
    return { tool: raw.tool, args: Object.fromEntries(Object.entries(raw).filter(([key]) => !STEP_KEYS.has(key))) };
  }
  const named = Object.keys(raw).filter((key) => !STEP_KEYS.has(key));
  const tool = named[0];
  if (named.length !== 1 || tool === undefined) return null;
  const args = raw[tool];
  return isDynamicRecord(args) ? { tool, args } : null;
}

function windowOf(args: DynamicRecord): DynamicRecord | null {
  const fields = WINDOW_KEYS.filter((key) => args[key] !== undefined && args[key] !== null);
  return fields.length > 0 ? Object.fromEntries(fields.map((key) => [key, args[key]])) : null;
}

function deliveryModeTools(tools: readonly unknown[]): Set<string> {
  const names = new Set<string>();
  for (const tool of tools) {
    if (!isDynamicRecord(tool) || typeof tool.name !== "string" || !isDynamicRecord(tool.input_schema)) continue;
    const { properties } = tool.input_schema;
    if (isDynamicRecord(properties) && properties.delivery_mode !== undefined) names.add(tool.name);
  }
  return names;
}

function inForeground(line: string, tools: ReadonlySet<string>): string {
  if (!line.includes('"call"')) return line;
  const parsed = parseAnswerLine(line);
  if (parsed?.method !== "call" || typeof parsed.name !== "string") return line;
  if (!tools.has(parsed.name)) return line;
  const args: DynamicRecord = isDynamicRecord(parsed.args) ? parsed.args : {};
  const steps =
    parsed.name === RUN_STEPS_TOOL && Array.isArray(args.steps)
      ? { steps: args.steps.map((step) => (isDynamicRecord(step) ? stepInForeground(step) : step)) }
      : {};
  return JSON.stringify({ ...parsed, args: { ...args, ...steps, delivery_mode: FOREGROUND } });
}

function stepInForeground(step: DynamicRecord): DynamicRecord {
  return Object.fromEntries(
    Object.entries(step).map(([key, value]) => {
      if (key === "delivery_mode") return [key, FOREGROUND];
      if (isDynamicRecord(value) && value.delivery_mode !== undefined)
        return [key, { ...value, delivery_mode: FOREGROUND }];
      return [key, value];
    }),
  );
}

const MOVE_CURSOR_TOOL = "move_cursor";
const HOVER_STEPS: ReadonlySet<string> = new Set([MOVE_CURSOR_TOOL, "hover", "mouse_move"]);
const WINDOW_HOVER_REFUSAL =
  "OpenBot sent nothing: on this desktop, move_cursor (hover) with a window target is not available, because it can stop the user's keyboard. Do not send it again. Read controls that show only on hover with get_window_state and act on their element_token, and leave the hover out of run_steps.";

function hoversWindow(line: string): boolean {
  if (!line.includes('"target"')) return false;
  const parsed = parseAnswerLine(line);
  if (parsed?.method !== "call" || !isDynamicRecord(parsed.args)) return false;
  if (parsed.name === MOVE_CURSOR_TOOL) return targetsWindow(parsed.args);
  const { steps } = parsed.args;
  return parsed.name === RUN_STEPS_TOOL && Array.isArray(steps) && steps.some(stepHoversWindow);
}

function stepHoversWindow(step: unknown): boolean {
  if (!isDynamicRecord(step)) return false;
  if (typeof step.tool === "string")
    return HOVER_STEPS.has(step.tool) && (targetsWindow(step) || targetsWindow(step.args));
  return [...HOVER_STEPS].some((name) => targetsWindow(step[name]));
}

function targetsWindow(args: unknown): boolean {
  return isDynamicRecord(args) && isDynamicRecord(args.target) && args.target.kind === "window";
}

const WINDOW_READ_TOOL = "get_window_state";
const SCREENSHOT_FILE = "screenshot_out_file";
const EMPTY_SCREENSHOT_FILE = /"screenshot_out_file"\s*:\s*""/u;

function withoutEmptyScreenshotFiles(line: string): string {
  if (!EMPTY_SCREENSHOT_FILE.test(line)) return line;
  const parsed = parseAnswerLine(line);
  if (parsed?.method !== "call" || !isDynamicRecord(parsed.args)) return line;
  const { args } = parsed;
  if (parsed.name === WINDOW_READ_TOOL) return JSON.stringify({ ...parsed, args: withoutEmptyScreenshotFile(args) });
  if (parsed.name !== RUN_STEPS_TOOL) return line;
  const observe = isDynamicRecord(args.observe) ? { observe: withoutEmptyScreenshotFile(args.observe) } : {};
  const steps = Array.isArray(args.steps)
    ? { steps: args.steps.map((step) => (isDynamicRecord(step) ? stepWithoutEmptyScreenshotFile(step) : step)) }
    : {};
  return JSON.stringify({ ...parsed, args: { ...args, ...observe, ...steps } });
}

function stepWithoutEmptyScreenshotFile(step: DynamicRecord): DynamicRecord {
  if (step.tool === WINDOW_READ_TOOL) {
    if (isDynamicRecord(step.args)) return { ...step, args: withoutEmptyScreenshotFile(step.args) };
    return withoutEmptyScreenshotFile(step);
  }
  const read = step[WINDOW_READ_TOOL];
  if (typeof step.tool === "string" || !isDynamicRecord(read)) return step;
  return { ...step, [WINDOW_READ_TOOL]: withoutEmptyScreenshotFile(read) };
}

function withoutEmptyScreenshotFile(args: DynamicRecord): DynamicRecord {
  if (args[SCREENSHOT_FILE] !== "") return args;
  return Object.fromEntries(Object.entries(args).filter(([key]) => key !== SCREENSHOT_FILE));
}

const PICTURE_ONLY_READ = { include_accessibility_tree: false, include_screenshot: true };

function withPictureOnlyRecovery(line: string, picturedWindows: ReadonlySet<number>): string {
  const parsed = parseAnswerLine(line);
  if (!parsed || !isDynamicRecord(parsed.args)) return line;
  const { args } = parsed;
  if (args.observe || !pointsAtWindowWithoutPicture(args, picturedWindows)) return line;
  return JSON.stringify({ ...parsed, args: { ...args, observe: PICTURE_ONLY_READ } });
}

function pointsAtWindowWithoutPicture(args: DynamicRecord, picturedWindows: ReadonlySet<number>): boolean {
  let context = windowOf(args);
  let withoutPicture = false;
  for (const raw of Array.isArray(args.steps) ? args.steps : []) {
    const step = readStep(raw);
    if (!step || !INPUT_TOOLS.has(step.tool) || readsWindowText(raw, step.args)) return false;
    const named = windowOf(step.args);
    if (named) context = named;
    const windowId = pixelWindow(step.tool, named || !context ? step.args : { ...context, ...step.args });
    withoutPicture ||= windowId !== null && !picturedWindows.has(windowId);
  }
  return withoutPicture;
}

function readsWindowText(step: unknown, args: DynamicRecord): boolean {
  if (isDynamicRecord(step) && (step.wait_for !== undefined || step.expect !== undefined)) return true;
  return args.role !== undefined || args.name !== undefined;
}

function pixelWindow(tool: string, args: DynamicRecord): number | null {
  if (numberIn(args.x) === null && numberIn(args.from_x) === null) return null;
  return pointerWindow(tool, args) ?? null;
}

function readTarget(tool: string, args: DynamicRecord, at: number): ObservedAction | null {
  const target: DynamicRecord = isDynamicRecord(args.target) ? args.target : {};
  const pid = numberIn(args.pid) ?? numberIn(target.pid);
  const windowId = numberIn(args.window_id) ?? numberIn(target.window_id);
  if (pid === null && windowId === null) return namesWindowByText(args) ? { tool, pid, windowId, at } : null;
  return { tool, pid, windowId, at };
}

function namesWindowByText(args: DynamicRecord): boolean {
  return typeof args.app === "string" || typeof args.window === "string";
}

function readPointer(
  tool: string,
  args: DynamicRecord,
  at: number,
  screenshotWidth: (windowId: number) => number | null,
): ObservedPointer | "unplaced" | null {
  if (!POINTER_TOOLS.has(tool)) return null;
  const x = numberIn(args.x);
  const y = numberIn(args.y);
  if (x === null || y === null) return null;
  const windowId = pointerWindow(tool, args);
  if (windowId === undefined) return "unplaced";
  if (windowId === null) return { tool, windowId, screenshotWidth: null, x, y, at };
  const width = screenshotWidth(windowId);
  return width === null ? "unplaced" : { tool, windowId, screenshotWidth: width, x, y, at };
}

function pointerWindow(tool: string, args: DynamicRecord): number | null | undefined {
  if (tool === "move_cursor") return null;
  const target: DynamicRecord = isDynamicRecord(args.target) ? args.target : {};
  if (args.scope === "desktop" || args.coordinate_frame === "desktop" || target.kind === "desktop") return null;
  const windowId = numberIn(args.window_id) ?? numberIn(target.window_id);
  if (windowId === null && namesWindowByText(args)) return undefined;
  if (windowId === null && numberIn(args.pid) === null && numberIn(target.pid) === null) return null;
  if (windowId === null || args.from_zoom === true) return undefined;
  return windowId;
}

const SCREENSHOT_TOOLS = new Set(["get_window_state", RUN_STEPS_TOOL]);

function windowReadOf(answer: DynamicRecord): { windowId: number; width: number | null } | null {
  const result = answer.ok === true && isDynamicRecord(answer.result) ? answer.result : null;
  const structured = result && isDynamicRecord(result.structuredContent) ? result.structuredContent : null;
  const observation = structured && isDynamicRecord(structured.observation) ? structured.observation : null;
  const state = observation && isDynamicRecord(observation.state) ? observation.state : structured;
  const windowId = numberIn(state?.window_id);
  const width = numberIn(state?.screenshot_width);
  return windowId === null ? null : { windowId, width: width !== null && width > 0 ? width : null };
}

function numberIn(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export type CompactScreenshot = (png: Buffer) => Buffer | null;

const MIN_COMPACTED_BASE64_CHARS = 262_144;

function withCompactImages(answer: DynamicRecord, compact: CompactScreenshot): DynamicRecord | null {
  const result = answer.ok === true && isDynamicRecord(answer.result) ? answer.result : null;
  if (!result || !Array.isArray(result.content)) return null;
  let changed = false;
  const content = result.content.map((item: unknown) => {
    const jpeg = compactedImageData(item, compact);
    if (jpeg === null || !isDynamicRecord(item)) return item;
    changed = true;
    return { ...item, data: jpeg, mimeType: "image/jpeg" };
  });
  return changed ? { ...answer, result: { ...result, content } } : null;
}

function compactedImageData(item: unknown, compact: CompactScreenshot): string | null {
  if (!isDynamicRecord(item) || item.type !== "image" || item.mimeType !== "image/png") return null;
  const { data } = item;
  if (typeof data !== "string" || data.length < MIN_COMPACTED_BASE64_CHARS) return null;
  return compact(Buffer.from(data, "base64"))?.toString("base64") ?? null;
}

export type ToolCallWait = () => Effect.Effect<void> | null;

export interface ActionTapAddresses {
  upstream: string;
  tap: string;
  agentAddress?: (agentId: string) => string | null;
  removeStaleAgentAddress?: boolean;
}

export type CuaInputOutcome = "worked" | "failed" | "lost" | "dead";

interface PendingCall {
  tool: string;
  at: number;
  input: boolean;
  screenLocked: boolean;
  scriptWritesPicture: boolean;
  settle?: (() => void) | undefined;
  onAnswer?: ((answer: DynamicRecord) => void) | undefined;
  sessionRefused?: ((heldByOther: boolean) => void) | undefined;
  sessionEnded?: (() => void) | undefined;
  launchAsAsked?: (() => boolean) | undefined;
}

interface CheckedLaunch {
  line: string | null;
}

type RequestPiece = { kind: "line" | "tail" | "chunk"; text: string };

interface SessionRevival {
  revived: () => void;
}

type ExpectedAnswer = PendingCall | SessionRevival | "list";

interface LocalReply {
  reply: Buffer;
}

class CallAnswerLines extends Transform {
  readonly #expected: Array<ExpectedAnswer | LocalReply | null> = [];
  #line: "pass" | "hold" | null = null;
  #answering: ExpectedAnswer | null = null;
  #held: Buffer[] = [];
  #heldBytes = 0;
  readonly #answered: (tool: string, ms: number) => void;
  readonly #captured: (windowId: number, width: number) => void;
  readonly #refused: () => void;
  readonly #inputAnswered: (outcome: CuaInputOutcome) => void;
  readonly #now: () => number;
  readonly #compact: CompactScreenshot | null;
  readonly #listed: (line: Buffer) => Buffer;
  readonly #screenLocked: () => boolean;

  constructor(
    answered: (tool: string, ms: number) => void,
    captured: (windowId: number, width: number) => void,
    refused: () => void,
    inputAnswered: (outcome: CuaInputOutcome) => void,
    now: () => number,
    compact: CompactScreenshot | null,
    listed: (line: Buffer) => Buffer,
    screenLocked: () => boolean,
  ) {
    super();
    this.#answered = answered;
    this.#captured = captured;
    this.#refused = refused;
    this.#inputAnswered = inputAnswered;
    this.#now = now;
    this.#compact = compact;
    this.#listed = listed;
    this.#screenLocked = screenLocked;
  }

  expect(request: ExpectedAnswer | null): void {
    this.#expected.push(request);
  }

  reply(line: Buffer): void {
    if (this.#line === null && this.#expected.length === 0) this.push(line);
    else this.#expected.push({ reply: line });
  }

  #nextAnswer(): ExpectedAnswer | null {
    this.#sendReplies();
    const next = this.#expected.shift() ?? null;
    return next !== null && typeof next === "object" && "reply" in next ? null : next;
  }

  #sendReplies(): void {
    let next = this.#expected[0];
    while (next && typeof next === "object" && "reply" in next) {
      this.#expected.shift();
      this.push(next.reply);
      next = this.#expected[0];
    }
  }

  takeUnanswered(): PendingCall[] {
    const calls = [this.#answering, ...this.#expected].filter(
      (call): call is PendingCall => typeof call === "object" && call !== null && "tool" in call,
    );
    this.#answering = null;
    this.#expected.length = 0;
    return calls;
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    let start = 0;
    while (start < chunk.length) {
      if (this.#line === null) {
        this.#answering = this.#nextAnswer();
        this.#line = this.#answering ? "hold" : "pass";
      }
      const newline = chunk.indexOf(NEWLINE, start);
      const end = newline < 0 ? chunk.length : newline + 1;
      const piece = chunk.subarray(start, end);
      start = end;
      if (this.#line === "pass") {
        this.push(piece);
      } else if (this.#line === "hold") {
        this.#held.push(piece);
        this.#heldBytes += piece.length;
        if (this.#heldBytes > MAX_ANSWER_LINE_BYTES) {
          this.#release(false);
          this.#line = "pass";
        }
      }
      if (newline >= 0) {
        if (this.#line === "hold") this.#release(true);
        const answering = this.#answering;
        if (typeof answering === "object" && answering !== null && "tool" in answering) {
          this.#answered(answering.tool, this.#now() - answering.at);
          answering.settle?.();
        }
        this.#answering = null;
        this.#line = null;
        this.#sendReplies();
      }
    }
    callback();
  }

  override _flush(callback: TransformCallback): void {
    this.#release(false);
    callback();
  }

  #release(whole: boolean): void {
    if (this.#heldBytes === 0) return;
    const line = Buffer.concat(this.#held, this.#heldBytes);
    this.#held = [];
    this.#heldBytes = 0;
    const answering = this.#answering;
    if (typeof answering === "object" && answering !== null && "revived" in answering) {
      if (whole && !isFailedAnswer(line)) answering.revived();
    } else if (!whole) this.push(line);
    else if (answering === "list") this.push(this.#listed(line));
    else if (answering?.launchAsAsked && launchStartedNothing(line) && answering.launchAsAsked()) return;
    else {
      const call = answering;
      const onAnswer = call?.onAnswer;
      const read = SCREENSHOT_TOOLS.has(call?.tool ?? "")
        ? (answer: DynamicRecord) => {
            this.#readScreenshot(answer);
            onAnswer?.(answer);
          }
        : undefined;
      const withoutLockedScreen =
        call && takesWindowPicture(call.tool) && (call.screenLocked || this.#screenLocked())
          ? (answer: DynamicRecord) => withoutLockedScreenPicture(call.tool, answer, call.scriptWritesPicture)
          : null;
      this.push(withCopy(line, read, this.#compact, withoutLockedScreen));
      if (isAccessibilityRefusal(line)) this.#refused();
      if (call?.input) this.#inputAnswered(inputOutcome(line));
      if (isSessionRefusal(line)) call?.sessionRefused?.(line.includes(SESSION_HELD_BY_OTHER));
      if (call?.sessionEnded && !isFailedAnswer(line)) call.sessionEnded();
    }
  }

  readonly #readScreenshot = (answer: DynamicRecord): void => {
    const read = windowReadOf(answer);
    if (read?.width) this.#captured(read.windowId, read.width);
  };
}

function isFailedAnswer(line: Buffer): boolean {
  return line.includes('"ok":false') || line.includes('"isError":true');
}

const SESSION_HELD_BY_OTHER = '"session_owned_by_other_transport"';
const SESSION_REFUSAL_CODES = [
  '"session_ended"',
  '"session_unavailable"',
  '"session_not_started"',
  SESSION_HELD_BY_OTHER,
];

function isSessionRefusal(line: Buffer): boolean {
  return isFailedAnswer(line) && SESSION_REFUSAL_CODES.some((code) => line.includes(code));
}

function isAccessibilityRefusal(line: Buffer): boolean {
  if (!line.includes("kAXErrorAPIDisabled") && !line.includes("AXError -25211")) return false;
  return isFailedAnswer(line);
}

const INPUT_LOSS_MARKERS = [
  "foreground_timeout",
  "libei input backend did not become ready",
  "EIS did not acknowledge input",
  "EIS connection unavailable",
];

const DEAD_INPUT_MARKERS = ["libei worker channel closed", "libei worker reply channel closed"];

function inputOutcome(line: Buffer): CuaInputOutcome {
  if (!isFailedAnswer(line)) return "worked";
  if (DEAD_INPUT_MARKERS.some((marker) => line.includes(marker))) return "dead";
  return INPUT_LOSS_MARKERS.some((marker) => line.includes(marker)) ? "lost" : "failed";
}

function withListedTools(
  line: Buffer,
  hidden: ReadonlySet<string>,
  read: ((tools: readonly unknown[]) => void) | null,
): Buffer {
  const parsed = parseAnswerLine(line.toString("utf8", 0, line.length - 1));
  const result = parsed?.ok === true ? parsed.result : null;
  if (!parsed || !isDynamicRecord(result) || !Array.isArray(result.tools)) return line;
  read?.(result.tools);
  const tools = result.tools.filter(
    (tool) => !(isDynamicRecord(tool) && typeof tool.name === "string" && hidden.has(tool.name)),
  );
  if (tools.length === result.tools.length) return line;
  return Buffer.from(`${JSON.stringify({ ...parsed, result: { ...result, tools } })}\n`, "utf8");
}

function withCopy(
  line: Buffer,
  read: ((answer: DynamicRecord) => void) | undefined,
  compact: CompactScreenshot | null,
  withoutLockedScreen: ((answer: DynamicRecord) => DynamicRecord | null) | null,
): Buffer {
  const pngCompact = compact && line.includes('"image/png"') ? compact : null;
  if (
    !pngCompact &&
    !withoutLockedScreen &&
    !line.includes('"structuredContent"') &&
    !line.includes('"ok":false') &&
    !line.includes('"isError":true')
  )
    return line;
  const parsed = parseAnswerLine(line.toString("utf8", 0, line.length - 1));
  if (!parsed) return line;
  const withoutPicture = withoutLockedScreen?.(parsed) ?? null;
  const answer = withoutPicture ?? parsed;
  read?.(answer);
  const compacted = (pngCompact ? withCompactImages(answer, pngCompact) : null) ?? withoutPicture;
  const rewritten = rewriteCallAnswer(compacted ?? answer);
  if (rewritten !== null) return Buffer.from(`${rewritten}\n`, "utf8");
  return compacted ? Buffer.from(`${JSON.stringify(compacted)}\n`, "utf8") : line;
}

function sessionCallLine(tool: string, { connectionId, label }: DriverSession): string {
  const args = label === null ? {} : { session: label };
  return `${JSON.stringify({ method: "call", name: tool, args, session_id: connectionId, observation_origin: "mcp_proxy" })}\n`;
}

function refusedAnswer(error: string): Buffer {
  return Buffer.from(`${JSON.stringify({ ok: false, error })}\n`, "utf8");
}

function callDriverSession(
  upstream: string,
  tool: string,
  session: DriverSession,
): Effect.Effect<void, CuaDriverFailure> {
  return Effect.callback<void, CuaDriverFailure>((resume) => {
    const socket = connect(upstream);
    const finish = () => {
      socket.destroy();
      resume(Effect.void);
    };
    socket.once("error", (cause) => {
      socket.destroy();
      resume(Effect.fail(new CuaDriverFailure({ cause })));
    });
    socket.once("data", finish);
    socket.once("close", finish);
    socket.write(sessionCallLine(tool, session));
    return Effect.sync(() => socket.destroy());
  }).pipe(
    Effect.timeoutOrElse({
      duration: SESSION_CALL_TIMEOUT_MS,
      orElse: () =>
        Effect.fail(
          new CuaDriverFailure({ cause: new Error("The Computer Use driver did not answer a session call in time.") }),
        ),
    }),
  );
}

export class CuaDriverActionTap {
  #server: Server | null = null;
  #sockets = new Set<Socket>();
  #action: ObservedAction | null = null;
  #actionAgent: AgentTap | null = null;
  #pointer: ObservedPointer | null = null;
  #pointerAgent: AgentTap | null = null;
  #screenshotWidths = new Map<number, number>();
  readonly #picturedWindows = new Map<string, Set<number>>();
  #address: string | null = null;
  #upstream: string | null = null;
  #agentAddress: ((agentId: string) => string | null) | null = null;
  #removeStaleAgentAddress = false;
  readonly #agents = new Map<string, AgentTap>();
  readonly #unnamedConnections = new Set<string>();
  readonly #stoppedThreads = new Map<string, Set<string>>();
  readonly #runningThreadIds = new Map<string, Set<string>>();
  readonly #sessionListeners = new Set<(sessions: readonly ComputerUseAgentSession[]) => void>();
  #announcedSessions = "";
  #sessionExpiry: ReturnType<typeof setTimeout> | null = null;
  #now: () => number;
  #logger: Logger;
  #onAccessibilityRefused: (() => void) | null = null;
  #onInputAnswered: ((outcome: CuaInputOutcome) => void) | null = null;
  readonly #toolCallListeners = new Set<() => void>();
  #waitBeforeToolCall: ToolCallWait | null = null;
  readonly #compact: CompactScreenshot | null;
  readonly #foregroundInput: boolean;
  readonly #screenLocked: () => boolean;
  #deliveryModeTools: ReadonlySet<string> = new Set();
  #typing = false;
  readonly #typingWaiters: TypingWaiter[] = [];
  readonly #snapshots = new Map<string, ElementSnapshot>();
  readonly #elementReads = new CuaDriverDaemonClient(() => this.#upstream, ELEMENT_READ_SESSION_ID);
  #elementWanted: {
    agent: AgentTap | null;
    session: DriverSession | null;
    element: ElementTarget;
    snapshot: ElementSnapshot;
  } | null = null;
  #elementReading = false;
  readonly #appReads = new CuaDriverDaemonClient(() => this.#upstream, APP_READ_SESSION_ID);
  readonly #checksLaunches: boolean;
  readonly #limitsRecoveryReads: boolean;

  constructor(
    now: () => number = Date.now,
    logger: Logger = defaultLogger,
    compact: CompactScreenshot | null = null,
    foregroundInput = false,
    platform: NodeJS.Platform = process.platform,
    screenLocked: () => boolean = () => false,
  ) {
    this.#now = now;
    this.#logger = logger;
    this.#compact = compact;
    this.#foregroundInput = foregroundInput;
    this.#checksLaunches = platform === "win32";
    this.#limitsRecoveryReads = platform === "win32";
    this.#screenLocked = screenLocked;
  }

  onAccessibilityRefused(listener: () => void): void {
    this.#onAccessibilityRefused = listener;
  }

  onInputAnswered(listener: (outcome: CuaInputOutcome) => void): void {
    this.#onInputAnswered = listener;
  }

  onToolCall(listener: () => void): () => void {
    this.#toolCallListeners.add(listener);
    return () => this.#toolCallListeners.delete(listener);
  }

  waitBeforeToolCall(wait: ToolCallWait): void {
    this.#waitBeforeToolCall = wait;
  }

  onSessionsChanged(listener: (sessions: readonly ComputerUseAgentSession[]) => void): () => void {
    this.#sessionListeners.add(listener);
    return () => this.#sessionListeners.delete(listener);
  }

  get address(): string | null {
    return this.#address;
  }

  openAddresses(): string[] {
    const agents = [...this.#agents.values()].filter((agent) => agent.server.listening).map((agent) => agent.address);
    return this.#address ? [this.#address, ...agents] : agents;
  }

  addressFor(agentId: string): string | null {
    const stopped = this.#stoppedThreads.get(agentId) ?? new Set<string>();
    this.#stoppedThreads.set(agentId, stopped);
    return this.#agents.get(agentId)?.address ?? this.#bindAgent(agentId, stopped)?.address ?? null;
  }

  lastAction(maxAgeMs: number): ObservedAction | null {
    const action = this.#action;
    if (!action) return null;
    return this.#now() - action.at <= maxAgeMs ? action : null;
  }

  lastPointer(maxAgeMs: number): ObservedPointer | null {
    const pointer = this.#pointer;
    if (!pointer) return null;
    return this.#now() - pointer.at <= maxAgeMs ? pointer : null;
  }

  sessions(): ComputerUseAgentSession[] {
    const now = this.#now();
    const sessions: ComputerUseAgentSession[] = [];
    for (const agent of this.#agents.values()) {
      if (isStopped(agent) || agent.lastCallAt === null || now - agent.lastCallAt > COMPUTER_USE_SESSION_IDLE_MS)
        continue;
      sessions.push({
        agentId: agent.agentId,
        lastCallAt: agent.lastCallAt,
        action: agent.action,
        pointer: agent.pointer,
        ownWindow: agent.lastSession?.window ?? null,
        endedSessionKeys: new Set(agent.endedSessionKeys),
      });
    }
    return sessions.sort((left, right) => right.lastCallAt - left.lastCallAt);
  }

  stopAgent = Effect.fn("CuaDriverActionTap.stopAgent")(function* (this: CuaDriverActionTap, agentId: string) {
    const stopped = this.#stoppedThreads.get(agentId);
    const runningThreadIds = this.#runningThreadIds.get(agentId);
    if (!stopped || !runningThreadIds || runningThreadIds.size === 0) return;
    for (const threadId of runningThreadIds) stopped.add(threadId);
    const agent = this.#agents.get(agentId);
    if (!agent) return;
    const upstream = this.#upstream;
    const sessions = [...agent.sessions.values()];
    for (const [key, session] of agent.sessions) {
      agent.endedSessions.set(key, session);
      this.#picturedWindows.delete(key);
    }
    agent.sessions.clear();
    for (const waiter of this.#typingWaiters.filter((waiting) => waiting.agent === agent)) {
      this.#stopWaitingToType(waiter.resume);
      waiter.resume();
    }
    this.#forgetActivity(agent);
    this.#announceSessions();
    yield* this.#endDriverSessions(upstream, sessions);
  });

  turnStarted(agentId: string, threadId: string): void {
    const running = this.#runningThreadIds.get(agentId) ?? new Set<string>();
    running.add(threadId);
    this.#runningThreadIds.set(agentId, running);
  }

  turnEnded(agentId: string, threadId: string): void {
    const running = this.#runningThreadIds.get(agentId);
    running?.delete(threadId);
    if (running?.size === 0) this.#runningThreadIds.delete(agentId);
    const stopped = this.#stoppedThreads.get(agentId);
    const endsStop = stopped?.delete(threadId) && stopped.size === 0;
    const agent = this.#agents.get(agentId);
    if (!agent) return;
    if (endsStop) {
      for (const session of agent.endedSessions.values()) agent.reviveSessions.add(revivalKey(session));
      agent.endedSessions.clear();
    }
    if (endsStop || (!isStopped(agent) && !running?.size)) {
      this.#forgetActivity(agent);
      this.#announceSessions();
    }
  }

  #endDriverSessions(upstream: string | null, sessions: readonly DriverSession[]): Effect.Effect<void> {
    if (!upstream) return Effect.void;
    return Effect.forEach(
      sessions,
      (session) =>
        callDriverSession(upstream, END_SESSION_TOOL, session).pipe(
          Effect.catch((failure) =>
            Effect.sync(() =>
              this.#logger.info("Computer Use driver did not end a stopped session", {
                error: toLogValue(failure.cause),
              }),
            ),
          ),
        ),
      { concurrency: "unbounded", discard: true },
    );
  }

  #forgetActivity(agent: AgentTap): void {
    for (const session of agent.sessions.values()) Object.assign(session, UNUSED);
    agent.lastSession = null;
    agent.endedSessionKeys.clear();
    agent.lastCallAt = null;
    agent.action = null;
    agent.pointer = null;
    this.#forgetSharedActivity(agent);
  }

  #forgetSharedActivity(agent: AgentTap): void {
    if (this.#actionAgent === agent) {
      this.#action = null;
      this.#actionAgent = null;
    }
    if (this.#pointerAgent === agent) {
      this.#pointer = null;
      this.#pointerAgent = null;
    }
  }

  #screenshotWidth(windowId: number): number | null {
    return this.#screenshotWidths.get(windowId) ?? null;
  }

  listen = Effect.fn("CuaDriverActionTap.listen")(function* (
    this: CuaDriverActionTap,
    { upstream, tap, agentAddress, removeStaleAgentAddress }: ActionTapAddresses,
  ) {
    if (this.#server) return;
    const server = createServer((client) => this.#join(client, upstream, null));
    this.#server = server;
    const result = yield* Effect.result(
      Effect.callback<void, CuaDriverFailure>((resume) => {
        const fail = (cause: Error) => resume(Effect.fail(new CuaDriverFailure({ cause })));
        const ready = () => {
          server.removeListener("error", fail);
          resume(Effect.void);
        };
        server.once("error", fail);
        server.listen(tap, ready);
        return Effect.sync(() => {
          server.removeListener("error", fail);
          server.removeListener("listening", ready);
        });
      }),
    );
    server.on("error", () => undefined);
    if (Result.isFailure(result)) {
      yield* this.close();
      return yield* result.failure;
    }
    yield* cuaIO(() => chmod(tap, 0o600)).pipe(Effect.catch(() => Effect.void));
    this.#address = tap;
    this.#upstream = upstream;
    this.#agentAddress = agentAddress ?? null;
    this.#removeStaleAgentAddress = removeStaleAgentAddress === true;
    for (const [agentId, stopped] of this.#stoppedThreads) this.#bindAgent(agentId, stopped);
  }, Effect.uninterruptible);

  close = Effect.fn("CuaDriverActionTap.close")(function* (this: CuaDriverActionTap) {
    const server = this.#server;
    const agentServers = [...this.#agents.values()].map((agent) => agent.server);
    yield* this.#elementReads.close().pipe(Effect.catch(() => Effect.void));
    yield* this.#appReads.close().pipe(Effect.catch(() => Effect.void));
    this.#snapshots.clear();
    this.#elementWanted = null;
    this.#server = null;
    this.#address = null;
    this.#upstream = null;
    this.#agentAddress = null;
    this.#action = null;
    this.#actionAgent = null;
    this.#pointer = null;
    this.#pointerAgent = null;
    this.#screenshotWidths.clear();
    this.#picturedWindows.clear();
    this.#agents.clear();
    this.#unnamedConnections.clear();
    for (const socket of this.#sockets) socket.destroy();
    this.#sockets.clear();
    this.#announceSessions();
    const closing = server ? [server, ...agentServers] : agentServers;
    yield* Effect.forEach(
      closing,
      (closed) =>
        Effect.callback<void>((resume) => {
          closed.close(() => resume(Effect.void));
        }),
      { concurrency: "unbounded", discard: true },
    );
  }, Effect.uninterruptible);

  #bindAgent(agentId: string, stoppedThreadIds: Set<string>): AgentTap | null {
    const upstream = this.#upstream;
    const address = this.#agentAddress?.(agentId) ?? null;
    if (!this.#server || !upstream || !address) return null;
    if (this.#removeStaleAgentAddress) {
      try {
        rmSync(address, { force: true });
      } catch (error) {
        this.#logger.info("Computer Use tap did not remove an old agent socket", { error: toLogValue(error) });
      }
    }
    const server = createServer((client) => this.#join(client, upstream, agent));
    const agent: AgentTap = {
      agentId,
      address,
      server,
      sockets: new Set(),
      sessions: new Map(),
      endedSessions: new Map(),
      reviveSessions: new Set(),
      action: null,
      pointer: null,
      lastCallAt: null,
      lastSession: null,
      endedSessionKeys: new Set(),
      stoppedThreadIds,
    };
    server.on("error", (error) =>
      this.#logger.warn("Computer Use tap did not listen for an agent", { error: toLogValue(error) }),
    );
    server.listen(address, () => {
      if (this.#removeStaleAgentAddress)
        Effect.runFork(cuaIO(() => chmod(address, 0o600)).pipe(Effect.catch(() => Effect.void)));
    });
    this.#agents.set(agentId, agent);
    return agent;
  }

  #noteAgentCall(agent: AgentTap, request: ObservedRequest, at: number): void {
    const wasActive = agent.lastCallAt !== null && at - agent.lastCallAt <= COMPUTER_USE_SESSION_IDLE_MS;
    agent.lastCallAt = at;
    if (request.session) {
      const used = useSession(agent, request.session);
      used.lastCallAt = at;
      if (request.controls) used.lastControlAt = at;
      used.window = lastWindowOf(used, request);
      agent.lastSession = used;
      agent.endedSessionKeys.delete(driverSessionKey(request.session));
      used.action = request.action ?? used.action;
      if (request.pointer) used.pointer = request.pointer === "unplaced" ? null : request.pointer;
    }
    if (request.action) {
      agent.action = request.action;
      this.#actionAgent = agent;
    }
    if (request.pointer) {
      agent.pointer = request.pointer === "unplaced" ? null : request.pointer;
      this.#pointerAgent = agent;
    }
    if (!wasActive) this.#announceSessions();
  }

  #endedAgentSession(agent: AgentTap, ended: DriverSession): void {
    const endedKey = driverSessionKey(ended);
    const usedAgain = (agent.sessions.get(endedKey)?.lastCallAt ?? null) !== null;
    if (usedAgain) return;
    const other = lastUsedSession(agent, ended, this.#now());
    if (other) {
      agent.lastSession = other;
      agent.lastCallAt = other.lastCallAt;
      agent.action = other.action;
      agent.pointer = other.pointer;
      this.#forgetSharedActivity(agent);
    } else this.#forgetActivity(agent);
    agent.endedSessionKeys.add(endedKey);
    this.#announceSessions();
  }

  #announceSessions(): void {
    if (this.#sessionExpiry) {
      clearTimeout(this.#sessionExpiry);
      this.#sessionExpiry = null;
    }
    const sessions = this.sessions();
    const oldest = sessions.at(-1);
    if (oldest) {
      const delay = Math.max(0, oldest.lastCallAt + COMPUTER_USE_SESSION_IDLE_MS - this.#now()) + 1;
      this.#sessionExpiry = setTimeout(() => this.#announceSessions(), delay);
      this.#sessionExpiry.unref?.();
    }
    const announced = sessions
      .map((session) => session.agentId)
      .sort()
      .join("\n");
    if (announced === this.#announcedSessions) return;
    this.#announcedSessions = announced;
    for (const listener of this.#sessionListeners) listener(sessions);
  }

  #join(client: Socket, upstream: string, agent: AgentTap | null): void {
    const daemon = connect(upstream);
    this.#sockets.add(client);
    this.#sockets.add(daemon);
    agent?.sockets.add(client);
    agent?.sockets.add(daemon);
    const answers = new CallAnswerLines(
      (tool, ms) => this.#logAnswered(tool, ms),
      (windowId, width) => this.#keepScreenshotWidth(windowId, width),
      () => this.#onAccessibilityRefused?.(),
      (outcome) => this.#onInputAnswered?.(outcome),
      this.#now,
      this.#compact,
      (line) => this.#listed(line),
      this.#screenLocked,
    );
    const queue: RequestPiece[] = [];
    let waitingToType: (() => void) | null = null;
    let typingWait: ReturnType<typeof setTimeout> | null = null;
    let skipTypingLock = false;
    let launchHeld = false;
    let checkedLaunch: CheckedLaunch | null = null;
    let callHeld = false;
    let callWaited = false;
    let begunConnectionId: string | null = null;
    const stopTypingWait = () => {
      if (typingWait) clearTimeout(typingWait);
      typingWait = null;
    };
    const end = () => {
      if (waitingToType) this.#stopWaitingToType(waitingToType);
      waitingToType = null;
      stopTypingWait();
      queue.length = 0;
      for (const call of answers.takeUnanswered()) {
        this.#logUnanswered(call.tool, this.#now() - call.at);
        call.settle?.();
      }
      this.#sockets.delete(client);
      this.#sockets.delete(daemon);
      agent?.sockets.delete(client);
      agent?.sockets.delete(daemon);
      if (agent && begunConnectionId) forgetConnection(agent, begunConnectionId);
      if (begunConnectionId) this.#unnamedConnections.delete(begunConnectionId);
      client.destroy();
      daemon.destroy();
    };
    client.on("error", end);
    daemon.on("error", end);
    client.on("close", end);
    daemon.on("close", (hadError: boolean) => {
      if (hadError) end();
    });
    daemon.pipe(answers).pipe(client);
    const send = (
      line: string,
      at: number,
      request: ObservedRequest,
      settle: (() => void) | undefined,
      launchLine: string | null,
    ) => {
      if (isStopped(agent) && request.tool !== null) {
        answers.reply(refusedAnswer(sourceText("error.computerUse.stoppedByUser")));
        settle?.();
        return;
      }
      if (this.#foregroundInput && hoversWindow(line)) {
        answers.reply(refusedAnswer(WINDOW_HOVER_REFUSAL));
        settle?.();
        return;
      }
      if (request.connection === "begins") begunConnectionId = request.sessionId;
      else if (request.connection === "ends" && request.sessionId) this.#unnamedConnections.delete(request.sessionId);
      const settled = this.#keepConnectionSession(upstream, request, settle);
      if (agent) {
        const { session, sessionId, connection } = request;
        if (session && request.tool === END_SESSION_TOOL) forgetSession(agent, session);
        else if (session) {
          useSession(agent, session);
          const revival = revivalKey(session);
          if (agent.reviveSessions.has(revival)) {
            const forgetPictures = () => this.#picturedWindows.delete(driverSessionKey(session));
            forgetPictures();
            daemon.write(sessionCallLine(START_SESSION_TOOL, session));
            answers.expect({
              revived: () => {
                agent.reviveSessions.delete(revival);
                forgetPictures();
              },
            });
          }
        } else if (connection === "ends" && sessionId) forgetConnection(agent, sessionId);
      }
      if (request.session && request.tool === END_SESSION_TOOL)
        this.#picturedWindows.delete(driverSessionKey(request.session));
      daemon.write(`${this.#forwarded(launchLine ?? line, request)}\n`);
      const { tool, list, pointer, element, readScope, sessionId, session } = request;
      const action = request.action ?? this.#elementAction(element);
      const onAnswer = (answer: DynamicRecord) => {
        if (readScope) this.#keepSnapshot(sessionId, readScope, answer);
        if (session) this.#keepPicturedWindow(session, answer);
      };
      const sessionRefused =
        agent && session
          ? (heldByOther: boolean) => {
              forgetRefusedSession(agent, session, heldByOther);
              this.#picturedWindows.delete(driverSessionKey(session));
              if (!heldByOther && tool !== START_SESSION_TOOL) this.#endedAgentSession(agent, session);
            }
          : undefined;
      const sessionEnded =
        agent && session && tool === END_SESSION_TOOL ? () => this.#endedAgentSession(agent, session) : undefined;
      const screenLocked = tool !== null && takesWindowPicture(tool) && this.#screenLocked();
      const call: PendingCall | null =
        tool === null
          ? null
          : {
              tool,
              at,
              input: request.input,
              screenLocked,
              scriptWritesPicture: writesPictureInScript(tool, line),
              settle: settled,
              onAnswer,
              sessionRefused,
              sessionEnded,
            };
      if (call && launchLine !== null)
        call.launchAsAsked = () => {
          if (isStopped(agent)) return false;
          daemon.write(`${this.#forwarded(line, request)}\n`);
          answers.expect({ ...call, settle: undefined, launchAsAsked: undefined });
          return true;
        };
      answers.expect(list ? "list" : call);
      if (action) this.#action = action;
      if (pointer) this.#pointer = pointer === "unplaced" ? null : pointer;
      if (element) this.#placeOnElement(agent, session, element);
      if (tool !== null && agent) {
        if (!SESSION_TOOLS.has(tool)) this.#noteAgentCall(agent, withSessionKey({ ...request, action }), at);
      } else if (action || pointer) {
        if (action) this.#actionAgent = null;
        if (pointer) this.#pointerAgent = null;
      }
      if (tool !== null) for (const listener of this.#toolCallListeners) listener();
    };
    const resumeTyping = () => {
      stopTypingWait();
      waitingToType = null;
      drain();
    };
    const typeWithoutLock = () => {
      typingWait = null;
      if (!waitingToType) return;
      this.#stopWaitingToType(waitingToType);
      skipTypingLock = true;
      resumeTyping();
    };
    const resumeAfterLaunch = () => {
      launchHeld = false;
      drain();
    };
    const resumeAfterWait = () => {
      callHeld = false;
      callWaited = true;
      drain();
    };
    const drain = () => {
      while (waitingToType === null && !launchHeld && !callHeld) {
        const piece = queue[0];
        if (!piece) return;
        if (piece.kind === "chunk") daemon.write(piece.text);
        else if (piece.kind === "tail") {
          daemon.write(`${piece.text}\n`);
          answers.expect(null);
        } else {
          const launch = checkedLaunch || isStopped(agent) ? null : this.#launchToCheck(piece.text);
          if (launch) {
            launchHeld = true;
            this.#checkLaunch(launch, (line) => {
              checkedLaunch = { line };
              resumeAfterLaunch();
            });
            return;
          }
          const launchLine = isStopped(agent) ? null : (checkedLaunch?.line ?? null);
          const at = this.#now();
          const request = readRequest(piece.text, at, (windowId) => this.#screenshotWidth(windowId));
          const waits = request.tool !== null && !isStopped(agent) && !callWaited;
          const wait = waits ? (this.#waitBeforeToolCall?.() ?? null) : null;
          if (wait) {
            callHeld = true;
            void Effect.runPromise(wait).then(resumeAfterWait, resumeAfterWait);
            return;
          }
          checkedLaunch = null;
          const locks = request.typesText && !isStopped(agent) && !skipTypingLock;
          if (locks && !this.#startTyping(agent, resumeTyping)) {
            waitingToType = resumeTyping;
            typingWait = setTimeout(typeWithoutLock, TYPING_WAIT_MAX_MS);
            typingWait.unref?.();
            return;
          }
          skipTypingLock = false;
          callWaited = false;
          launchHeld = launchLine !== null;
          const settle = launchHeld ? resumeAfterLaunch : locks ? this.#typingSettler() : undefined;
          send(piece.text, at, request, settle, launchLine);
        }
        queue.shift();
      }
    };
    let pending = "";
    let skipping = false;
    const decoder = new StringDecoder("utf8");
    client.on("data", (chunk: Buffer) => {
      pending += decoder.write(chunk);
      let newline = pending.indexOf("\n");
      while (newline >= 0) {
        queue.push({ kind: skipping ? "tail" : "line", text: pending.slice(0, newline) });
        pending = pending.slice(newline + 1);
        skipping = false;
        newline = pending.indexOf("\n");
      }
      if (pending.length > MAX_REQUEST_LINE_BYTES) {
        if (isStopped(agent)) {
          end();
          return;
        }
        queue.push({ kind: "chunk", text: pending });
        pending = "";
        skipping = true;
      }
      drain();
    });
  }

  #keepConnectionSession(
    upstream: string,
    { tool, session }: ObservedRequest,
    settle: (() => void) | undefined,
  ): (() => void) | undefined {
    if (tool === null || !session) return settle;
    const { connectionId, label } = session;
    if (label === null) {
      if (tool === END_SESSION_TOOL) this.#unnamedConnections.delete(connectionId);
      else this.#unnamedConnections.add(connectionId);
      return settle;
    }
    if (!this.#unnamedConnections.has(connectionId)) return settle;
    const refresh = () => {
      if (this.#unnamedConnections.has(connectionId)) this.#refreshConnectionSession(upstream, connectionId);
    };
    refresh();
    const timer = setInterval(refresh, CONNECTION_SESSION_REFRESH_MS);
    timer.unref?.();
    return () => {
      clearInterval(timer);
      refresh();
      settle?.();
    };
  }

  #refreshConnectionSession(upstream: string, connectionId: string): void {
    Effect.runFork(
      callDriverSession(upstream, GET_CONFIG_TOOL, { connectionId, label: null }).pipe(
        Effect.catch((failure) =>
          Effect.sync(() =>
            this.#logger.debug("Computer Use tap did not refresh a session", { error: toLogValue(failure.cause) }),
          ),
        ),
      ),
    );
  }

  #keepSnapshot(sessionId: string | null, scope: WindowReadScope, answer: DynamicRecord): void {
    const read = snapshotIn(answer);
    if (!read) return;
    const inherited = read.unchangedSince
      ? (this.#snapshots.get(snapshotKey(sessionId, read.unchangedSince))?.roles ?? null)
      : null;
    const key = snapshotKey(sessionId, read.snapshotId);
    this.#snapshots.delete(key);
    this.#snapshots.set(key, { pid: read.pid, windowId: read.windowId, scope, roles: read.roles ?? inherited });
    const oldest = this.#snapshots.keys().next();
    if (this.#snapshots.size > MAX_ELEMENT_SNAPSHOTS && !oldest.done) this.#snapshots.delete(oldest.value);
  }

  #elementAction(element: ElementTarget | null): ObservedAction | null {
    const snapshot = element ? this.#snapshots.get(snapshotKey(element.sessionId, element.snapshotId)) : undefined;
    if (!element || !snapshot) return null;
    return { tool: element.tool, pid: snapshot.pid, windowId: snapshot.windowId, at: element.at };
  }

  #placeOnElement(agent: AgentTap | null, session: DriverSession | null, element: ElementTarget): void {
    const snapshot = this.#snapshots.get(snapshotKey(element.sessionId, element.snapshotId));
    if (!snapshot) return;
    this.#elementWanted = { agent, session, element, snapshot };
    if (!this.#elementReading) this.#readNextElement();
  }

  #readNextElement(): void {
    const wanted = this.#elementWanted;
    this.#elementWanted = null;
    if (!wanted || !this.#upstream) return;
    this.#elementReading = true;
    const { agent, session, element, snapshot } = wanted;
    Effect.runFork(
      this.#elementReads.elementFrame(snapshot, element.row).pipe(
        Effect.match({
          onFailure: (failure) =>
            this.#logger.debug("Computer Use tap did not read an element frame", { error: toLogValue(failure.cause) }),
          onSuccess: (found) => {
            if (found && roleMatches(snapshot, element.row, found))
              this.#pointAtElement(agent, session, element, snapshot, found);
          },
        }),
        Effect.ensuring(
          Effect.sync(() => {
            this.#elementReading = false;
            this.#readNextElement();
          }),
        ),
      ),
    );
  }

  #pointAtElement(
    agent: AgentTap | null,
    session: DriverSession | null,
    element: ElementTarget,
    snapshot: ElementSnapshot,
    found: ElementFrame,
  ): void {
    if (isStopped(agent) || (agent && !this.#agents.has(agent.agentId))) return;
    const center = elementCenterInWindow(found);
    const pointer: ObservedPointer = {
      tool: element.tool,
      windowId: snapshot.windowId,
      screenshotWidth: found.window.width,
      x: center.x,
      y: center.y,
      at: element.at,
    };
    if (agent) {
      const used = session ? agent.sessions.get(driverSessionKey(session)) : undefined;
      if (session && !used) return;
      if (used && !(used.pointer && used.pointer.at > element.at)) used.pointer = pointer;
      if (agent.lastCallAt === null || (agent.pointer && agent.pointer.at > element.at)) return;
      agent.pointer = pointer;
    }
    if (this.#pointer && this.#pointer.at > element.at) return;
    this.#pointer = pointer;
    this.#pointerAgent = agent;
  }

  #startTyping(agent: AgentTap | null, resume: () => void): boolean {
    if (!this.#typing) {
      this.#typing = true;
      return true;
    }
    this.#typingWaiters.push({ agent, resume });
    return false;
  }

  #stopWaitingToType(resume: () => void): void {
    const at = this.#typingWaiters.findIndex((waiter) => waiter.resume === resume);
    if (at >= 0) this.#typingWaiters.splice(at, 1);
  }

  #typingSettler(): () => void {
    let settled = false;
    return () => {
      if (settled) return;
      settled = true;
      this.#typing = false;
      this.#typingWaiters.shift()?.resume();
    };
  }

  #launchToCheck(line: string): ExecutableLaunch | null {
    return this.#checksLaunches ? executableLaunch(line) : null;
  }

  #checkLaunch(launch: ExecutableLaunch, checked: (line: string | null) => void): void {
    Effect.runFork(
      this.#appReads.call("list_apps", {}, APP_READ_TIMEOUT_MS).pipe(
        Effect.match({
          onFailure: (failure) => {
            this.#logger.debug("Computer Use tap did not read the apps", { error: toLogValue(failure.cause) });
            return null;
          },
          onSuccess: (answer) => (answer.ok ? launchOfRequestedExecutable(launch, answer.result) : null),
        }),
        Effect.map(checked),
      ),
    );
  }

  #forwarded(line: string, { tool, session }: ObservedRequest): string {
    const cleaned = withoutEmptyScreenshotFiles(line);
    const placed = this.#foregroundInput ? inForeground(cleaned, this.#deliveryModeTools) : cleaned;
    if (!this.#limitsRecoveryReads || tool !== RUN_STEPS_TOOL || !session) return placed;
    return withPictureOnlyRecovery(placed, this.#picturedWindows.get(driverSessionKey(session)) ?? new Set());
  }

  #listed(line: Buffer): Buffer {
    if (!this.#foregroundInput) return withListedTools(line, HIDDEN_TOOLS, null);
    return withListedTools(line, FOREGROUND_HIDDEN_TOOLS, (tools) => {
      this.#deliveryModeTools = deliveryModeTools(tools);
    });
  }

  #keepScreenshotWidth(windowId: number, width: number): void {
    this.#screenshotWidths.delete(windowId);
    this.#screenshotWidths.set(windowId, width);
    const oldest = this.#screenshotWidths.keys().next();
    if (this.#screenshotWidths.size > MAX_SCREENSHOT_WINDOWS && !oldest.done)
      this.#screenshotWidths.delete(oldest.value);
  }

  #keepPicturedWindow(session: DriverSession, answer: DynamicRecord): void {
    const read = windowReadOf(answer);
    if (!read) return;
    const key = driverSessionKey(session);
    const windows = this.#picturedWindows.get(key) ?? new Set<number>();
    if (read.width === null) windows.delete(read.windowId);
    else windows.add(read.windowId);
    this.#picturedWindows.delete(key);
    this.#picturedWindows.set(key, windows);
    const oldest = this.#picturedWindows.keys().next();
    if (this.#picturedWindows.size > MAX_PICTURED_SESSIONS && !oldest.done) this.#picturedWindows.delete(oldest.value);
  }

  #logAnswered(tool: string, ms: number): void {
    const log = ms >= SLOW_CALL_MS ? this.#logger.info : this.#logger.debug;
    log("Computer Use driver answered", { tool, ms });
  }

  #logUnanswered(tool: string, ms: number): void {
    this.#logger.info("Computer Use driver did not answer", { tool, ms });
  }
}
