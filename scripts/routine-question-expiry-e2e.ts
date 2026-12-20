import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { ConversationSnapshot } from "@openbot/contracts/ipc";
import { normalizeUiBlockSpec } from "@openbot/contracts/ui-blocks";
import { Effect } from "effect";
import { AttentionRegistry } from "../src/backend/agent/attention-registry";
import { CodexAppServerClient } from "../src/backend/app-server-client";
import { runCauseEffect } from "../src/backend/effect-boundary";
import type { RequestId } from "../src/backend/protocol";

const OUT = resolve(import.meta.dirname, "../.openbot-build/routine-question-expiry-e2e");
const THREAD = "main-thread";
const LIMIT_MS = 30;

class RecordingClient extends CodexAppServerClient {
  readonly answers = new Map<RequestId, string>();
  readonly #waiters = new Map<RequestId, () => void>();

  answered(id: RequestId): Promise<void> {
    if (this.answers.has(id)) return Promise.resolve();
    return new Promise((done) => this.#waiters.set(id, done));
  }

  override get running(): boolean {
    return true;
  }

  override respond(id: RequestId, result: unknown): void {
    this.answers.set(id, JSON.stringify(result));
    this.#waiters.get(id)?.();
    this.#waiters.delete(id);
  }
}

const client = new RecordingClient("/nonexistent/codex");
const snapshot: ConversationSnapshot = {
  agentId: "agent-1",
  threadId: THREAD,
  activeTurnId: null,
  revision: 0,
  messages: [],
};
const routineTurns = new Set<string>();
const lateAnswers: string[] = [];
const registry = new AttentionRegistry({
  userAnswerLimitMs: LIMIT_MS,
  lateAnswerTarget: (_agentId, publicThreadId) => (publicThreadId === THREAD ? {} : null),
  sendLateAnswer: (_agentId, _target, text) => lateAnswers.push(text),
  conversation: {
    agentForThread: (threadId) => (threadId === THREAD ? "agent-1" : undefined),
    publicThreadId: (_agentId, threadId) => threadId,
    ensureSnapshot: () => snapshot,
    emitConversation: () => {
      snapshot.revision += 1;
    },
  },
  browser: {
    listTabs: () => [],
    toolCanUseTab: () => false,
    beginTakeover: () => Effect.succeed(false),
    endTakeover: () => {},
  },
  hostedSites: { prepareApproval: () => Effect.succeed(null), resolveApproval: () => Effect.void },
  routines: {
    markNeedsAttention: () => {},
    markRunningForTurn: () => {},
    runsTurn: (turnId) => routineTurns.has(turnId),
  },
  emit: () => {},
  emitError: () => {},
  emitRuntimeSnapshot: () => {},
});

let nextRequest = 1;

function ask(turnId: string): number {
  const id = nextRequest++;
  registry.surfaceDynamicPrompt(client, {
    id,
    method: "item/tool/call",
    params: {
      threadId: THREAD,
      turnId,
      callId: `call-${id}`,
      namespace: "openbot",
      tool: "ask_user",
      arguments: {
        questions: [
          { id: "q1", header: "Draft", question: "Which draft?", options: [{ label: "A" }, { label: "B" }] },
          { id: "q2", header: "Send", question: "Send now?", options: [{ label: "Yes" }, { label: "No" }] },
        ],
      },
    },
  });
  return id;
}

function cardOf(turnId: string, id: number) {
  return snapshot.messages.find((message) => message.id === `question-prompt:${turnId}:${id}`)?.questionPrompt;
}

function openCard(id: number) {
  return registry.runtimeAttention().pendingPrompts.find((pending) => pending.requestId === id);
}

const steps: Array<{ step: string; result: unknown }> = [];

async function step(name: string, run: () => Promise<unknown>) {
  steps.push({ step: name, result: await run() });
  process.stdout.write(`ok - ${name}\n`);
}

await step("a workflow step question expires at the answer limit", async () => {
  const turnId = "workflow-step-turn";
  routineTurns.add(turnId);
  const id = ask(turnId);
  await client.answered(id);
  const toolResult = client.answers.get(id) ?? "";
  assert.match(toolResult, /expired before the user answered/u);
  assert.doesNotMatch(toolResult, /stays open/u);
  assert.equal(openCard(id), undefined);
  registry.clearForTurn(THREAD, turnId, true);
  assert.equal(cardOf(turnId, id)?.resolution?.status, "expired");
  const late = await runCauseEffect(
    registry.respondToPrompt({ requestId: id, answers: { q1: ["A"], q2: ["Yes"] } }),
  ).then(
    () => "accepted",
    () => "refused",
  );
  assert.equal(late, "refused");
  assert.deepEqual(lateAnswers, []);
  return { toolResult, resolution: cardOf(turnId, id)?.resolution, lateAnswer: late };
});

await step("a routine question expires when the provider stops waiting", async () => {
  const turnId = "routine-provider-stop-turn";
  routineTurns.add(turnId);
  const id = ask(turnId);
  registry.cancelRequest(client, id, true);
  assert.equal(openCard(id), undefined);
  assert.equal(cardOf(turnId, id)?.resolution?.status, "expired");
  assert.deepEqual(lateAnswers, []);
  return { resolution: cardOf(turnId, id)?.resolution };
});

await step("a routine question expires when its provider restarts", async () => {
  const turnId = "routine-provider-restart-turn";
  routineTurns.add(turnId);
  const id = ask(turnId);
  registry.detachPromptsOf("codex");
  await client.answered(id);
  assert.match(client.answers.get(id) ?? "", /expired before the user answered/u);
  assert.equal(openCard(id), undefined);
  assert.deepEqual(lateAnswers, []);
  return { resolution: cardOf(turnId, id)?.resolution };
});

await step("a spoken message keeps a routine form waiting until it expires", async () => {
  const turnId = "routine-spoken-turn";
  routineTurns.add(turnId);
  const id = nextRequest++;
  const spec = normalizeUiBlockSpec({
    type: "confirm",
    title: "Send the report?",
    fields: [{ label: "To", value: "team@example.com" }],
    actions: [{ id: "send", label: "Send", style: "primary" }],
  });
  assert(spec, "the form spec is invalid");
  registry.surfaceUiBlock(
    client,
    { id, method: "item/tool/call", params: { threadId: THREAD, turnId }, detachAfterMs: LIMIT_MS },
    { blockId: `block-${id}`, spec },
  );
  registry.releaseForUserMessage("agent-1", THREAD, turnId, true, true);
  assert.equal(client.answers.has(id), false, "the spoken message closed or detached the routine form");
  assert.notEqual(openCard(id), undefined);
  await client.answered(id);
  const toolResult = client.answers.get(id) ?? "";
  assert.match(toolResult, /expired/u);
  assert.doesNotMatch(toolResult, /waiting/u);
  assert.equal(openCard(id), undefined);
  assert.deepEqual(lateAnswers, []);
  return { toolResult };
});

await step("a main chat question still stays open for a late answer", async () => {
  const turnId = "chat-turn";
  const id = ask(turnId);
  await client.answered(id);
  assert.match(client.answers.get(id) ?? "", /stays open/u);
  registry.clearForTurn(THREAD, turnId, true);
  assert.equal(openCard(id)?.detached, true);
  await runCauseEffect(registry.respondToPrompt({ requestId: id, answers: { q1: ["B"], q2: ["No"] } }));
  assert.equal(cardOf(turnId, id)?.resolution?.status, "answered");
  assert.deepEqual(lateAnswers, ["> Which draft?\n\nB\n\n> Send now?\n\nNo"]);
  return { resolution: cardOf(turnId, id)?.resolution, lateAnswers: [...lateAnswers] };
});

await mkdir(OUT, { recursive: true });
await writeFile(resolve(OUT, "report.json"), `${JSON.stringify(steps, null, 2)}\n`);
process.stdout.write(`Wrote ${resolve(OUT, "report.json")}\n`);
