import { insideCodeFence } from "@openbot/contracts/markdown-lists";

export type InventedPromptMatch = "whole" | "partial" | "none";

export class InventedPromptFilter {
  #shown = "";
  #atLineStart = true;
  #held = "";
  #cut = false;

  constructor(private readonly match: (text: string) => InventedPromptMatch) {}

  get hiding(): boolean {
    return this.#cut || this.#held !== "";
  }

  push(text: string): string {
    if (this.#cut) return "";
    let rest = this.#held + text;
    let shown = "";
    this.#held = "";
    while (rest) {
      const match = this.#atLineStart ? this.#matchOutsideCode(rest, shown) : "none";
      if (match !== "none") {
        this.#cut = match === "whole";
        this.#held = this.#cut ? "" : rest;
        break;
      }
      const end = rest.indexOf("\n") + 1 || rest.length;
      shown += rest.slice(0, end);
      this.#atLineStart = rest[end - 1] === "\n";
      rest = rest.slice(end);
    }
    this.#shown += shown;
    return shown;
  }

  end(): { rest: string; cut: boolean } {
    const cut = this.#cut || this.match(`${this.#held}\n`) === "whole";
    const rest = cut ? "" : this.#held;
    this.#shown = "";
    this.#atLineStart = true;
    this.#held = "";
    this.#cut = false;
    return { rest, cut };
  }

  #matchOutsideCode(text: string, before: string): InventedPromptMatch {
    const match = this.match(text);
    if (match === "none") return match;
    return insideCodeFence(this.#shown + before + text.charAt(0)) ? "none" : match;
  }
}

const REQUEST_TAG = "<USER_REQUEST>";
const SYSTEM_NOTE = "The following is a <SYSTEM_MESSAGE> not actually sent by the user.";
const ROLE_LINES = ["user", "user:", "ユーザー", "ユーザー:", "USER_REQUEST", "USER_REQUEST:"];
const REQUEST_LINES = [REQUEST_TAG, "USER_REQUEST", "USER_REQUEST:"];
const REQUEST_END = /\n<\/USER_REQUEST>\s*<ADDITIONAL_METADATA>/u;

export function matchAntigravityPrompt(text: string): InventedPromptMatch {
  const lineEnd = text.indexOf("\n");
  const line = (lineEnd < 0 ? text : text.slice(0, lineEnd)).trimEnd();
  if (lineEnd < 0)
    return text && [...ROLE_LINES, REQUEST_TAG].some((start) => start.startsWith(text) || start === line)
      ? "partial"
      : "none";
  const next = text.slice(lineEnd).trimStart();
  if (ROLE_LINES.includes(line)) {
    if (/^<USER_REQUEST>[ \t]*\r?\n/u.test(next) || next.startsWith(SYSTEM_NOTE)) return "whole";
    if ([REQUEST_TAG, SYSTEM_NOTE].some((start) => start.startsWith(next.trimEnd()))) return "partial";
  }
  if (!REQUEST_LINES.includes(line)) return "none";
  return REQUEST_END.test(text) ? "whole" : "partial";
}
