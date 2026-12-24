export function withoutComments(html: string): string {
  let kept = "";
  let at = 0;
  for (;;) {
    const start = html.indexOf("<!--", at);
    const end = start === -1 ? -1 : html.indexOf("-->", start + 4);
    if (end === -1) return kept + html.slice(at);
    kept += html.slice(at, start);
    at = end + 3;
  }
}

export function withoutElements(html: string, opening: RegExp, restPattern: (name: string) => string): string {
  const rests = new Map<string, RegExp | null>();
  let kept = "";
  let at = 0;
  for (const match of html.matchAll(opening)) {
    if (match.index < at) continue;
    const name = (match[1] ?? "").toLowerCase();
    const known = rests.get(name);
    if (known === null) continue;
    const rest = known ?? new RegExp(restPattern(name), "iuy");
    rest.lastIndex = match.index + match[0].length;
    const closed = rest.test(html);
    rests.set(name, closed ? rest : null);
    if (!closed) continue;
    kept += html.slice(at, match.index);
    at = rest.lastIndex;
  }
  return kept + html.slice(at);
}

export function replaceTags(html: string, tag: RegExp, replacement: string): string {
  const end = html.lastIndexOf(">") + 1;
  return html.slice(0, end).replace(tag, replacement) + html.slice(end);
}

export function htmlToText(html: string): string {
  const visible = withoutElements(html, /<(style|script)/giu, (name) => `[^>]*>[\\s\\S]*?</${name}>`).replace(
    /<br\s*\/?>|<\/(p|div|li|tr|h[1-6])>/giu,
    "\n",
  );
  return replaceTags(visible, /<[^>]+>/gu, "")
    .replace(/&nbsp;/gu, " ")
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    .replace(/&quot;/gu, '"')
    .replace(/&#39;/gu, "'")
    .replace(/&amp;/gu, "&")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}
