import { CONVERSATION_TRACE_TEXT_LIMIT } from "@openbot/contracts/ipc";
import { redactText } from "@openbot/logging";
import { describe, expect, it } from "vitest";
import { redactMcpValues } from "../mcp-redaction";
import type { ThreadItem } from "../protocol";
import { toolFailureText, toolInputText, toolResultText } from "./thread-items";

const secret = "tok_9f8e7d6c5b4a3210";
const redact = (text: string) => redactMcpValues(text, [secret]);

function item(fields: { type: string; status: string; [key: string]: unknown }): ThreadItem {
  return { id: "item-1", ...fields };
}

describe("toolFailureText", () => {
  it("gives no text for a step that did not fail", () => {
    expect(toolFailureText(item({ type: "mcpToolCall", status: "completed", error: secret }), redact)).toBeNull();
  });

  it("masks a secret in the error of a failed tool", () => {
    const text = toolFailureText(
      item({ type: "mcpToolCall", status: "failed", error: { message: `401 for key ${secret}` } }),
      redact,
    );
    expect(text).toBe("401 for key •••");
  });

  it("masks a secret that the cut would divide", () => {
    const filler = "x".repeat(CONVERSATION_TRACE_TEXT_LIMIT - 8);
    const text = toolFailureText(
      item({ type: "dynamicToolCall", status: "failed", result: `${filler}${secret}` }),
      redact,
    );
    expect(text).toBe(`${filler}•••`);
    expect(text?.length).toBeLessThanOrEqual(CONVERSATION_TRACE_TEXT_LIMIT);
  });

  it("gives the error of a failed browser result in place of its page snapshot", () => {
    const result = JSON.stringify({
      tabId: "tab-1",
      status: "failed",
      error: `TypeError: no chat list for ${secret}`,
      steps: 3,
      snapshot: { title: "Chats", elements: Array.from({ length: 2000 }, (_, index) => `[e${index}] button`) },
    });
    const text = toolFailureText(
      item({
        type: "dynamicToolCall",
        namespace: "openbot_browser",
        tool: "run_script",
        status: "failed",
        contentItems: [
          { type: "inputText", text: result },
          { type: "inputText", text: "The tab was closed." },
        ],
      }),
      redact,
    );
    expect(text).toBe("TypeError: no chat list for •••\nThe tab was closed.");
  });

  it("keeps the end of a long command output, where the error is", () => {
    const output = `${"line\n".repeat(CONVERSATION_TRACE_TEXT_LIMIT)}npm ERR! token ${secret} is not valid`;
    const text = toolFailureText(item({ type: "toolCall", name: "Bash", status: "failed", error: output }), redact);
    expect(text?.endsWith("npm ERR! token ••• is not valid")).toBe(true);
    expect(text?.length).toBe(CONVERSATION_TRACE_TEXT_LIMIT);
  });
});

describe("toolResultText", () => {
  it("masks a secret in the result of a finished tool", () => {
    const text = toolResultText(
      item({ type: "toolCall", name: "mcp__openbot__create_routine", status: "completed", output: `saved ${secret}` }),
      redact,
    );
    expect(text).toBe("saved •••");
  });
});

describe("toolInputText", () => {
  const redactInput = (text: string) => redactText(redact(text));
  const call = (input: unknown) =>
    item({ type: "dynamicToolCall", namespace: "shop", tool: "find", status: "completed", arguments: input });

  it("masks saved values, known key formats and secret fields in the input of a tool", () => {
    const key = `sk-ant-api03-${"a1B2".repeat(10)}`;
    const input = { query: `orders of ${secret}`, note: key, login: { password: "plum-tree-42" }, page: 2 };
    for (const sent of [input, JSON.stringify(input)]) {
      const text = toolInputText(call(sent), redactInput) ?? "";
      expect(text).toContain("orders of •••");
      expect(text).toContain('"password":"[redacted]"');
      expect(text).toContain('"page":2');
      expect(text).not.toContain(secret);
      expect(text).not.toContain(key);
      expect(text).not.toContain("plum-tree-42");
    }
  });

  it("keeps a long input whole and masked, and leaves out a very long input", () => {
    const filler = "x ".repeat(CONVERSATION_TRACE_TEXT_LIMIT);
    const text = toolInputText(call({ text: `${filler}${secret}`, page: 2 }), redactInput);
    expect(text).toBe(JSON.stringify({ text: `${filler}•••`, page: 2 }));
    expect(redactInput(text ?? "")).toBe(text);
    expect(toolInputText(call({ content: "x ".repeat(20_000) }), redactInput)).toBeNull();
  });

  it("gives the input of the tool that a bridged call runs, and none for a command", () => {
    const bridged = item({
      type: "dynamicToolCall",
      namespace: "openbot",
      tool: "tool_call",
      status: "completed",
      arguments: { name: "openbot.history_search", arguments: { query: "mango", limit: 10 } },
    });
    expect(toolInputText(bridged, redactInput)).toBe('{"query":"mango","limit":10}');
    const sent = { query: "mango", limit: 10 };
    const acp = { type: "toolCall", toolKind: "other", status: "completed" };
    const search = { name: "openbot.history_search", arguments: sent };
    for (const wrapped of [
      { name: "call", arguments: { ServerName: "openbot", ToolName: "history_search", Arguments: sent } },
      { name: "call", arguments: { ServerName: "openbot", ToolName: "tool_call", Arguments: search } },
      { name: "Run mcp_openbot_tool_call", arguments: search },
      { name: "Run mcp_openbot_history_search", arguments: sent },
    ])
      expect(toolInputText(item({ ...acp, ...wrapped }), redactInput)).toBe('{"query":"mango","limit":10}');
    expect(
      toolInputText(item({ type: "commandExecution", status: "completed", command: "ls" }), redactInput),
    ).toBeNull();
  });
});
