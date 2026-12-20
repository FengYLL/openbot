import { type DynamicRecord, isDynamicRecord } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import { parseAnswerLine } from "./cua-driver-structured-text";

const TYPE_TEXT_TOOL = "type_text";
const RUN_STEPS_TOOL = "run_steps";
const TYPE_TEXT_NAMES: ReadonlySet<string> = new Set([TYPE_TEXT_TOOL, "type"]);
const TYPING_DELAY = "delay_ms";
const PACED_TYPING_DELAY_MS = 1;
const PACED_TYPING_MAX_CHARS = 500;
const INCOMPLETE_CODE = "type_text_incomplete";
const ZERO_DELIVERY =
  /type_text incomplete: delivered 0 of \d+ character\(s\)[^;\n]*; retry only the remaining suffix/u;
const UNPROVEN_FIELDS = new Set(["delivered_chars", "retry_from_character"]);

export const TYPING_TOOLS: ReadonlySet<string> = new Set([TYPE_TEXT_TOOL, RUN_STEPS_TOOL]);

type TextSwap = readonly [from: string, to: string];

export function typingTakesDelay(tools: readonly unknown[]): boolean | null {
  const typing = tools.find((tool) => isDynamicRecord(tool) && tool.name === TYPE_TEXT_TOOL);
  if (!isDynamicRecord(typing)) return null;
  if (!isDynamicRecord(typing.input_schema)) return false;
  const { properties } = typing.input_schema;
  return isDynamicRecord(properties) && properties[TYPING_DELAY] !== undefined;
}

export function withPacedTyping(line: string): string {
  if (!line.includes(`"${TYPE_TEXT_TOOL}"`) && !line.includes(`"${RUN_STEPS_TOOL}"`)) return line;
  const parsed = parseAnswerLine(line);
  if (parsed?.method !== "call" || !isDynamicRecord(parsed.args)) return line;
  const args =
    parsed.name === TYPE_TEXT_TOOL
      ? paced(parsed.args, PACED_TYPING_MAX_CHARS).args
      : parsed.name === RUN_STEPS_TOOL
        ? withPacedSteps(parsed.args)
        : parsed.args;
  return args === parsed.args ? line : JSON.stringify({ ...parsed, args });
}

function withPacedSteps(args: DynamicRecord): DynamicRecord {
  const original = args.steps;
  if (!Array.isArray(original)) return args;
  let budget = PACED_TYPING_MAX_CHARS;
  const steps = original.map((step) => {
    if (!isDynamicRecord(step)) return step;
    const result = pacedStep(step, budget);
    budget -= result.used;
    return result.step;
  });
  return steps.every((step, index) => step === original[index]) ? args : { ...args, steps };
}

function pacedStep(step: DynamicRecord, budget: number): { step: DynamicRecord; used: number } {
  if (typeof step.tool === "string") {
    if (!TYPE_TEXT_NAMES.has(step.tool)) return { step, used: 0 };
    if (!isDynamicRecord(step.args)) {
      const flat = paced(step, budget);
      return { step: flat.args, used: flat.used };
    }
    const nested = paced(step.args, budget);
    return { step: nested.args === step.args ? step : { ...step, args: nested.args }, used: nested.used };
  }
  const name = [...TYPE_TEXT_NAMES].find((candidate) => isDynamicRecord(step[candidate]));
  const named = name === undefined ? null : step[name];
  if (name === undefined || !isDynamicRecord(named)) return { step, used: 0 };
  const keyed = paced(named, budget);
  return { step: keyed.args === named ? step : { ...step, [name]: keyed.args }, used: keyed.used };
}

function paced(args: DynamicRecord, budget: number): { args: DynamicRecord; used: number } {
  if (Object.hasOwn(args, TYPING_DELAY) || typeof args.text !== "string") return { args, used: 0 };
  const length = [...args.text].length;
  if (length > budget) return { args, used: 0 };
  return { args: { ...args, [TYPING_DELAY]: PACED_TYPING_DELAY_MS }, used: length };
}

export function withUnconfirmedTyping(answer: DynamicRecord): DynamicRecord | null {
  const result = answer.ok === true && isDynamicRecord(answer.result) ? answer.result : null;
  if (result?.isError !== true || !Array.isArray(result.content)) return null;
  const structured = result.structuredContent;
  if (!isDynamicRecord(structured)) return null;
  const { content } = result;
  const swaps: TextSwap[] = [];
  const top = structured.delivered_chars === 0 ? unconfirmed(structured, textsOf(content).join("\n"), swaps) : null;
  const steps = Array.isArray(structured.steps)
    ? structured.steps.map((step) =>
        isDynamicRecord(step) && typeof step.message === "string"
          ? (unconfirmed(step, step.message, swaps) ?? step)
          : step,
      )
    : null;
  if (swaps.length === 0) return null;
  const report = top ? { ...top, retryable: false, effect: "indeterminate" } : structured;
  return {
    ...answer,
    result: {
      ...result,
      content: content.map((item) =>
        isDynamicRecord(item) && item.type === "text" && typeof item.text === "string"
          ? { ...item, text: swapped(item.text, swaps) }
          : item,
      ),
      structuredContent: steps ? { ...report, steps } : report,
    },
  };
}

function unconfirmed(report: DynamicRecord, said: string, swaps: TextSwap[]): DynamicRecord | null {
  if (report.code !== INCOMPLETE_CODE) return null;
  const sentence = ZERO_DELIVERY.exec(said)?.[0];
  if (sentence === undefined) return null;
  const next = sourceText("error.computerUse.typingUnconfirmedNext");
  swaps.push([sentence, sourceText("error.computerUse.typingUnconfirmed")]);
  if (typeof report.hint === "string" && report.hint.length > 0) swaps.push([report.hint, next]);
  const kept = Object.fromEntries(Object.entries(report).filter(([key]) => !UNPROVEN_FIELDS.has(key)));
  return {
    ...kept,
    ...(typeof report.message === "string" ? { message: swapped(report.message, swaps) } : {}),
    hint: next,
  };
}

function textsOf(content: readonly unknown[]): string[] {
  return content.flatMap((item) =>
    isDynamicRecord(item) && item.type === "text" && typeof item.text === "string" ? [item.text] : [],
  );
}

function swapped(text: string, swaps: readonly TextSwap[]): string {
  return swaps.reduce((current, [from, to]) => current.split(from).join(to), text);
}
