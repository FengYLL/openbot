import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AcpAgentClient } from "../src/backend/acp-client";
import type { AcpFlavor } from "../src/backend/acp-flavor";
import { OPENCODE_ACP_FLAVOR } from "../src/backend/acp-flavor-opencode";
import type { AgentClient } from "../src/backend/agent-client";
import { type AppServerNotification, getRecord, getString, isRecord } from "../src/backend/protocol";
import { installFakeAgent, runTurn, startThread, stopClients } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.openbot-build/opencode-background-slow-reply-e2e");
const QUIET_LIMIT_MS = 15_000;
const SLOW_REPLY_MS = 20_000;
const STALL_LIMIT_MS = 25_000;
const WAIT_MS = 90_000;
const ANSWER = "The background task finished: DONE.";

interface TurnEnd {
  status: string | null;
  answers: string[];
  backgroundTurns: number;
  endedAfterStepMs: number;
}

interface Report {
  passed: boolean;
  slowReply: TurnEnd | null;
  noReply: TurnEnd | null;
  otherFlavor: TurnEnd | null;
}

const root = await mkdtemp(join(tmpdir(), "openbot-opencode-background-slow-reply-e2e-"));
const release = join(root, "release");
const report: Report = { passed: false, slowReply: null, noReply: null, otherFlavor: null };
const { backgroundReplyAfterStep: _replyWait, ...flavorWithoutReplyWait } = OPENCODE_ACP_FLAVOR;
const clients: AgentClient[] = [];

async function backgroundTurnEnd(
  name: string,
  replyDelay: string,
  flavor: AcpFlavor = OPENCODE_ACP_FLAVOR,
): Promise<TurnEnd> {
  const workspace = join(root, name, "workspace");
  await mkdir(workspace, { recursive: true });
  const executable = join(root, name, "bin", "opencode");
  await installFakeAgent(executable, "opencode-background-turn", {
    FAKE_RELEASE: release,
    FAKE_LOG: join(root, `${name}.jsonl`),
    FAKE_REPLY_DELAY_MS: replyDelay,
  });
  const client = new AcpAgentClient({ executable, version: "2.6.6", source: "managed" }, 10_000, {
    provider: "opencode",
    flavor,
    argv: ["acp"],
    env: {},
    signInMessage: "Sign in to the fake agent.",
    turnStallMs: STALL_LIMIT_MS,
  });
  clients.push(client);
  client.start();
  const thread = await startThread(client, { cwd: workspace });
  const events: { method: string; turnId: string | null; unprompted: boolean; status: string | null; item: unknown }[] =
    [];
  const waiters = new Set<() => void>();
  client.on("notification", (notification: AppServerNotification) => {
    const params = notification.params;
    if (getString(params, "threadId") !== thread) return;
    const turn = getRecord(params, "turn");
    events.push({
      method: notification.method,
      turnId: getString(params, "turnId") ?? getString(turn, "id"),
      unprompted: isRecord(params) && params.unprompted === true,
      status: getString(turn, "status"),
      item: isRecord(params) ? params.item : null,
    });
    for (const waiter of waiters) waiter();
  });
  const until = (label: string, find: (event: (typeof events)[number]) => boolean) =>
    new Promise<(typeof events)[number]>((found, fail) => {
      const check = () => {
        const event = events.find(find);
        if (!event) return;
        waiters.delete(check);
        clearTimeout(timer);
        found(event);
      };
      const timer = setTimeout(() => {
        waiters.delete(check);
        fail(new Error(`${name}: timed out waiting for ${label}.`));
      }, WAIT_MS);
      waiters.add(check);
      check();
    });
  assert.equal((await runTurn(client, thread, { text: "background" })).status, "completed");
  const background = await until("the background turn", (event) => event.method === "turn/started" && event.unprompted);
  await until(
    "the open step of the background turn",
    (event) =>
      event.turnId === background.turnId &&
      event.method === "item/started" &&
      isRecord(event.item) &&
      event.item.id === "tool_bg_check",
  );
  await writeFile(join(release, thread), "");
  const stepEnded = await until(
    "the end of the step",
    (event) =>
      event.turnId === background.turnId &&
      event.method === "item/completed" &&
      isRecord(event.item) &&
      event.item.id === "tool_bg_check",
  );
  const stepEndedAt = Date.now();
  assert.ok(stepEnded);
  const ended = await until(
    "the end of the background turn",
    (event) => event.method === "turn/completed" && event.turnId === background.turnId,
  );
  return {
    status: ended.status,
    answers: events
      .filter(
        (event) =>
          event.method === "item/completed" &&
          event.turnId === background.turnId &&
          isRecord(event.item) &&
          event.item.type === "agentMessage" &&
          event.item.phase === "final_answer",
      )
      .map((event) => (isRecord(event.item) ? String(event.item.text) : "")),
    backgroundTurns: events.filter((event) => event.method === "turn/started" && event.unprompted).length,
    endedAfterStepMs: Date.now() - stepEndedAt,
  };
}

try {
  await mkdir(release);
  const [slowReply, noReply, otherFlavor] = await Promise.all([
    backgroundTurnEnd("slow-reply", String(SLOW_REPLY_MS)),
    backgroundTurnEnd("no-reply", "Infinity"),
    backgroundTurnEnd("other-flavor", String(SLOW_REPLY_MS), flavorWithoutReplyWait),
  ]);
  report.slowReply = slowReply;
  report.noReply = noReply;
  report.otherFlavor = otherFlavor;
  assert.equal(slowReply.status, "completed");
  assert.deepEqual(
    slowReply.answers,
    [ANSWER],
    "A reply that starts more than 15 s after the last step shows in the same background turn.",
  );
  assert.equal(slowReply.backgroundTurns, 1, "The slow reply does not start a second background turn.");
  assert.ok(
    slowReply.endedAfterStepMs >= SLOW_REPLY_MS,
    `The background turn waits for the slow reply: ended ${slowReply.endedAfterStepMs} ms after the step.`,
  );
  assert.equal(noReply.status, "completed");
  assert.deepEqual(noReply.answers, [], "A background turn with no reply has no answer.");
  assert.ok(
    noReply.endedAfterStepMs >= STALL_LIMIT_MS - QUIET_LIMIT_MS / 3,
    `A background turn that never replies ends at the stall limit, not after 15 s: ended ${noReply.endedAfterStepMs} ms after the step.`,
  );
  assert.deepEqual(otherFlavor.answers, [], "A flavor without the reply wait does not wait for the slow reply.");
  assert.ok(
    otherFlavor.endedAfterStepMs < SLOW_REPLY_MS,
    `A flavor without the reply wait keeps the 15 s end: ended ${otherFlavor.endedAfterStepMs} ms after the step.`,
  );
  report.passed = true;
} finally {
  await stopClients(clients);
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
}
process.stdout.write(`PASS opencode-background-slow-reply-e2e: ${join(OUT, "report.json")}\n`);
