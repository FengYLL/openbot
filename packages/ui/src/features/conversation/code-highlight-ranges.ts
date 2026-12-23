interface DrawnText {
  node: Text;
  start: number;
}

const CODE_LINE = ".message-code-line";

export function keepHighlightRanges(code: HTMLElement): (() => void) | undefined {
  const kept: { range: Range; start: number | undefined; end: number | undefined }[] = [];
  let drawn: Map<Node, number> | undefined;
  const offsetOf = (node: Node, offset: number): number | undefined => {
    if (!code.contains(node)) return undefined;
    drawn ??= new Map(drawnTexts(code).map((text) => [text.node, text.start]));
    const start = drawn.get(node);
    return start === undefined ? offsetAtElement(code, node, offset) : start + offset;
  };
  globalThis.CSS?.highlights?.forEach((highlight) => {
    highlight.forEach((range) => {
      if (!(range instanceof Range)) return;
      const start = offsetOf(range.startContainer, range.startOffset);
      const end = offsetOf(range.endContainer, range.endOffset);
      if (start !== undefined || end !== undefined) kept.push({ range, start, end });
    });
  });
  if (kept.length === 0) return undefined;
  return () => {
    const texts = drawnTexts(code);
    for (const { range, start, end } of kept) {
      const from = start === undefined ? undefined : textAt(texts, start);
      const to = end === undefined ? undefined : textAt(texts, end);
      if (from) range.setStart(from.node, from.offset);
      if (to) range.setEnd(to.node, to.offset);
    }
  };
}

export function selectionEndsIn(element: HTMLElement): boolean {
  const selection = element.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed) return false;
  return element.contains(selection.anchorNode) || element.contains(selection.focusNode);
}

function drawnTexts(code: HTMLElement): DrawnText[] {
  const texts: DrawnText[] = [];
  let start = 0;
  for (const line of code.querySelectorAll(CODE_LINE)) {
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!(node instanceof Text)) continue;
      texts.push({ node, start });
      start += node.length;
    }
    start += 1;
  }
  return texts;
}

function offsetAtElement(code: HTMLElement, node: Node, offset: number): number | undefined {
  const line = (node instanceof Element ? node : node.parentElement)?.closest(CODE_LINE);
  if (!line) return undefined;
  let start = 0;
  for (const earlier of code.querySelectorAll(CODE_LINE)) {
    if (earlier === line) break;
    start += (earlier.textContent ?? "").length + 1;
  }
  const before = document.createRange();
  before.setStart(line, 0);
  before.setEnd(node, offset);
  return start + before.toString().length;
}

function textAt(texts: DrawnText[], offset: number): { node: Text; offset: number } | undefined {
  let low = 0;
  let high = texts.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const text = texts[middle];
    if (text && text.start + text.node.length < offset) low = middle + 1;
    else high = middle;
  }
  const text = texts[low];
  return text && text.start <= offset ? { node: text.node, offset: offset - text.start } : undefined;
}
