import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ConversationMessage } from "@openbot/contracts/ipc";
import { MARKDOWN_PREVIEW_SOURCE_LIMIT, markdownPreviewText } from "@openbot/contracts/markdown-preview-text";
import type { AgentMessage } from "@openbot/ui/data";
import { createRoot } from "solid-js";
import {
  parseFinishedChatMarkdown,
  parseStreamingChatMarkdown,
  walkChatMarkdown,
} from "../apps/mobile/src/features/chat/model/chat-markdown-parser";
import { chatTurnSummaries, turnThinkingSteps } from "../apps/mobile/src/features/chat/model/turn-thinking";
import { createTurnSteps } from "../src/renderer/src/features/conversation/turn-steps";

const OUT = resolve(import.meta.dirname, "../.openbot-build/thinking-step-long-text-e2e");
const REPORTED_ROW_CHARACTERS = 655_000;
const PREVIEW_DEADLINE_MS = 2_000;

const repeated = (unit: string) => unit.repeat(Math.ceil(REPORTED_ROW_CHARACTERS / unit.length));

function desktopThought(text: string): string {
  return createRoot((dispose) => {
    try {
      const items = [text];
      const steps = createTurnSteps({
        messages: () => [
          {
            id: "thought",
            turnId: "long-step",
            author: "agent",
            kind: "thinking",
            body: "",
            time: "10:00",
            items,
            itemIds: ["thought"],
          },
        ],
        lines: () => undefined,
        activeTurnId: () => null,
      });
      const [step] = steps.stepsOfTurn("long-step");
      assert.ok(step?.kind === "thinking");
      assert.equal(items[0], text, "the desktop preview changed the original message");
      return step.text;
    } finally {
      dispose();
    }
  });
}

interface StepsPlacement {
  live: string[];
  listed: Record<string, string[]>;
  trace: string[];
  phone: Record<string, number>;
}

function turnMessage(id: string, second: number, itemType?: string): ConversationMessage {
  return {
    id,
    turnId: "two-replies",
    author: itemType ? "assistant" : "user",
    text: id,
    createdAt: `2026-12-12T10:00:0${second}Z`,
    status: "completed",
    ...(itemType ? { itemType } : {}),
  };
}

function desktopRows(messages: readonly ConversationMessage[]): AgentMessage[] {
  const thoughts = messages.filter(({ itemType }) => itemType === "commentary");
  const thinking: AgentMessage = {
    id: "thinking",
    turnId: "two-replies",
    author: "agent",
    kind: "thinking",
    body: "",
    time: "10:00",
    items: thoughts.map(({ text }) => text),
    itemIds: thoughts.map(({ id }) => id),
    itemCreatedAt: thoughts.map(({ createdAt }) => createdAt),
  };
  const replies = messages.flatMap(({ id, itemType, text, createdAt }): AgentMessage[] =>
    itemType === "final_answer"
      ? [{ id, turnId: "two-replies", author: "agent", kind: "text", body: text, time: "10:00", createdAt }]
      : [],
  );
  return [thinking, ...replies];
}

function stepsPlacement(messages: ConversationMessage[], activeTurnId: string | null): StepsPlacement {
  return createRoot((dispose) => {
    try {
      const steps = createTurnSteps({
        messages: () => desktopRows(messages),
        lines: () => undefined,
        activeTurnId: () => activeTurnId,
        answerShown: () => true,
      });
      const replies = messages.filter(({ itemType }) => itemType === "final_answer").map(({ id }) => id);
      const listed = replies.flatMap((id) => {
        const list = steps.stepsAbove(id);
        return list ? [[id, list.map((step) => step.id)] as const] : [];
      });
      const phone = chatTurnSummaries(messages, activeTurnId, {}, new Set());
      return {
        live: steps.activeSteps().map(({ id }) => id),
        listed: Object.fromEntries(listed),
        trace: replies.filter((id) => steps.factsAbove(id) !== undefined),
        phone: Object.fromEntries([...phone].map(([id, summary]) => [id, summary.steps])),
      };
    } finally {
      dispose();
    }
  });
}

const longThoughts: Record<string, string> = {
  closingTagLines: `I will call the tool now.\n<tool_call>\n${repeated("</tool_call>\n")}`,
  closingTagsInline: `I will call the tool now.\n${repeated("</｜DSML｜invoke>")}`,
  chatTags: repeated("@[Research](agent:research) "),
  mathOpeners: repeated("$ x \\( "),
  splitEmoji: `${"a".repeat(MARKDOWN_PREVIEW_SOURCE_LIMIT - 1)}📎${repeated("b")}`,
};

const shortThoughts = [
  "Ask @[Research](agent:research) about $x^2$ and @[chart.png](attachment:abc/chart.png).",
  "Check \\(y\\) and \\[z\\] with **bold** and `code`.",
];

interface CaseReport {
  name: string;
  sourceCharacters: number;
  previewCharacters: number;
  milliseconds: number;
  phoneMilliseconds: number;
  endsWithEllipsis: boolean;
}

const report: {
  limit: number;
  long: CaseReport[];
  short: { text: string; preview: string }[];
  twoReplies: { running?: StepsPlacement; finished?: StepsPlacement };
  passed: boolean;
} = {
  limit: MARKDOWN_PREVIEW_SOURCE_LIMIT,
  long: [],
  short: [],
  twoReplies: {},
  passed: false,
};

try {
  for (const [name, thought] of Object.entries(longThoughts)) {
    const started = performance.now();
    const source = desktopThought(thought);
    assert.ok(source.length <= MARKDOWN_PREVIEW_SOURCE_LIMIT + 1, `${name}: the step source is not limited`);
    assert.ok(source.length >= MARKDOWN_PREVIEW_SOURCE_LIMIT && thought.startsWith(source.slice(0, -1)));
    const preview = markdownPreviewText(source);
    const milliseconds = Math.round(performance.now() - started);
    const message: ConversationMessage = {
      id: name,
      turnId: "long-step",
      author: "assistant",
      itemType: "commentary",
      createdAt: "2026-12-12T10:00:00Z",
      status: "streaming",
      text: thought,
    };
    const phoneStarted = performance.now();
    const [streaming] = turnThinkingSteps([message], "long-step");
    const [finished] = turnThinkingSteps([{ ...message, status: "completed" }], "long-step");
    assert.ok(streaming?.kind === "thought" && streaming.streaming);
    assert.ok(finished?.kind === "thought" && !finished.streaming);
    assert.equal(streaming.text, source);
    assert.equal(finished.text, source);
    assert.ok(parseStreamingChatMarkdown(streaming.text).length);
    assert.ok(parseFinishedChatMarkdown(finished.text).length);
    const phoneMilliseconds = Math.round(performance.now() - phoneStarted);
    assert.equal(message.text, thought, "the preview changed the original message");
    assert.ok(!/[\uD800-\uDFFF]/u.test(source), "the preview split a character");
    const result = {
      name,
      sourceCharacters: thought.length,
      previewCharacters: preview.length,
      milliseconds,
      phoneMilliseconds,
      endsWithEllipsis: preview.endsWith("…"),
    };
    report.long.push(result);
    assert.ok(result.endsWithEllipsis, `${name}: the cut thinking step does not end with an ellipsis`);
    assert.ok(milliseconds < PREVIEW_DEADLINE_MS, `${name}: the thinking step preview took ${milliseconds} ms`);
    assert.ok(phoneMilliseconds < PREVIEW_DEADLINE_MS, `${name}: the phone parser took ${phoneMilliseconds} ms`);
  }
  for (const thought of shortThoughts) {
    assert.equal(desktopThought(thought), thought, "a short thinking step changed");
    report.short.push({ text: thought, preview: markdownPreviewText(thought) });
  }
  assert.equal(report.short[0]?.preview, "Ask @Research about x^2 and chart.png.");
  assert.equal(report.short[1]?.preview, "Check y and z with bold and code.");
  const mentions: string[] = [];
  const body = "See @[A](agent:a) @[B](skill:b) @[C](mcp:c) @[Tab](tab:t) @[Hi](quote:q) @[Chat](thread:h)";
  let visibleText = "";
  walkChatMarkdown(parseFinishedChatMarkdown(body), (token) => {
    if (token.type.endsWith("Mention")) mentions.push(token.raw);
    if (token.type === "text") visibleText += token.text;
  });
  assert.deepEqual(mentions, ["@[A](agent:a)", "@[B](skill:b)", "@[C](mcp:c)", "@[Tab](tab:t)"]);
  assert.ok(visibleText.includes("“Hi” Chat"), "The phone lost a quote or a linked thread.");
  const fullMessage = `${"word ".repeat(MARKDOWN_PREVIEW_SOURCE_LIMIT)}last word`;
  assert.ok(markdownPreviewText(fullMessage).endsWith("last word"), "The full Markdown conversion lost the last word.");
  const running = [
    turnMessage("question", 0),
    turnMessage("first thought", 1, "commentary"),
    turnMessage("opener", 2, "final_answer"),
    turnMessage("later thought", 3, "commentary"),
  ];
  report.twoReplies.running = stepsPlacement(running, "two-replies");
  assert.deepEqual(report.twoReplies.running, {
    live: ["later thought"],
    listed: { opener: ["first thought"] },
    trace: ["opener"],
    phone: { opener: 2 },
  });
  report.twoReplies.finished = stepsPlacement([...running, turnMessage("final reply", 4, "final_answer")], null);
  assert.deepEqual(report.twoReplies.finished, {
    live: [],
    listed: { "final reply": ["first thought", "later thought"] },
    trace: ["opener", "final reply"],
    phone: { "final reply": 2 },
  });
  report.passed = true;
} finally {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(resolve(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
