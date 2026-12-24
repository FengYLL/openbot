const CALL_NAME = String.raw`(?:[\w.-]+:|[|｜]DSML[|｜])?(?:function_calls?|tool_calls?|invoke|execute)`;
const CALL_ENDING = new RegExp(
  String.raw`(?:^|\n)[ \t]*(?:<${CALL_NAME}\b[^>]*>[\s\S]*</${CALL_NAME}>|<｜tool▁calls▁begin｜>[\s\S]*<｜tool▁calls▁end｜>|\[Assistant tool call\]:[ \t]*[\w.-]+\([\s\S]*\))\s*$`,
  "u",
);

const TAG_NAME = String.raw`[|｜]DSML[|｜] ?\w+|(?:[\w.-]+:)?(?:function_calls?|tool_calls?|arg_key|arg_value|invoke|execute|function|parameter)\b(?::[\w.-]+)?`;
const TAG = new RegExp(`<(/?)(${TAG_NAME})([^<>]*)>`, "gu");
const ONLY_TAG = new RegExp(String.raw`^<(/?)(${TAG_NAME})\s*>$`, "u");
const TOOL_CALL_ONLY_NAME = /DSML|function_call|tool_call|arg_/u;

const CODE =
  /(^|\n)([ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)?)(`{3,}|~{3,})[\s\S]*?(?:\n[ \t>]*\3[`~]*[ \t]*(?=\n|$)|$)|`[^`\n]+`/gu;
const TOOL_NAME = /^[\w.-]+(?::[\w.-]+)*$/u;
const JOINED_WORDS = /[a-z0-9][._]+[a-z0-9]/iu;
const LINE_MARKS = /^(?:[\s>|•*+-]|\[[ x]\]|(?:\d+|\p{L})[.)](?=\s|$))+/iu;
const HEADING = /^#{1,6}\s/u;
const LABEL = /^(\*\*|__|\*|_)[^*_]+\1$/u;
const CLOSING_MARKS = " \t*_~|";
const NAMES_MARKUP = /\b(?:tags?|xml|html|markup)\b/iu;
const SENTENCE_END = /(?:^|[^.])[.!?。！？।؟]$/u;
const LEADS_ON = /[:：,，、;；\p{Pd}\p{Ps}\p{Pi}\p{Sm}\u2190-\u21ff\u2794-\u27bf\u2900-\u297f\u2b00-\u2b11]$/u;

const CALL_TAG = new RegExp(`^${CALL_NAME}`, "u");
const FREE_TEXT_TAG = /arg_key|arg_value|parameter|execute/u;
const DEEPSEEK_CALL_BEGIN = "<｜tool▁call▁begin｜>";
const DEEPSEEK_CALL_END = "<｜tool▁call▁end｜>";
const DEEPSEEK_BEGIN = "<｜tool▁calls▁begin｜>";
const DEEPSEEK_END = "<｜tool▁calls▁end｜>";
const COMPACTED_CALL = "[Assistant tool call]:";
const COMPACTED_CALL_NAME = /^\[Assistant tool call\]:[ \t]*[\w.-]+\(/u;
const STARTS_WITH_TAG = new RegExp(String.raw`^</?(?:[\w.:-]*$|[|｜]|${TAG_NAME})`, "u");

const HIDDEN = "\uFFFC";

function hideCode(text: string): string {
  return text.replace(CODE, (code) => code.replace(/\S/gu, (character) => HIDDEN.repeat(character.length)));
}

function startsLine(text: string, at: number): boolean {
  return text.slice(text.lastIndexOf("\n", at - 1) + 1, at).trim() === "";
}

function endsWithCallContent(text: string): boolean {
  if (text.endsWith("}")) return true;
  const line = text.slice(text.lastIndexOf("\n") + 1).trim();
  return TOOL_NAME.test(line) && JOINED_WORDS.test(line);
}

function isJsonObject(text: string): boolean {
  if (!text.startsWith("{") || !text.endsWith("}")) return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function isCallHead(text: string): boolean {
  const head = text.trim();
  return head === "" || TOOL_NAME.test(head) || isJsonObject(head);
}

function withoutClosingMarks(line: string): string {
  let end = line.length;
  while (end > 0 && CLOSING_MARKS.includes(line.charAt(end - 1))) end -= 1;
  return line.slice(0, end);
}

function endsReply(before: string, gap: string, tagCount: number): boolean {
  if (before === "") return true;
  const line = before.slice(before.lastIndexOf("\n") + 1).trim();
  const said = withoutClosingMarks(line);
  if (said.replace(LINE_MARKS, "") === "" || NAMES_MARKUP.test(line)) return false;
  if (SENTENCE_END.test(said)) return true;
  if (HEADING.test(line) || LABEL.test(line) || LEADS_ON.test(said)) return false;
  return tagCount > 1 && (gap === "" || gap.includes("\n"));
}

function leftoverTagsStart(prose: string): number | null {
  const tags: { closing: boolean; name: string }[] = [];
  let end = prose.trimEnd().length;
  let start = end;
  while (end > 0) {
    const at = prose.lastIndexOf("<", end - 1);
    const tag = at === -1 ? null : ONLY_TAG.exec(prose.slice(at, end));
    if (!tag) break;
    tags.push({ closing: tag[1] === "/", name: tag[2] ?? "" });
    start = at;
    end = prose.slice(0, at).trimEnd().length;
  }
  if (!tags.some((tag) => TOOL_CALL_ONLY_NAME.test(tag.name))) return null;
  const open: string[] = [];
  for (const tag of tags.reverse()) {
    if (!tag.closing) open.push(tag.name);
    else if (open.at(-1) === tag.name) open.pop();
  }
  if (open.length > 0) return null;
  const before = prose.slice(0, end);
  if ([...before.matchAll(TAG)].some((tag) => tag[1] === "")) return null;
  if (endsWithCallContent(before)) return null;
  return endsReply(before, prose.slice(end, start), tags.length) ? start : null;
}

function holdsOnlyACall(answer: string, tags: readonly RegExpExecArray[]): boolean {
  const open: { name: string; head: string }[] = [];
  let end = 0;
  for (const tag of tags) {
    const name = tag[2] ?? "";
    const parent = open.at(-1);
    if (parent) parent.head += answer.slice(end, tag.index);
    end = tag.index + tag[0].length;
    if (tag[1] === "") open.push({ name, head: "" });
    else if (!parent || parent.name !== name) return false;
    else {
      open.pop();
      if (!FREE_TEXT_TAG.test(name) && !isCallHead(parent.head)) return false;
    }
  }
  return open.length === 0;
}

function isDeepSeekCall(text: string): boolean {
  const [before, ...calls] = text.slice(DEEPSEEK_BEGIN.length, -DEEPSEEK_END.length).split(DEEPSEEK_CALL_BEGIN);
  return before?.trim() === "" && calls.length > 0 && calls.every((call) => call.trimEnd().endsWith(DEEPSEEK_CALL_END));
}

function lastCallStart(answer: string, prose: string, tags: RegExpExecArray[], cutBefore: boolean): number | null {
  if (prose.endsWith(DEEPSEEK_END)) {
    const begin = prose.lastIndexOf(DEEPSEEK_BEGIN);
    return begin !== -1 && isDeepSeekCall(answer.slice(begin, prose.length)) ? begin : null;
  }
  if (prose.endsWith(")")) {
    const at = prose.lastIndexOf(COMPACTED_CALL);
    const name = at === -1 ? null : COMPACTED_CALL_NAME.exec(prose.slice(at));
    return name && isJsonObject(answer.slice(at + name[0].length, prose.length - 1).trim()) ? at : null;
  }
  for (let after = tags.at(-1); after && after.index >= prose.length; after = tags.at(-1)) tags.pop();
  const last = tags.at(-1);
  if (!last || last.index + last[0].length !== prose.length) return null;
  if (last[1] === "") return cutBefore ? last.index : null;
  if (!CALL_TAG.test(last[2] ?? "")) return null;
  let depth = 0;
  for (let index = tags.length - 1; index >= 0; index -= 1) {
    const tag = tags[index];
    if (!tag || tag[2] !== last[2]) continue;
    depth += tag[1] === "/" ? 1 : -1;
    if (depth === 0) return holdsOnlyACall(answer, tags.slice(index)) ? tag.index : null;
  }
  return null;
}

export function mayStartToolText(prefix: string): boolean {
  return STARTS_WITH_TAG.test(prefix) || COMPACTED_CALL.startsWith(prefix) || prefix.startsWith(COMPACTED_CALL);
}

export function endsWithToolCall(answer: string): boolean {
  return CALL_ENDING.test(answer);
}

export function withoutLeftoverToolTags(answer: string): string {
  if (!answer.trimEnd().endsWith(">")) return answer;
  const start = leftoverTagsStart(hideCode(answer));
  return start === null ? answer : answer.slice(0, start).trimEnd();
}

export function withoutToolCallEnding(answer: string): string {
  const prose = hideCode(answer);
  const tags = [...prose.matchAll(TAG)];
  let end = prose.trimEnd().length;
  let cut = false;
  while (end > 0) {
    const start = lastCallStart(answer, prose.slice(0, end), tags, cut);
    if (start === null || !startsLine(prose, start)) break;
    cut = true;
    end = prose.slice(0, start).trimEnd().length;
  }
  return cut ? answer.slice(0, end) : answer;
}
