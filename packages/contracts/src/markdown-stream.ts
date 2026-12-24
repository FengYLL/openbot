import type { Lexer, Marked, Token, TokensList } from "marked";
import { settledBeforeNestedMarkdown } from "./chat-code-fence";
import { chatMathBlockStart } from "./chat-math";

export interface StreamedMarkdown {
  parser: Marked;
  body: string;
  tokens: TokensList;
}

const REPARSED_BLOCKS = 2;
const ENDED_BY_BLANK_LINE = new Set(["paragraph", "heading", "hr", "table", "blockquote", "blockMath"]);
const HTML_PAST_BLANK_LINES = /^ {0,3}<(?:[!?]|(?:script|pre|style|textarea)(?:[\s>]|$))/iu;
const INLINE_STATE_TAG = /<\/?(?:a|pre|code|kbd|script)[\s>]/iu;

export function rawLength(tokens: readonly Token[]): number {
  return tokens.reduce((length, token) => length + token.raw.length, 0);
}

function endsAtBlankLine(token: Token): boolean {
  if (token.type === "code") return token.codeBlockStyle !== "indented";
  if (token.type === "html") return !HTML_PAST_BLANK_LINES.test(token.raw);
  return ENDED_BY_BLANK_LINE.has(token.type);
}

function settledTokens(tokens: readonly Token[]): Token[] {
  let blocks = 0;
  for (let index = tokens.length - 1; index > 0; index -= 1) {
    if (tokens[index]?.type !== "space") {
      blocks += 1;
      continue;
    }
    const before = tokens[index - 1];
    if (blocks >= REPARSED_BLOCKS && before && endsAtBlankLine(before))
      return tokens.slice(0, settledBeforeNestedMarkdown(tokens, index + 1));
  }
  return [];
}

function hasOpenMath(token: Token): boolean {
  return token.type !== "blockMath" && token.type !== "code" && chatMathBlockStart(token.raw) !== undefined;
}

function childRuns(token: Token): Token[][] {
  if (token.type === "list") return token.items.map((item: { tokens: Token[] }) => item.tokens);
  if (token.type === "table") return [token.header, ...token.rows].flat().map((cell) => cell.tokens);
  return "tokens" in token && token.tokens ? [token.tokens] : [];
}

function leavesTagOpen(run: readonly Token[]): boolean {
  let open = false;
  for (const token of run) {
    if (token.type === "html" && "inLink" in token) open = token.inLink || token.inRawBlock;
    else if (changesInlineState(token)) return true;
  }
  return open;
}

function changesInlineState(token: Token): boolean {
  if (!INLINE_STATE_TAG.test(token.raw)) return false;
  if (token.type === "blockquote") return true;
  if (token.type === "code") return token.codeBlockStyle === "indented";
  return childRuns(token).some(leavesTagOpen);
}

function sameLinks(left: TokensList["links"], right: TokensList["links"]): boolean {
  const labels = Object.keys(left);
  return (
    labels.length === Object.keys(right).length &&
    labels.every((label) => left[label]?.href === right[label]?.href && left[label]?.title === right[label]?.title)
  );
}

function lexerAfter(settled: readonly Token[], parser: Marked): Lexer {
  const lexer = new parser.Lexer(parser.defaults);
  for (const token of settled) {
    lexer.tokens.push(token);
    if (token.type === "def") lexer.tokens.links[token.tag] ??= { href: token.href, title: token.title };
  }
  return lexer;
}

export function lexStreamedMarkdown(
  parser: Marked,
  body: string,
  previous: StreamedMarkdown | undefined,
  lexRest: (lexer: Lexer) => void = (lexer) => lexer.lex(body.slice(rawLength(lexer.tokens))),
  keeps: (settled: readonly Token[]) => boolean = () => true,
): TokensList {
  if (
    previous?.parser === parser &&
    body.startsWith(previous.body) &&
    rawLength(previous.tokens) === previous.body.length
  ) {
    const settled = settledTokens(previous.tokens);
    if (settled.length > 0 && keeps(settled) && !settled.some(hasOpenMath) && !settled.some(changesInlineState)) {
      const lexer = lexerAfter(settled, parser);
      lexRest(lexer);
      if (sameLinks(previous.tokens.links, lexer.tokens.links)) return lexer.tokens;
    }
  }
  const lexer = new parser.Lexer(parser.defaults);
  lexRest(lexer);
  return lexer.tokens;
}
