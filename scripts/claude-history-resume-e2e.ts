import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, renameSync, truncateSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { redactPostText } from "@openbot/logging";
import { Effect } from "effect";
import { AgentStore } from "../src/backend/agent-store";
import { claudeHistoryReader } from "../src/backend/claude-history";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import type { ProviderHistoryFragment } from "../src/backend/provider-history";
import { importProviderHistory } from "../src/backend/provider-history-import";

const OUT = resolve(import.meta.dirname, "../.openbot-build/claude-history-resume-e2e");
const TURNS = 200;
const SESSION = "11111111-2222-4333-8444-555555555555";
const PROJECT = "-tmp-resume-project";

interface Start {
  label: string;
  sentTurns: number;
  chatMessages: number;
  ms: number;
}

const report: { turns: number; starts: Start[]; savedIndexCases: string[]; passed: boolean; error?: string } = {
  turns: TURNS,
  starts: [],
  savedIndexCases: [],
  passed: false,
};

interface TranscriptRecord {
  type: "user" | "assistant" | "system";
  uuid: string;
  message?: { role: "user" | "assistant"; content: unknown; [field: string]: unknown };
  [field: string]: unknown;
}

let parent: string | null = null;
let clock = Date.parse("2026-11-01T08:00:00.000Z");

function transcriptLine(record: TranscriptRecord): string {
  clock += 1000;
  const line = JSON.stringify({
    parentUuid: parent,
    isSidechain: false,
    sessionId: SESSION,
    cwd: "/tmp/resume-project",
    timestamp: new Date(clock).toISOString(),
    ...record,
  });
  if (record.isSidechain !== true) parent = record.uuid;
  return line;
}

function turns(prefix: string, count: number): string {
  const lines: string[] = [];
  const push = (record: TranscriptRecord) => lines.push(transcriptLine(record));
  for (let index = 0; index < count; index += 1) {
    const turn = `${prefix}${index}`;
    push({ type: "user", uuid: `u-${turn}`, message: { role: "user", content: `Prompt ${turn}` } });
    for (let tool = 0; tool < 3; tool += 1) {
      const id = `toolu_${turn}_${tool}`;
      push({
        type: "assistant",
        uuid: `a-${turn}-${tool}`,
        message: {
          id: `msg_${turn}_${tool}`,
          type: "message",
          role: "assistant",
          model: "claude-haiku-5-5",
          content: [{ type: "tool_use", id, name: "Read", input: { file_path: `/tmp/resume-project/${tool}.ts` } }],
          stop_reason: "tool_use",
        },
      });
      push({
        type: "user",
        uuid: `r-${turn}-${tool}`,
        message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "file text" }] },
      });
    }
    push({
      type: "assistant",
      uuid: `a-${turn}-final`,
      message: {
        id: `msg_${turn}_final`,
        type: "message",
        role: "assistant",
        model: "claude-haiku-5-5",
        content: [{ type: "text", text: `Answer ${turn}` }],
        stop_reason: "end_turn",
      },
    });
  }
  return `${lines.join("\n")}\n`;
}

async function run(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "openbot-claude-history-resume-"));
  const projectDirectory = join(root, "claude", "projects", PROJECT);
  mkdirSync(projectDirectory, { recursive: true });
  const transcript = join(projectDirectory, `${SESSION}.jsonl`);
  const database = new OpenBotDatabase(join(root, "state"));
  try {
    const agentStore = new AgentStore(join(root, "state"), join(root, "home"), database);
    await runCauseEffect(agentStore.initialize());
    const agent = await runCauseEffect(agentStore.getOrCreate("resume-agent", "Resume agent", "Resume agent"));
    const threadId = await runCauseEffect(agentStore.ensureThreadId(agent.id));
    const readHistory = claudeHistoryReader({
      configDirectory: join(root, "claude"),
      projectDirectoryName: PROJECT,
      indexDirectory: join(root, "index"),
    });
    const answers = () =>
      database
        .readConversation(agent.id, threadId)
        .messages.map((message) => message.text)
        .filter((text) => text.startsWith("Answer "));
    const start = async (label: string): Promise<Start> => {
      const began = performance.now();
      const result = await Effect.runPromise(
        importProviderHistory({
          database,
          readHistory: (request, consume) =>
            readHistory(request, (fragment) => {
              if (fragment.complete) sent += 1;
              return consume(fragment);
            }),
          sessionId: "resume-session",
          provider: "claude",
          externalSessionId: SESSION,
          agentId: agent.id,
          publicThreadId: threadId,
          cwd: "/tmp/resume-project",
          findDelivery: () => null,
          findMessageDelivery: () => null,
          redactModelText: redactPostText,
          quietRoutineDelivery: () => false,
        }),
      );
      const entry = {
        label,
        sentTurns: sent,
        chatMessages: answers().length,
        ms: Math.round(performance.now() - began),
      };
      sent = 0;
      report.starts.push(entry);
      assert.ok(result.turns <= entry.sentTurns);
      return entry;
    };
    let sent = 0;

    writeFileSync(transcript, turns("t", TURNS));
    assert.equal((await start("first import")).sentTurns, TURNS);
    assert.equal(answers().length, TURNS);
    assert.equal((await start("unchanged, saves the turn list")).sentTurns, TURNS);
    const unchanged = await start("unchanged, resumes");
    assert.equal(unchanged.sentTurns, 1, "an unchanged transcript sends only the newest turn");
    assert.equal(unchanged.chatMessages, TURNS, "the chat keeps every answer");

    appendFileSync(transcript, turns("n", 5));
    const added = await start("five new turns");
    assert.equal(added.sentTurns, 6, "the newest earlier turn and the five new turns are sent");
    assert.ok(answers().includes("Answer n4"), "a turn made while OpenBot was closed imports");
    assert.equal(added.chatMessages, TURNS + 5);

    parent = `a-t${TURNS - 10}-final`;
    appendFileSync(transcript, turns("fork", 1));
    const fork = await start("rewind to an older turn");
    assert.ok(fork.sentTurns > 1, "a changed branch sends all of its turns");
    assert.ok(answers().includes("Answer fork0"), "the turn of the new branch imports");
    assert.equal(fork.chatMessages, TURNS + 6, "the chat keeps the answers of the earlier branch");

    parent = null;
    writeFileSync(transcript, turns("rewritten", 3));
    const rewritten = await start("rewritten transcript");
    assert.equal(rewritten.sentTurns, 3, "a rewritten transcript sends all of its turns");
    assert.ok(answers().includes("Answer rewritten2"), "the rewritten turns import");
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
}

async function checkSavedIndex(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "openbot-claude-history-index-"));
  const projectDirectory = join(root, "claude", "projects", PROJECT);
  mkdirSync(projectDirectory, { recursive: true });
  const transcript = join(projectDirectory, `${SESSION}.jsonl`);
  const savedIndex = join(root, "saved");
  const savedIndexFile = join(savedIndex, "openbot-claude-history", `${SESSION}.sqlite`);
  let freshIndexes = 0;
  const read = async (indexDirectory: string, items: "none" | "full", signal?: AbortSignal) => {
    const fragments: ProviderHistoryFragment[] = [];
    await Effect.runPromise(
      claudeHistoryReader({ configDirectory: join(root, "claude"), projectDirectoryName: PROJECT, indexDirectory })(
        { threadId: SESSION, items },
        (fragment) =>
          Effect.sync(() => {
            fragments.push(fragment);
            return true;
          }),
      ),
      signal ? { signal } : undefined,
    );
    return fragments;
  };
  const readFresh = (items: "none" | "full") => {
    freshIndexes += 1;
    return read(join(root, `fresh-${freshIndexes}`), items);
  };
  const matchesFreshIndex = async (label: string) => {
    for (const items of ["full", "none", "full"] as const) {
      assert.deepEqual(await read(savedIndex, items), await readFresh(items), `${label}: ${items}`);
    }
    const together = await Promise.all([read(savedIndex, "none"), read(savedIndex, "full"), read(savedIndex, "full")]);
    const full = await readFresh("full");
    assert.deepEqual(together, [await readFresh("none"), full, full], `${label}: reads at the same time`);
    assert.deepEqual(await read(savedIndex, "full"), full, `${label}: full read`);
    const before = readFileSync(savedIndexFile);
    assert.deepEqual(await read(savedIndex, "full"), full, `${label}: unchanged`);
    assert.ok(
      before.equals(readFileSync(savedIndexFile)),
      `${label}: an unchanged transcript does not write the index`,
    );
    report.savedIndexCases.push(label);
  };
  const editSavedIndex = (sql: string) => {
    const index = new DatabaseSync(savedIndexFile);
    try {
      index.exec(sql);
    } finally {
      index.close();
    }
  };
  try {
    parent = null;
    writeFileSync(transcript, turns("s", 20));
    await matchesFreshIndex("first read");

    appendFileSync(transcript, turns("added", 2));
    await matchesFreshIndex("appended turns");

    appendFileSync(
      transcript,
      `${transcriptLine({ type: "user", uuid: "u-open", message: { role: "user", content: "Prompt open" } })}\n`,
    );
    await matchesFreshIndex("turn that is not complete");

    const answer = transcriptLine({
      type: "assistant",
      uuid: "a-open",
      message: { role: "assistant", content: [{ type: "text", text: "Answer open" }], stop_reason: "end_turn" },
    });
    appendFileSync(transcript, answer.slice(0, 40));
    await matchesFreshIndex("line that is not complete");
    appendFileSync(transcript, `${answer.slice(40)}\n`);
    await matchesFreshIndex("completed line and turn");

    appendFileSync(
      transcript,
      `${transcriptLine({
        type: "assistant",
        uuid: "a-side",
        isSidechain: true,
        message: { role: "assistant", content: [{ type: "text", text: "Side answer" }], stop_reason: "end_turn" },
      })}\n`,
    );
    await matchesFreshIndex("sidechain");

    parent = "a-s10-final";
    appendFileSync(transcript, turns("branch", 1));
    await matchesFreshIndex("new branch");

    const kept = parent;
    parent = null;
    appendFileSync(
      transcript,
      `${transcriptLine({
        type: "system",
        uuid: "boundary",
        subtype: "compact_boundary",
        compactMetadata: { preservedMessages: { anchorUuid: "boundary", uuids: [kept] } },
      })}\n${turns("compacted", 2)}`,
    );
    await matchesFreshIndex("compaction");

    const metadataOnly = await readFresh("none");
    for (let steps = 0; steps < 60; steps += 3) {
      const controller = new AbortController();
      const stopped = read(savedIndex, steps % 2 ? "full" : "none", controller.signal).catch(() => undefined);
      for (let step = 0; step < steps; step += 1) await new Promise<void>((next) => setImmediate(next));
      controller.abort();
      await stopped;
      assert.deepEqual(await read(savedIndex, "none"), metadataOnly, `aborted after ${steps} steps`);
    }
    await matchesFreshIndex("aborted reads");

    editSavedIndex(
      "UPDATE history_meta SET value = value WHERE key = 'size'; DELETE FROM selected; UPDATE turn_metadata SET final_answer_uuid = NULL;",
    );
    await matchesFreshIndex("index that an older release wrote after this one");

    editSavedIndex("DROP TRIGGER derived_key_cleared; DELETE FROM history_meta WHERE key = 'derived_key';");
    await matchesFreshIndex("index of an older release");

    truncateSync(transcript, Math.floor(readFileSync(transcript).length / 2));
    await matchesFreshIndex("truncated transcript");

    parent = null;
    writeFileSync(`${transcript}.new`, turns("replaced", 4));
    renameSync(`${transcript}.new`, transcript);
    await matchesFreshIndex("replaced transcript");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

try {
  await run();
  await checkSavedIndex();
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  for (const entry of report.starts) {
    process.stdout.write(
      `${entry.label}: ${entry.sentTurns} turns sent, ${entry.chatMessages} answers, ${entry.ms} ms\n`,
    );
  }
  process.stdout.write(`saved index equals a new index: ${report.savedIndexCases.join(", ")}\n`);
  process.stdout.write(report.passed ? "PASS\n" : `FAIL: ${report.error ?? "unknown"}\n`);
}
