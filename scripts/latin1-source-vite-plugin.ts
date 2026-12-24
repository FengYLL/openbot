import { type Plugin, parseSync, Visitor } from "vite";

interface Replacement {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

const WIDE_CHARACTER = /[\u0100-\u{10ffff}]/u;

function asciiComment(comment: string): string {
  return comment.replace(
    /[\u0100-\uffff]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

function rawTemplateReplacements(program: ReturnType<typeof parseSync>["program"]): Replacement[] {
  const replacements: Replacement[] = [];
  new Visitor({
    TaggedTemplateExpression({ tag, quasi }) {
      if (tag.type !== "MemberExpression" || tag.object.type !== "Identifier" || tag.object.name !== "String") return;
      if (tag.computed || tag.property.type !== "Identifier" || tag.property.name !== "raw") return;
      if (!quasi.quasis.some(({ value }) => WIDE_CHARACTER.test(value.raw))) return;
      replacements.push({ start: tag.start, end: tag.end, text: "" });
      for (const { start, end, value } of quasi.quasis)
        replacements.push({ start, end, text: value.raw.replace(/[\\`$]/g, "\\$&") });
    },
  }).visit(program);
  return replacements;
}

export function latin1Source(): Plugin {
  return {
    name: "openbot:latin1-source",
    apply: "build",
    transform: {
      filter: { code: WIDE_CHARACTER },
      handler(code, id) {
        const parsed = parseSync(id, code, { astType: "js" });
        if (parsed.errors.length > 0) return null;
        const replacements = parsed.comments
          .filter(({ value }) => WIDE_CHARACTER.test(value))
          .map(({ start, end }): Replacement => ({ start, end, text: asciiComment(code.slice(start, end)) }));
        if (code.includes("String.raw")) replacements.push(...rawTemplateReplacements(parsed.program));
        if (replacements.length === 0) return null;
        let text = "";
        let copied = 0;
        for (const { start, end, text: replacement } of replacements.sort((left, right) => left.start - right.start)) {
          text += code.slice(copied, start) + replacement;
          copied = end;
        }
        return { code: text + code.slice(copied), map: null };
      },
    },
  };
}
