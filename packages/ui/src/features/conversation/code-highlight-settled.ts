import type { ShjBuiltinLanguage } from "@speed-highlight/core";

export interface SettledCode {
  length: number;
  openElement?: { closing: RegExp; bodyStart: number; settledBefore: number } | undefined;
}

type SettledScan = (code: string, from: SettledCode) => SettledCode;

const HTML_NAME = "[:A-Z_a-z][\\w:.-]*";
const HTML_ATTRIBUTES = `(?:\\s+[^\\s"'>/=]+(?:\\s*=\\s*(?:"(?:\\\\[^"]|[^"\\\\])*"|'(?:\\\\[^']|[^'\\\\])*'|[^"'>\\s][^>\\s]*))?)*\\s*`;
const HTML_DECLARATION = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<!doctype(?:"[^"]*"|'[^']*'|[^"'>])*>/iy;
const HTML_CODE_ELEMENT = new RegExp(`<(script|style)${HTML_ATTRIBUTES}>`, "y");
const HTML_ELEMENT = new RegExp(
  `<(?!!doctype|(?:script|style)[\\s/>])[/!?]?${HTML_NAME}${HTML_ATTRIBUTES}[/!?]?>`,
  "iy",
);
const HTML_PLAIN_TEXT =
  /<(?:(?=[^/!?:A-Z_a-z\x80-\uffff])|(?!!doctype)[/!]?[:A-Z_a-z][\w:.-]*(?=[^\w:.\-\s/!?>\x80-\uffff]))/iy;

const MARKDOWN_OPENING = /[[<]|^`{3,}/gm;
const MARKDOWN_FENCE = /^(`{3,})(?!`).*\n[\s\S]*?^\1[ \t]*$/my;
const MARKDOWN_SPAN = /\[[^\]]*](?:\([^)]*\)|(?!\())|<[^>]*>/y;

const SETTLED_SCANS: Partial<Record<ShjBuiltinLanguage, SettledScan>> = { html: settledHtml, md: settledMarkdown };

export function settledCodeStart(
  language: ShjBuiltinLanguage,
  earlier: { code: string; settled?: SettledCode | undefined } | undefined,
  code: string,
): SettledCode {
  const scan = SETTLED_SCANS[language];
  if (!scan || !earlier?.settled || !code.startsWith(earlier.code)) return { length: 0 };
  const settled = scan(earlier.code.slice(0, earlier.code.lastIndexOf("\n") + 1), earlier.settled);
  const open = settled.openElement;
  return open && matchEnd(open.closing, code, open.bodyStart) !== undefined ? { length: open.settledBefore } : settled;
}

function settledHtml(code: string, from: SettledCode): SettledCode {
  let { length, openElement } = from;
  let position = length;
  while (position < code.length) {
    const tag = code.indexOf("<", position);
    const textEnd = tag === -1 ? code.length : tag;
    const lineEnd = code.lastIndexOf("\n", textEnd - 1);
    if (lineEnd >= position) length = lineEnd + 1;
    if (tag === -1) break;
    const codeElement = matchAt(HTML_CODE_ELEMENT, code, tag);
    if (codeElement) {
      const bodyStart = tag + codeElement[0].length;
      const closing = new RegExp(`</${codeElement[1]}\\s*>`, "g");
      const end = matchEnd(closing, code, bodyStart);
      if (end === undefined) {
        if (openElement && openElement.bodyStart !== bodyStart) break;
        if (matchEnd(closing, code, tag) !== undefined) break;
        openElement = { closing, bodyStart, settledBefore: length };
      }
      position = end ?? bodyStart;
      continue;
    }
    const markup =
      matchAt(HTML_DECLARATION, code, tag) ?? matchAt(HTML_ELEMENT, code, tag) ?? matchAt(HTML_PLAIN_TEXT, code, tag);
    if (!markup) break;
    position = tag + markup[0].length;
  }
  return { length, openElement };
}

function settledMarkdown(code: string, from: SettledCode): SettledCode {
  let { length } = from;
  while (length < code.length) {
    const fence = matchAt(MARKDOWN_FENCE, code, length);
    let end = nextLine(code, length + (fence?.[0].length ?? 0));
    for (let index = length; !fence; index += 1) {
      MARKDOWN_OPENING.lastIndex = index;
      index = MARKDOWN_OPENING.exec(code)?.index ?? end;
      if (index >= end) break;
      const span = matchAt(MARKDOWN_SPAN, code, index) ?? matchAt(MARKDOWN_FENCE, code, index);
      if (!span) return { length };
      end = Math.max(end, nextLine(code, index + span[0].length));
    }
    length = end;
  }
  return { length };
}

function nextLine(code: string, position: number): number {
  return code.indexOf("\n", position) + 1;
}

function matchAt(pattern: RegExp, code: string, position: number): RegExpExecArray | null {
  pattern.lastIndex = position;
  return pattern.exec(code);
}

function matchEnd(pattern: RegExp, code: string, position: number): number | undefined {
  return matchAt(pattern, code, position) ? pattern.lastIndex : undefined;
}
