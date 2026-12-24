import type { AppTextKey, AppTranslate } from "@openbot/i18n";
import { Button, Check, Copy, LabelTooltip, LabelTooltipTrigger, WrapText } from "@openbot/ui";
import type { JSX } from "@solidjs/web";
import { type ShjBuiltinLanguage, type ShjToken, tokenize } from "@speed-highlight/core";
import { createEffect, createMemo, createSignal, For, onCleanup, onSettled, Show, untrack } from "solid-js";
import { ScrollEdges } from "../../components/ScrollEdges";
import { observeNearScreen, observeOnScreen } from "../../on-screen";
import { useText } from "../../text";
import { keepHighlightRanges, selectionEndsIn } from "./code-highlight-ranges";
import { type SettledCode, settledCodeStart } from "./code-highlight-settled";

export interface MessageCodeBlock {
  type: "code";
  code: string;
  language: string;
  filename?: string;
}

export interface CodeToken {
  text: string;
  type?: ShjToken | undefined;
}

export type CodeLine = CodeToken[];

const HIGHLIGHT_LIMIT = 200_000;
const HIGHLIGHT_LINE_LIMIT = 5_000;

interface HighlightedCode {
  code: string;
  language: ShjBuiltinLanguage;
  lines: CodeLine[];
  restarts: boolean[];
  settled?: SettledCode | undefined;
}

const LANGUAGE_ALIASES = new Map<string, ShjBuiltinLanguage>(
  Object.entries({
    assembly: "asm",
    shell: "bash",
    sh: "bash",
    zsh: "bash",
    cpp: "c",
    cxx: "c",
    dockerfile: "docker",
    golang: "go",
    htaccess: "http",
    htm: "html",
    javascript: "js",
    jsx: "js",
    mjs: "js",
    cjs: "js",
    makefile: "make",
    markdown: "md",
    mts: "ts",
    cts: "ts",
    patch: "diff",
    perl: "pl",
    plaintext: "plain",
    text: "plain",
    txt: "plain",
    python: "py",
    rust: "rs",
    scss: "css",
    typescript: "ts",
    tsx: "ts",
    svg: "xml",
    yml: "yaml",
  } as const),
);

const SUPPORTED_LANGUAGES = new Set<string>([
  "asm",
  "bash",
  "bf",
  "c",
  "css",
  "csv",
  "diff",
  "docker",
  "git",
  "go",
  "html",
  "http",
  "ini",
  "java",
  "js",
  "jsdoc",
  "json",
  "leanpub-md",
  "log",
  "lua",
  "make",
  "md",
  "pl",
  "plain",
  "py",
  "regex",
  "rs",
  "sql",
  "todo",
  "toml",
  "ts",
  "uri",
  "xml",
  "yaml",
]);

const LANGUAGE_TEXT_KEYS = {
  asm: "chat.code.language.assembly",
  bash: "chat.code.language.shell",
  diff: "chat.code.language.diff",
  plain: "chat.code.language.plain",
  regex: "chat.code.language.regex",
} as const satisfies Partial<Record<ShjBuiltinLanguage, AppTextKey>>;

const MERMAID_LANGUAGES = new Set(["mermaid", "mmd"]);

const LANGUAGE_LABELS: Partial<Record<ShjBuiltinLanguage, string>> = {
  c: "C",
  css: "CSS",
  csv: "CSV",
  docker: "Dockerfile",
  go: "Go",
  html: "HTML",
  http: "HTTP",
  ini: "INI",
  java: "Java",
  js: "JavaScript",
  jsdoc: "JSDoc",
  json: "JSON",
  lua: "Lua",
  make: "Makefile",
  md: "Markdown",
  py: "Python",
  rs: "Rust",
  sql: "SQL",
  toml: "TOML",
  ts: "TypeScript",
  xml: "XML",
  yaml: "YAML",
};

export function CodeBlock(props: {
  block: MessageCodeBlock;
  document?: boolean | undefined;
  streaming?: boolean | undefined;
  previewTitle?: string | undefined;
  actions?: JSX.Element;
  trailingActions?: JSX.Element;
  body?: ((code: JSX.Element) => JSX.Element) | undefined;
  canWrap?: boolean | undefined;
}) {
  const { t } = useText();
  const [lines, setLines] = createSignal<CodeLine[]>([]);
  const [seen, setSeen] = createSignal(
    untrack(() => props.streaming === true || typeof IntersectionObserver === "undefined"),
  );
  const [copied, setCopied] = createSignal(false);
  const [wrapped, setWrapped] = createSignal(true);
  let highlightRun = 0;
  let highlighted: HighlightedCode | undefined;
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  let section: HTMLElement | undefined;
  let codeElement: HTMLElement | undefined;

  const language = () => codeLanguage(props.block.language);
  const languageLabel = () => codeLanguageLabel(props.block.language, t);
  const streaming = createMemo(() => props.streaming === true);

  onSettled(() => {
    const block = section;
    if (!block) return;
    if (untrack(() => !props.document))
      return observeNearScreen(block, (near) => {
        if (near || !selectionEndsIn(block)) setSeen(near);
      });
    if (seen()) return;
    const stop = observeOnScreen(block, (visible) => {
      if (!visible) return;
      stop();
      setSeen(true);
    });
    return stop;
  });

  const drawLines = (next: (current: CodeLine[]) => CodeLine[]) => {
    const restoreRanges = codeElement && keepHighlightRanges(codeElement);
    setLines(next);
    if (restoreRanges) queueMicrotask(restoreRanges);
  };

  createEffect(
    () => ({
      code: props.block.code,
      language: language(),
      streaming: streaming(),
      ready: seen() || (streaming() && !props.document),
      file: props.document,
    }),
    ({ code, language: selectedLanguage, streaming: blockStreaming, ready, file }) => {
      const run = ++highlightRun;
      if (!ready || (file && !canHighlightFileCode(code, selectedLanguage))) {
        highlighted = undefined;
        drawLines(() => []);
        return;
      }
      const languageChanged = highlighted !== undefined && highlighted.language !== selectedLanguage;
      if (languageChanged) highlighted = undefined;
      const drawn = untrack(lines).length > 0;
      if (drawn || blockStreaming || selectedLanguage === "plain")
        drawLines((current) => reusedCodeLines(code, highlighted?.lines ?? [], languageChanged ? [] : current));
      if (selectedLanguage === "plain") return;

      const source = blockStreaming ? code.slice(0, code.lastIndexOf("\n") + 1) : code;
      if (blockStreaming && highlighted?.code === source) return;
      void highlightedCode(source, selectedLanguage, blockStreaming ? highlighted : undefined).then((result) => {
        if (run !== highlightRun) return;
        highlighted = result;
        drawLines((current) => reusedCodeLines(code, result.lines, current));
      });
    },
  );

  onCleanup(() => {
    highlightRun += 1;
    if (copiedTimer) clearTimeout(copiedTimer);
  });

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.block.code);
      setCopied(true);
      if (copiedTimer) clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => setCopied(false), 1_500);
    } catch {
      setCopied(false);
    }
  };

  const code = (
    <ScrollEdges axis="x" class="message-code-frame" viewClass="message-code-scroll" dir="ltr">
      <pre class="message-code-pre">
        <code ref={codeElement}>
          <For
            each={lines()}
            fallback={
              <span class="message-code-line">
                <span class="message-code-line-source">
                  {props.block.code}
                  <Show when={props.block.code.endsWith("\n")}>
                    <br />
                  </Show>
                </span>
              </span>
            }
          >
            {(line, lineIndex) => (
              <span class="message-code-line">
                <span class="message-code-line-source">
                  <For each={line}>{(token) => <span data-code-token={token.type}>{token.text}</span>}</For>
                  <Show when={streaming() && lineIndex() === lines().length - 1}>
                    <span class="message-code-caret" aria-hidden="true" />
                  </Show>
                </span>
              </span>
            )}
          </For>
        </code>
      </pre>
    </ScrollEdges>
  );

  return (
    <section
      ref={section}
      class="message-code-block"
      data-wrap={wrapped() ? "true" : undefined}
      aria-label={t("chat.code.blockLabel", { language: languageLabel() })}
    >
      <header class="message-code-header">
        <div class="message-code-heading">
          <Show when={props.block.filename}>
            {(filename) => <span class="message-code-filename">{filename()}</span>}
          </Show>
          <Show when={props.previewTitle} fallback={<span class="message-code-language">{languageLabel()}</span>}>
            {(title) => <span class="message-preview-title">{title()}</span>}
          </Show>
        </div>
        <div class="message-code-actions">
          {props.actions}
          <Show when={props.canWrap !== false}>
            <LabelTooltip content={t("chat.code.wrapLines")}>
              <LabelTooltipTrigger
                as={Button}
                type="button"
                variant="ghost"
                size="xs"
                class="message-code-copy message-code-wrap"
                aria-label={t("chat.code.wrapLines")}
                aria-pressed={wrapped() ? "true" : "false"}
                onClick={() => setWrapped((wrap) => !wrap)}
              >
                <WrapText aria-hidden="true" />
              </LabelTooltipTrigger>
            </LabelTooltip>
          </Show>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            class="message-code-copy"
            aria-label={copied() ? t("chat.code.copied") : t("chat.code.copy")}
            onClick={() => void copy()}
          >
            <span class="message-code-copy-icons" aria-hidden="true">
              <span data-visible={!copied() ? "true" : undefined}>
                <Copy />
              </span>
              <span data-visible={copied() ? "true" : undefined}>
                <Check />
              </span>
            </span>
            <span>{copied() ? t("common.copied") : t("common.copy")}</span>
          </Button>
          {props.trailingActions}
        </div>
      </header>
      {props.body ? props.body(code) : code}
    </section>
  );
}

export function codeLanguage(language: string): ShjBuiltinLanguage {
  const normalized = language.trim().toLowerCase();
  if (!normalized) return "plain";
  const alias = LANGUAGE_ALIASES.get(normalized);
  if (alias) return alias;
  return isSupportedLanguage(normalized) ? normalized : "plain";
}

export function fileCodeLanguage(name: string): ShjBuiltinLanguage {
  const fileName = name.slice(name.lastIndexOf("/") + 1);
  const extensionStart = fileName.lastIndexOf(".");
  return codeLanguage(extensionStart > 0 ? fileName.slice(extensionStart + 1) : fileName);
}

export async function highlightedCodeLines(
  code: string,
  language: ShjBuiltinLanguage,
): Promise<CodeLine[] | undefined> {
  if (!canHighlightFileCode(code, language)) return undefined;
  return (await tokenizedCode(code, language))?.lines;
}

function canHighlightFileCode(code: string, language: ShjBuiltinLanguage): boolean {
  return (
    language !== "plain" &&
    code.length <= HIGHLIGHT_LIMIT &&
    !code.split("\n").some((line) => line.length > HIGHLIGHT_LINE_LIMIT)
  );
}

function isSupportedLanguage(language: string): language is ShjBuiltinLanguage {
  return SUPPORTED_LANGUAGES.has(language);
}

function isTranslatedLanguage(language: ShjBuiltinLanguage): language is keyof typeof LANGUAGE_TEXT_KEYS {
  return language in LANGUAGE_TEXT_KEYS;
}

export function codeLanguageLabel(language: string, t: AppTranslate): string {
  const normalized = codeLanguage(language);
  if (normalized !== "plain") {
    if (isTranslatedLanguage(normalized)) return t(LANGUAGE_TEXT_KEYS[normalized]);
    return LANGUAGE_LABELS[normalized] ?? normalized.toUpperCase();
  }
  const original = language.trim();
  if (MERMAID_LANGUAGES.has(original.toLowerCase())) return "Mermaid";
  return original ? original.toUpperCase() : t(LANGUAGE_TEXT_KEYS.plain);
}

function plainCodeLines(code: string): CodeLine[] {
  return code.split("\n").map((line) => [{ text: line }]);
}

function codeLineText(line: CodeLine | undefined): string | undefined {
  return line?.map((token) => token.text).join("");
}

function sameCodeLine(left: CodeLine, right: CodeLine): boolean {
  return (
    left.length === right.length &&
    left.every((token, index) => token.text === right[index]?.text && token.type === right[index]?.type)
  );
}

function reusedCodeLines(code: string, highlightedLines: CodeLine[], current: CodeLine[]): CodeLine[] {
  return code.split("\n").map((text, index) => {
    const highlightedLine = highlightedLines[index];
    const currentLine = current[index];
    const line =
      highlightedLine && codeLineText(highlightedLine) === text
        ? highlightedLine
        : currentLine && codeLineText(currentLine) === text
          ? currentLine
          : [{ text }];
    return currentLine && sameCodeLine(currentLine, line) ? currentLine : line;
  });
}

function lineCount(code: string, end: number): number {
  let count = 0;
  for (let start = 0; start < end; start = code.indexOf("\n", start) + 1) count += 1;
  return count;
}

const EMBEDDING_LANGUAGES = new Set<ShjBuiltinLanguage>(["html", "md", "leanpub-md"]);

async function highlightedCode(
  code: string,
  language: ShjBuiltinLanguage,
  earlier: HighlightedCode | undefined,
): Promise<HighlightedCode> {
  if (earlier && !EMBEDDING_LANGUAGES.has(language) && code.startsWith(earlier.code)) {
    const completeLines = earlier.lines.length - 1;
    const restart = earlier.restarts.lastIndexOf(true, completeLines - 1);
    if (restart > 0) {
      const kept = earlier.lines.slice(0, restart);
      const start = kept.reduce((length, line) => length + (codeLineText(line)?.length ?? 0) + 1, 0);
      const rest = await tokenizedCode(code.slice(start), language);
      const overlap = earlier.lines.slice(restart, completeLines);
      if (
        rest &&
        rest.restarts.at(-1) !== false &&
        overlap.every((line, index) => sameCodeLine(line, rest.lines[index] ?? []))
      ) {
        return {
          code,
          language,
          lines: [...kept, ...rest.lines],
          restarts: [...earlier.restarts.slice(0, restart), ...rest.restarts],
        };
      }
    }
  }
  const settled = settledCodeStart(language, earlier, code);
  const kept = earlier?.lines.slice(0, lineCount(code, settled.length)) ?? [];
  const rest = await tokenizedCode(code.slice(settled.length), language);
  if (!rest) return { code, language, lines: plainCodeLines(code), restarts: [] };
  return { code, language, lines: [...kept, ...rest.lines], restarts: rest.restarts, settled };
}

async function tokenizedCode(
  code: string,
  language: ShjBuiltinLanguage,
): Promise<Pick<HighlightedCode, "lines" | "restarts"> | undefined> {
  const lines: CodeLine[] = [[]];
  const restarts = [true];
  try {
    await tokenize(code, language, (text, type) => {
      const fragments = text.split("\n");
      for (const [index, fragment] of fragments.entries()) {
        if (fragment) lines.at(-1)?.push({ text: fragment, type });
        if (index < fragments.length - 1) {
          lines.push([]);
          restarts.push(type === undefined);
        }
      }
    });
    return { lines, restarts };
  } catch {
    return undefined;
  }
}
