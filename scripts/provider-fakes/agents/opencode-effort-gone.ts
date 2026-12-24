import { logEntry, serveFakeAcpAgent } from "../acp-agent";

const MODEL = "ollama/qwen38-64k:latest";
const EFFORT = "medium";
const failingPrompts = Number(process.env.FAKE_OPENCODE_FAILING_PROMPTS ?? "1");
const workBeforeFailure = process.env.FAKE_OPENCODE_WORK_BEFORE_FAILURE === "1";
const refusesModelReset = process.env.FAKE_OPENCODE_REFUSES_MODEL_RESET === "1";
const errorMessage =
  process.env.FAKE_OPENCODE_ERROR_MESSAGE ?? `Internal error: Variant unavailable for ${MODEL}: ${EFFORT}`;

let effortsListed = true;
let prompts = 0;

const configOptions = () => [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: MODEL,
    options: [{ value: MODEL, name: MODEL }],
  },
  ...(effortsListed
    ? [
        {
          id: "effort",
          name: "Effort",
          category: "thought_level",
          type: "select",
          currentValue: EFFORT,
          options: ["low", EFFORT, "high"].map((value) => ({ value, name: value })),
        },
      ]
    : []),
];

serveFakeAcpAgent({
  initialize: (request, peer) =>
    peer.reply(request, { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] }),
  "session/new": (request, peer) =>
    peer.reply(request, { sessionId: `s-${process.pid}`, configOptions: configOptions() }),
  "session/set_config_option": (request, peer) => {
    const { configId, value } = request.params;
    logEntry({ event: "set", configId, value });
    if (!effortsListed && refusesModelReset) {
      peer.fail(request, { code: -32603, message: "Internal error: The model was not set." });
      return;
    }
    peer.reply(request, { configOptions: configOptions() });
  },
  "session/prompt": (request, peer) => {
    prompts += 1;
    const sessionId = request.params.sessionId ?? "";
    const text = (request.params.prompt ?? []).map((block) => block.text ?? "").join("\n");
    logEntry({ event: "prompt", text });
    const say = (messageId: string, answer: string) =>
      peer.notify("session/update", {
        sessionId,
        update: { sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text: answer } },
      });
    if (prompts > failingPrompts) {
      say(`m-${prompts}`, "Finished.");
      peer.reply(request, { stopReason: "end_turn" });
      return;
    }
    effortsListed = false;
    if (workBeforeFailure) {
      say(`m-${prompts}`, "I list the files.");
      const tool = { sessionId, toolCallId: "call-1", title: "glob", kind: "search" };
      peer.notify("session/update", {
        sessionId,
        update: { ...tool, sessionUpdate: "tool_call", status: "in_progress", rawInput: { pattern: "*" } },
      });
      peer.notify("session/update", {
        sessionId,
        update: { ...tool, sessionUpdate: "tool_call_update", status: "completed", rawOutput: { output: "a.txt" } },
      });
    }
    peer.fail(request, {
      code: -32603,
      message: errorMessage,
      data: { service: "session", errorName: "provider.no-route" },
    });
  },
});
