import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { connect, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type DynamicRecord, isDynamicRecord } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import { CuaDriverActionTap } from "../src/main/cua-driver-action-tap";
import { parseAnswerLine } from "../src/main/cua-driver-structured-text";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, ".openbot-build/cua-driver-unconfirmed-typing-e2e");
const DEADLINE_MS = 10_000;
const STRUCTURED_TEXT_LABEL = "structuredContent as JSON, copied by OpenBot";
const DRIVER_HINT =
  "Only the first 0 characters landed. Read the field to confirm, then type only the missing rest; do not resend it all.";
const NEXT_CALL = { tool: "get_window_state", arguments: { pid: 4242, window_id: 17, since: "latest" } };

function zeroSentence(requested: number): string {
  return `type_text incomplete: delivered 0 of ${requested} character(s) via CGEvent (0ms delay); retry only the remaining suffix`;
}

function zeroTypeTextAnswer(): DynamicRecord {
  return {
    ok: true,
    result: {
      content: [{ type: "text", text: `${zeroSentence(65)}\nNext: ${DRIVER_HINT}` }],
      isError: true,
      structuredContent: {
        code: "type_text_incomplete",
        path: "key_events",
        effect: "partial",
        requested_chars: 65,
        delivered_chars: 0,
        retryable: true,
        retry_from_character: 0,
        hint: DRIVER_HINT,
        next_call: NEXT_CALL,
      },
    },
  };
}

function partialTypeTextAnswer(): DynamicRecord {
  const hint =
    "Only the first 3 characters landed. Read the field to confirm, then type only the missing rest; do not resend it all.";
  return {
    ok: true,
    result: {
      content: [
        {
          type: "text",
          text: `type_text incomplete: delivered 3 of 65 character(s) via CGEvent (0ms delay); retry only the remaining suffix\nNext: ${hint}`,
        },
      ],
      isError: true,
      structuredContent: {
        code: "type_text_incomplete",
        path: "key_events",
        effect: "partial",
        requested_chars: 65,
        delivered_chars: 3,
        retryable: true,
        retry_from_character: 3,
        hint,
        next_call: NEXT_CALL,
      },
    },
  };
}

function zeroRunStepsAnswer(): DynamicRecord {
  const message = zeroSentence(92);
  return {
    ok: true,
    result: {
      content: [
        {
          type: "text",
          text: `run_steps: step 1 of 2 failed; 0 step(s) ran before it, 1 not run\n1. type_text ERROR (action): ${message}\nNext: ${DRIVER_HINT}`,
        },
      ],
      isError: true,
      structuredContent: {
        ok: false,
        total: 2,
        executed: 1,
        failed_step: 0,
        steps: [
          {
            ok: false,
            tool: "type_text",
            phase: "action",
            message,
            code: "type_text_incomplete",
            hint: DRIVER_HINT,
            next_call: NEXT_CALL,
          },
        ],
      },
    },
  };
}

function typedAnswer(count: number): DynamicRecord {
  return {
    ok: true,
    result: {
      content: [{ type: "text", text: `Typed ${count} character(s).` }],
      structuredContent: { effect: "confirmed", delivered_chars: count },
    },
  };
}

function toolList(listed: "delay" | "plain" | "noTyping"): DynamicRecord {
  const properties =
    listed === "delay" ? { text: { type: "string" }, delay_ms: { type: "integer" } } : { text: { type: "string" } };
  const typing = listed === "noTyping" ? [] : [{ name: "type_text", input_schema: { type: "object", properties } }];
  return {
    ok: true,
    result: {
      tools: [
        ...typing,
        { name: "run_steps", input_schema: { type: "object", properties: { steps: { type: "array" } } } },
      ],
    },
  };
}

class FakeDriver {
  readonly requests: DynamicRecord[] = [];
  listed: "delay" | "plain" | "noTyping" = "delay";
  readonly #server: Server;

  constructor(path: string) {
    this.#server = createServer((socket) => {
      let buffer = "";
      socket.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          newline = buffer.indexOf("\n");
          const request = parseAnswerLine(line);
          assert.ok(request, `The tap sent a line that is not JSON: ${line}`);
          this.requests.push(request);
          socket.write(`${JSON.stringify(this.#answer(request))}\n`);
        }
      });
    });
    this.#server.listen(path);
  }

  #answer(request: DynamicRecord): DynamicRecord {
    if (request.method === "list") return toolList(this.listed);
    const args = isDynamicRecord(request.args) ? request.args : {};
    const text = typeof args.text === "string" ? args.text : "";
    if (request.name === "run_steps")
      return JSON.stringify(args.steps ?? []).includes('"zero"') ? zeroRunStepsAnswer() : typedAnswer(1);
    if (text.startsWith("zero")) return zeroTypeTextAnswer();
    if (text.startsWith("partial")) return partialTypeTextAnswer();
    return typedAnswer([...text].length);
  }

  close(): Promise<void> {
    return new Promise((done) => this.#server.close(() => done()));
  }
}

class LineClient {
  readonly #socket: Socket;
  #buffer = "";
  readonly #lines: string[] = [];

  constructor(path: string) {
    this.#socket = connect(path);
    this.#socket.on("data", (chunk) => {
      this.#buffer += chunk.toString("utf8");
      let newline = this.#buffer.indexOf("\n");
      while (newline >= 0) {
        this.#lines.push(this.#buffer.slice(0, newline));
        this.#buffer = this.#buffer.slice(newline + 1);
        newline = this.#buffer.indexOf("\n");
      }
    });
  }

  request(body: DynamicRecord): Promise<DynamicRecord> {
    this.#socket.write(`${JSON.stringify(body)}\n`);
    return new Promise((done, fail) => {
      const started = Date.now();
      const timer = setInterval(() => {
        const line = this.#lines.shift();
        if (line !== undefined) {
          clearInterval(timer);
          const parsed = parseAnswerLine(line);
          if (parsed) done(parsed);
          else fail(new Error(`The tap answer is not JSON: ${line}`));
        } else if (Date.now() - started > DEADLINE_MS) {
          clearInterval(timer);
          fail(new Error(`No answer to ${JSON.stringify(body).slice(0, 80)}`));
        }
      }, 10);
    });
  }

  close(): void {
    this.#socket.destroy();
  }
}

function resultOf(answer: DynamicRecord): DynamicRecord {
  return isDynamicRecord(answer.result) ? answer.result : {};
}

function structuredOf(answer: DynamicRecord): DynamicRecord {
  const { structuredContent } = resultOf(answer);
  return isDynamicRecord(structuredContent) ? structuredContent : {};
}

function textOf(answer: DynamicRecord): string {
  const { content } = resultOf(answer);
  return (Array.isArray(content) ? content : [])
    .flatMap((item) => (isDynamicRecord(item) && typeof item.text === "string" ? [item.text] : []))
    .join("\n");
}

function argsOf(request: DynamicRecord | undefined): DynamicRecord {
  return request && isDynamicRecord(request.args) ? request.args : {};
}

function stepsOf(request: DynamicRecord | undefined): DynamicRecord[] {
  const { steps } = argsOf(request);
  return (Array.isArray(steps) ? steps : []).filter(isDynamicRecord);
}

interface Check {
  name: string;
  sent: unknown;
  answer: string;
}

async function withTap(
  pacedTyping: boolean,
  work: string,
  label: string,
  run: (client: LineClient, driver: FakeDriver) => Promise<void>,
): Promise<void> {
  const driverSocket = join(work, `${label}-driver.sock`);
  const tapSocket = join(work, `${label}-tap.sock`);
  const driver = new FakeDriver(driverSocket);
  const tap = new CuaDriverActionTap(Date.now, undefined, null, false, pacedTyping);
  await Effect.runPromise(tap.listen({ upstream: driverSocket, tap: tapSocket }));
  const client = new LineClient(tapSocket);
  try {
    await run(client, driver);
  } finally {
    client.close();
    await Effect.runPromise(tap.close());
    await driver.close();
  }
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const work = await mkdtemp(join(tmpdir(), "openbot-unconfirmed-typing-e2e-"));
  const checks: Check[] = [];
  let passed = false;
  const record = (name: string, sent: unknown, answer: DynamicRecord) =>
    checks.push({ name, sent, answer: JSON.stringify(answer).slice(0, 2000) });
  try {
    await withTap(true, work, "mac", async (client, driver) => {
      const sentLast = () => driver.requests.at(-1);
      const pid = 4242;
      const window_id = 17;

      await client.request({ method: "call", name: "type_text", args: { pid, window_id, text: "ls -la" } });
      assert.equal(argsOf(sentLast()).delay_ms, 1, "A short type_text before the first list is paced.");
      record("short text before list", argsOf(sentLast()), {});

      await client.request({ method: "list" });
      await client.request({ method: "call", name: "type_text", args: { pid, window_id, text: "echo hello" } });
      assert.equal(argsOf(sentLast()).delay_ms, 1, "A short type_text is paced.");

      await client.request({ method: "call", name: "type_text", args: { pid, window_id, text: "abc", delay_ms: 0 } });
      assert.equal(argsOf(sentLast()).delay_ms, 0, "A delay_ms of 0 from the agent stays.");

      await client.request({ method: "call", name: "type_text", args: { pid, window_id, text: "x", delay_ms: 40 } });
      assert.equal(argsOf(sentLast()).delay_ms, 40, "A delay_ms from the agent stays.");

      await client.request({ method: "call", name: "type_text", args: { pid, window_id, text: "é".repeat(500) } });
      assert.equal(argsOf(sentLast()).delay_ms, 1, "Text of 500 characters is paced.");

      await client.request({ method: "call", name: "type_text", args: { pid, window_id, text: "y".repeat(501) } });
      assert.ok(!Object.hasOwn(argsOf(sentLast()), "delay_ms"), "Text of 501 characters keeps the batch.");

      const stepForms = [
        { tool: "type_text", args: { text: "one" } },
        { tool: "type_text", text: "two" },
        { type_text: { text: "three" } },
        { tool: "type_text", args: { text: "four", delay_ms: 0 } },
        { tool: "press_key", args: { key: "return" } },
      ];
      await client.request({ method: "call", name: "run_steps", args: { pid, window_id, steps: stepForms } });
      const steps = stepsOf(sentLast());
      record("run_steps step forms", steps, {});
      const firstArgs = isDynamicRecord(steps[0]?.args) ? steps[0].args : {};
      const thirdArgs = isDynamicRecord(steps[2]?.type_text) ? steps[2].type_text : {};
      const fourthArgs = isDynamicRecord(steps[3]?.args) ? steps[3].args : {};
      const fifthArgs = isDynamicRecord(steps[4]?.args) ? steps[4].args : {};
      assert.equal(firstArgs.delay_ms, 1, "A {tool, args} step is paced.");
      assert.equal(steps[1]?.delay_ms, 1, "A {tool, fields} step is paced.");
      assert.equal(thirdArgs.delay_ms, 1, "A {type_text: args} step is paced.");
      assert.equal(fourthArgs.delay_ms, 0, "A step delay_ms of 0 stays.");
      assert.ok(!Object.hasOwn(fifthArgs, "delay_ms"), "Other steps stay as they are.");

      const zero = await client.request({ method: "call", name: "type_text", args: { pid, window_id, text: "zero" } });
      record("zero type_text reply", argsOf(sentLast()), zero);
      const zeroText = textOf(zero);
      const zeroReport = structuredOf(zero);
      assert.ok(!zeroText.includes("retry only the remaining suffix"), "The zero reply asks for no retry.");
      assert.ok(!zeroText.includes(DRIVER_HINT), "The driver hint is gone from the text.");
      assert.ok(zeroText.includes("the field showed no change"), "The text says that the field showed no change.");
      assert.ok(zeroText.includes("Read the screen before you type again"), "The text asks for a read first.");
      assert.ok(!zeroText.includes("retry_from_character"), "The structured text copy has no retry offset.");
      assert.ok(zeroText.includes(STRUCTURED_TEXT_LABEL), "The tap still copies the structured content.");
      assert.equal(zeroReport.code, "type_text_incomplete");
      assert.equal(zeroReport.retryable, false);
      assert.equal(zeroReport.effect, "indeterminate");
      assert.ok(!Object.hasOwn(zeroReport, "retry_from_character"));
      assert.ok(!Object.hasOwn(zeroReport, "delivered_chars"));
      assert.deepEqual(zeroReport.next_call, NEXT_CALL, "The read call of the driver stays.");

      const batch = await client.request({
        method: "call",
        name: "run_steps",
        args: { pid, window_id, steps: [{ tool: "type_text", args: { text: "zero" } }] },
      });
      const batchSent = stepsOf(sentLast());
      record("zero run_steps reply", batchSent, batch);
      const batchText = textOf(batch);
      const batchStep = (() => {
        const { steps: reported } = structuredOf(batch);
        return Array.isArray(reported) && isDynamicRecord(reported[0]) ? reported[0] : {};
      })();
      assert.ok(batchText.startsWith("run_steps: step 1 of 2 failed"), "The batch header stays.");
      assert.ok(!batchText.includes("retry only the remaining suffix"), "The failed step asks for no retry.");
      assert.ok(
        batchText.includes("1. type_text ERROR (action): type_text sent the keys"),
        "The step line is changed.",
      );
      assert.ok(!batchText.includes(DRIVER_HINT), "The driver hint is gone from the batch text.");
      assert.ok(String(batchStep.message).startsWith("type_text sent the keys"), "The step message is changed.");
      assert.ok(String(batchStep.hint).startsWith("Read the screen"), "The step hint is changed.");
      assert.equal(batchStep.code, "type_text_incomplete");
      assert.equal(structuredOf(batch).failed_step, 0, "The batch still stops at the failed step.");

      const partial = await client.request({
        method: "call",
        name: "type_text",
        args: { pid, window_id, text: "partial" },
      });
      record("partial type_text reply", argsOf(sentLast()), partial);
      assert.equal(structuredOf(partial).retry_from_character, 3, "A positive count stays as it is.");
      assert.equal(structuredOf(partial).retryable, true);
      assert.ok(textOf(partial).includes("retry only the remaining suffix"), "A positive count keeps its text.");

      const aliasForms = [{ tool: "type", args: { text: "alias" } }, { type: { text: "keyed alias" } }];
      await client.request({ method: "call", name: "run_steps", args: { pid, window_id, steps: aliasForms } });
      const aliasSteps = stepsOf(sentLast());
      record("run_steps type alias", aliasSteps, {});
      const aliasArgs = isDynamicRecord(aliasSteps[0]?.args) ? aliasSteps[0].args : {};
      const keyedAlias = isDynamicRecord(aliasSteps[1]?.type) ? aliasSteps[1].type : {};
      assert.equal(aliasArgs.delay_ms, 1, "A {tool: type} step is paced.");
      assert.equal(keyedAlias.delay_ms, 1, "A {type: args} step is paced.");

      const longSteps = ["a", "b", "c"].map((letter) => ({ tool: "type_text", args: { text: letter.repeat(200) } }));
      await client.request({ method: "call", name: "run_steps", args: { pid, window_id, steps: longSteps } });
      const budgetSteps = stepsOf(sentLast()).map((step) => (isDynamicRecord(step.args) ? step.args.delay_ms : null));
      record("run_steps paced total", budgetSteps, {});
      assert.deepEqual(budgetSteps, [1, 1, undefined], "One call paces at most 500 characters in total.");

      driver.listed = "noTyping";
      await client.request({ method: "list" });
      await client.request({ method: "call", name: "type_text", args: { pid, window_id, text: "still paced" } });
      assert.equal(argsOf(sentLast()).delay_ms, 1, "A list without type_text changes nothing.");

      driver.listed = "plain";
      await client.request({ method: "list" });
      await client.request({ method: "call", name: "type_text", args: { pid, window_id, text: "no schema" } });
      assert.ok(!Object.hasOwn(argsOf(sentLast()), "delay_ms"), "No pacing when the driver lists no delay_ms.");
    });

    await withTap(false, work, "other", async (client, driver) => {
      await client.request({ method: "list" });
      await client.request({ method: "call", name: "type_text", args: { pid: 1, window_id: 2, text: "abc" } });
      assert.ok(!Object.hasOwn(argsOf(driver.requests.at(-1)), "delay_ms"), "Other systems keep the batch.");
      const zero = await client.request({
        method: "call",
        name: "type_text",
        args: { pid: 1, window_id: 2, text: "zero" },
      });
      record("zero reply on other systems", argsOf(driver.requests.at(-1)), zero);
      assert.equal(structuredOf(zero).retry_from_character, 0, "Other systems keep the driver reply.");
    });
    passed = true;
  } finally {
    writeFileSync(join(OUT, "report.json"), `${JSON.stringify({ passed, checks }, null, 2)}\n`);
    await rm(work, { recursive: true, force: true });
  }
}

await main();
process.stdout.write(`Wrote ${join(OUT, "report.json")}\n`);
