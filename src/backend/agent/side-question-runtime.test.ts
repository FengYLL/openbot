import type { AgentSummary, ConversationMessage, ConversationTraceStep } from "@openbot/contracts/ipc";
import { describe, expect, it } from "vitest";
import { sideQuestionLiveTurn, sideQuestionPrompt, sideQuestionRuntimeState } from "./side-question";
import { TurnTraces } from "./turn-traces";

const TEST_AGENT: AgentSummary = {
  id: "agent-claude",
  name: "Mina",
  title: "Operations",
  description: "Handles daily checks.",
  notifications: false,
  provider: "claude",
  model: "test-model",
  reasoningEffort: "medium",
  threadId: null,
  workspacePath: "/workspace",
  preview: "",
  updatedAt: null,
  avatarSeed: "mina",
  avatarHue: null,
  avatarUrl: null,
};

const QUESTION = { agentId: TEST_AGENT.id, question: "Are you still working on it?", earlier: [] };

describe("sideQuestionPrompt runtime state", () => {
  it("states the running turn and when it started", () => {
    const startedAt = Date.UTC(2026, 11, 24, 15, 0, 0);
    const runtime = sideQuestionRuntimeState("turn-42", startedAt);
    const prompt = sideQuestionPrompt(TEST_AGENT, [], QUESTION, null, undefined, runtime);
    expect(prompt).toContain(
      `<runtime_state>\n${JSON.stringify({ turnRunning: true, turnStartedAt: new Date(startedAt).toISOString() })}\n</runtime_state>`,
    );
  });

  it("writes unknown when no runtime state was read", () => {
    const prompt = sideQuestionPrompt(TEST_AGENT, [], QUESTION);
    expect(prompt).toContain('<runtime_state>\n{"turnRunning":"unknown","turnStartedAt":"unknown"}\n</runtime_state>');
  });

  it("reports an idle agent with no turn start time", () => {
    expect(sideQuestionRuntimeState(null, null)).toEqual({ turnRunning: false, turnStartedAt: null });
  });

  it("does not invent a start time for a running turn without one", () => {
    expect(sideQuestionRuntimeState("turn-7", null)).toEqual({ turnRunning: true, turnStartedAt: "unknown" });
  });
});

function message(id: string, turnId: string, itemType: string, text: string): ConversationMessage {
  return {
    id,
    turnId,
    itemType,
    text,
    author: "assistant",
    createdAt: "2026-12-25T00:00:00.000Z",
    status: "completed",
  };
}

function step(id: string, overrides: Partial<ConversationTraceStep>): ConversationTraceStep {
  return { id, kind: "tool", startedAt: "2026-12-25T00:00:00.000Z", endedAt: null, ...overrides };
}

describe("sideQuestionLiveTurn", () => {
  it("collects commentary and tool steps of the running turn only", () => {
    const messages = [
      message("m1", "turn-1", "commentary", "reading the tests"),
      message("m2", "turn-1", "commentary", "  "),
      message("m3", "turn-2", "commentary", "old turn"),
      message("m4", "turn-1", "agentMessage", "final answer draft"),
    ];
    const steps = [
      step("s1", { kind: "reasoning" }),
      step("s2", { toolName: "shell", command: "bun test", text: "12 passed", endedAt: "2026-12-25T00:01:00.000Z" }),
      step("s3", { toolName: "read_file", failed: true }),
    ];
    expect(sideQuestionLiveTurn(messages, "turn-1", steps)).toEqual({
      commentary: ["reading the tests"],
      steps: [
        {
          toolName: "shell",
          command: "bun test",
          progress: "12 passed",
          status: "done",
          startedAt: "2026-12-25T00:00:00.000Z",
          endedAt: "2026-12-25T00:01:00.000Z",
        },
        {
          toolName: "read_file",
          status: "failed",
          startedAt: "2026-12-25T00:00:00.000Z",
          endedAt: null,
        },
      ],
    });
  });

  it("returns null when there is no live turn data", () => {
    expect(sideQuestionLiveTurn([], null, [])).toBeNull();
    expect(sideQuestionLiveTurn([], "turn-1", [])).toBeNull();
  });

  it("puts the live turn in the prompt only when present", () => {
    const liveTurn = sideQuestionLiveTurn([message("m1", "turn-1", "commentary", "running the tests")], "turn-1", [
      step("s1", { toolName: "shell" }),
    ]);
    const withLive = sideQuestionPrompt(TEST_AGENT, [], QUESTION, null, undefined, undefined, liveTurn);
    expect(withLive).toContain("<live_turn>");
    expect(withLive).toContain('{"commentary":["running the tests"],"steps":[{"toolName":"shell"');
    const withoutLive = sideQuestionPrompt(TEST_AGENT, [], QUESTION);
    expect(withoutLive).not.toContain("<live_turn>");
  });
});

describe("TurnTraces.running", () => {
  it("returns current trace steps until the turn finishes", () => {
    const traces = new TurnTraces();
    traces.begin("turn-1", "2026-12-25T00:00:00.000Z", "codex");
    traces.observe("turn-1", "item-1", "tool", { completed: false, toolName: "shell", command: "bun test" });
    expect(traces.running("turn-1").map((item) => item.toolName)).toEqual(["shell"]);
    traces.take("turn-1", "2026-12-25T00:01:00.000Z");
    expect(traces.running("turn-1")).toEqual([]);
  });
});
