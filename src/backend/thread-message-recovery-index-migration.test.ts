// @vitest-environment node

import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildDatabaseAtVersion,
  healthProblems,
  latestAppliedVersion,
  openHarnessDatabase,
  query,
  readTableRows,
  releasedDatabaseCases,
  seedEveryTable,
} from "./migration-harness";
import { LATEST_SCHEMA_VERSION, migrateOpenBotDatabase, NewerDatabaseError } from "./openbot-database-schema";

const VERSION = 89;
const INDEX = "thread_messages_recovery";
const SOURCES = new Set([VERSION - 1]);
for (const released of releasedDatabaseCases()) {
  const version = released.migrations.at(-1);
  if (version && version >= 8 && version < VERSION) SOURCES.add(version);
}

const CANDIDATE = `(
  status = 'streaming'
  OR message_json GLOB '*"questionPrompt"*'
  OR message_json GLOB '*"nearPayment"*'
  OR message_json GLOB '*"subagents"*'
)`;
const UNFINISHED = `(
  status = 'streaming'
  OR message_json GLOB '*"questionPrompt"*'
     AND json_type(message_json, '$.questionPrompt.resolution') = 'null'
     AND json_type(message_json, '$.questionPrompt') = 'object'
  OR message_json GLOB '*"nearPayment"*'
     AND json_extract(message_json, '$.nearPayment.state') = 'sending'
  OR message_json GLOB '*"subagents"*'
     AND json_extract(message_json, '$.itemType') = 'subagents'
     AND EXISTS (
       SELECT 1 FROM json_each(message_json, '$.subagents')
       WHERE json_extract(value, '$.status') = 'running'
     )
)`;
const ORDER = "ORDER BY created_at, ordinal, message_id";
const BEFORE_SQL = `SELECT message_id FROM projection_thread_messages NOT INDEXED
  WHERE thread_id = ? AND ${UNFINISHED} ${ORDER}`;
const AFTER_SQL = `SELECT message_id FROM projection_thread_messages INDEXED BY ${INDEX}
  WHERE thread_id = ? AND ${CANDIDATE} AND ${UNFINISHED} ${ORDER}`;

const THREAD = "recovery-thread";
const MESSAGES: readonly (readonly [id: string, status: string, json: string, createdAt?: string])[] = [
  ["late-streaming", "streaming", '{"id":"late-streaming"}', "2026-12-01T10:00:00.000Z"],
  ["plain", "completed", '{"id":"plain","text":"\\"questionPrompt\\" \\"subagents\\" 界"}'],
  ["unknown-status", "future-status", '{"id":"unknown-status"}'],
  ["empty-status", "", '{"id":"empty-status"}'],
  ["other-case", "STREAMING", '{"id":"other-case"}'],
  ["not-an-object", "completed", '["questionPrompt","nearPayment","subagents"]'],
  ["open-question", "completed", '{"questionPrompt" : {"requestId":1,"questions":[],"resolution":null}}'],
  ["answered-question", "completed", '{"questionPrompt":{"requestId":1,"resolution":{"status":"answered"}}}'],
  ["no-resolution", "completed", '{"questionPrompt":{"requestId":1}}'],
  ["null-question", "completed", '{"questionPrompt":null}'],
  ["sending", "completed", '{"nearPayment":{"state":"sending"}}'],
  ["paid", "completed", '{"nearPayment":{"state":"paid"}}'],
  ["running", "completed", '{"itemType":"subagents","subagents":[{"status":"completed"},{"status":"running"}]}'],
  ["finished", "completed", '{"itemType":"subagents","subagents":[{"status":"completed"}]}'],
  ["other-item", "completed", '{"itemType":"text","subagents":[{"status":"running"}]}'],
  ["no-subagents", "completed", '{"itemType":"subagents","subagents":null}'],
  ["old-streaming", "streaming", "{}", "1970-01-01T00:00:00.000Z"],
  ["no-date", "streaming", "{}", ""],
];
const UNFINISHED_IDS = ["no-date", "old-streaming", "open-question", "running", "sending", "late-streaming"];

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

function open(version: number): DatabaseSync {
  const db = openHarnessDatabase();
  databases.push(db);
  buildDatabaseAtVersion(db, version);
  seedEveryTable(db);
  const at = "2026-11-01T10:00:00.000Z";
  db.prepare(
    `INSERT INTO projection_threads (thread_id, agent_id, title, created_at, updated_at, last_event_sequence)
     VALUES (?, 'recovery-agent', 'Chat', ?, ?, 1)`,
  ).run(THREAD, at, at);
  const insert = db.prepare(
    `INSERT INTO projection_thread_messages
       (thread_id, message_id, author, status, created_at, ordinal, message_json, last_event_sequence)
     VALUES (?, ?, 'assistant', ?, ?, 7, ?, 1)`,
  );
  for (const [id, status, json, createdAt] of MESSAGES) insert.run(THREAD, id, status, createdAt ?? at, json);
  migrateOpenBotDatabase(db, { throughVersion: VERSION - 1 });
  return db;
}

function hasIndex(db: DatabaseSync): boolean {
  return query(db, "SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?", INDEX).length === 1;
}

function ids(db: DatabaseSync, sql: string, threadId = THREAD): string[] {
  return query(db, sql, threadId).map((row) => String(row.message_id));
}

function expectUpgraded(db: DatabaseSync, before: ReturnType<typeof readTableRows>): void {
  expect(readTableRows(db)).toEqual(before);
  expect(hasIndex(db)).toBe(true);
  expect(ids(db, AFTER_SQL)).toEqual(UNFINISHED_IDS);
  for (const { thread_id } of query(db, "SELECT thread_id FROM projection_threads"))
    expect(ids(db, AFTER_SQL, String(thread_id))).toEqual(ids(db, BEFORE_SQL, String(thread_id)));
  expect(latestAppliedVersion(db)).toBe(VERSION);
  expect(query(db, "PRAGMA foreign_keys")).toEqual([{ foreign_keys: 1 }]);
  expect(healthProblems(db)).toEqual([]);
}

describe("thread message recovery index migration", () => {
  it.each([...SOURCES])("keeps all data from schema %i and finds the same unfinished messages", (version) => {
    const db = open(version);
    const before = readTableRows(db);
    expect(ids(db, BEFORE_SQL)).toEqual(UNFINISHED_IDS);
    migrateOpenBotDatabase(db, { throughVersion: VERSION });
    expectUpgraded(db, before);
  });

  it("keeps the index current when a message starts, settles, changes and goes away", () => {
    const db = open(VERSION - 1);
    migrateOpenBotDatabase(db, { throughVersion: VERSION });
    const change = db.prepare(
      "UPDATE projection_thread_messages SET status = ?, message_json = ? WHERE message_id = ?",
    );
    change.run("interrupted", "{}", "old-streaming");
    change.run("completed", '{"questionPrompt":{"resolution":{"status":"expired"}}}', "open-question");
    change.run("streaming", "{}", "plain");
    change.run("completed", '{"nearPayment":{"state":"sending"}}', "paid");
    db.exec("DELETE FROM projection_thread_messages WHERE message_id = 'running'");
    expect(ids(db, AFTER_SQL)).toEqual(["no-date", "paid", "plain", "sending", "late-streaming"]);
    expect(ids(db, AFTER_SQL)).toEqual(ids(db, BEFORE_SQL));
    db.prepare("DELETE FROM projection_threads WHERE thread_id = ?").run(THREAD);
    expect(ids(db, AFTER_SQL)).toEqual([]);
    expect(healthProblems(db)).toEqual([]);
  });

  it("rolls back the index if the marker fails and permits a retry", () => {
    const db = open(VERSION - 1);
    const before = readTableRows(db);
    db.exec(`CREATE TEMP TRIGGER fail_marker BEFORE INSERT ON schema_migrations WHEN new.version = ${VERSION}
      BEGIN SELECT RAISE(ABORT, 'fixture failure'); END;`);
    expect(() => migrateOpenBotDatabase(db)).toThrow(`migration to version ${VERSION} failed`);
    expect(latestAppliedVersion(db)).toBe(VERSION - 1);
    expect(hasIndex(db)).toBe(false);
    expect(readTableRows(db)).toEqual(before);
    expect(query(db, "PRAGMA foreign_keys")).toEqual([{ foreign_keys: 1 }]);
    db.exec("DROP TRIGGER fail_marker");
    migrateOpenBotDatabase(db, { throughVersion: VERSION });
    expectUpgraded(db, before);
  });

  it("rolls back if the index name is taken and permits a retry", () => {
    const db = open(VERSION - 1);
    const before = readTableRows(db);
    db.exec(`CREATE TABLE ${INDEX} (conflict TEXT)`);
    expect(() => migrateOpenBotDatabase(db)).toThrow(`migration to version ${VERSION} failed`);
    expect(latestAppliedVersion(db)).toBe(VERSION - 1);
    db.exec(`DROP TABLE ${INDEX}`);
    expect(readTableRows(db)).toEqual(before);
    migrateOpenBotDatabase(db, { throughVersion: VERSION });
    expectUpgraded(db, before);
  });

  it("refuses a downgrade and an incomplete history before it changes the database", () => {
    const db = open(VERSION - 1);
    const before = readTableRows(db);
    db.prepare("INSERT INTO schema_migrations VALUES (?, 'now')").run(LATEST_SCHEMA_VERSION + 1);
    expect(() => migrateOpenBotDatabase(db)).toThrow(NewerDatabaseError);
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(LATEST_SCHEMA_VERSION + 1);
    db.exec("DELETE FROM schema_migrations WHERE version = 20");
    expect(() => migrateOpenBotDatabase(db)).toThrow("missing version 20");
    expect(readTableRows(db)).toEqual(before);
    expect(hasIndex(db)).toBe(false);
  });

  it("runs again on a database that has the index before the marker", () => {
    const db = open(VERSION - 1);
    migrateOpenBotDatabase(db, { throughVersion: VERSION });
    const before = readTableRows(db);
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(VERSION);
    migrateOpenBotDatabase(db, { throughVersion: VERSION });
    expectUpgraded(db, before);
  });
});
