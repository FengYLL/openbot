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

const VERSION = 88;
const TABLE = "agent_routine_models";
const COLUMNS = ["routine_id", "provider", "model", "provider_account_id", "reasoning_effort", "updated_at"];
const STAMP = "2026-12-24T09:00:00.000Z";
const SOURCES = new Set([VERSION - 1]);
for (const released of releasedDatabaseCases()) {
  const version = released.migrations.at(-1);
  if (version && version >= 8 && version < VERSION) SOURCES.add(version);
}

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

function open(version?: number): DatabaseSync {
  const db = openHarnessDatabase();
  databases.push(db);
  if (version !== undefined) {
    buildDatabaseAtVersion(db, version);
    seedEveryTable(db);
    migrateOpenBotDatabase(db, { throughVersion: VERSION - 1 });
  }
  return db;
}

function tableExists(db: DatabaseSync): boolean {
  return query(db, `SELECT name FROM sqlite_master WHERE type = 'table' AND name = '${TABLE}'`).length > 0;
}

function expectHealthy(db: DatabaseSync): void {
  expect(latestAppliedVersion(db)).toBe(VERSION);
  expect(query(db, "PRAGMA foreign_keys")).toEqual([{ foreign_keys: 1 }]);
  expect(healthProblems(db)).toEqual([]);
}

describe("agent routine model migration", () => {
  it.each([...SOURCES])("keeps all data from schema %i and gives no routine a model", (version) => {
    const db = open(version);
    const before = readTableRows(db);
    expect(before.get("projection_agent_routines")?.rows.length).toBeGreaterThan(0);
    migrateOpenBotDatabase(db, { throughVersion: VERSION });
    const after = readTableRows(db);
    expect(after.get(TABLE)?.rows).toEqual([]);
    after.delete(TABLE);
    expect(after).toEqual(before);
    expectHealthy(db);
  });

  it("rolls back the table if the marker fails and permits a retry", () => {
    const db = open(VERSION - 1);
    const before = readTableRows(db);
    db.exec(`CREATE TEMP TRIGGER fail_marker BEFORE INSERT ON schema_migrations WHEN new.version=${VERSION}
      BEGIN SELECT RAISE(ABORT, 'fixture failure'); END;`);
    expect(() => migrateOpenBotDatabase(db)).toThrow(`migration to version ${VERSION} failed`);
    expect(latestAppliedVersion(db)).toBe(VERSION - 1);
    expect(tableExists(db)).toBe(false);
    expect(readTableRows(db)).toEqual(before);
    expect(query(db, "PRAGMA foreign_keys")).toEqual([{ foreign_keys: 1 }]);
    db.exec("DROP TRIGGER fail_marker");
    migrateOpenBotDatabase(db, { throughVersion: VERSION });
    expect(tableExists(db)).toBe(true);
    expectHealthy(db);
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
    expect(tableExists(db)).toBe(false);
  });

  it("keeps a model when it runs again and deletes it with its routine", () => {
    const db = open();
    migrateOpenBotDatabase(db, { throughVersion: VERSION });
    db.prepare(
      `INSERT INTO projection_agent_routines
         (routine_id, agent_id, name, instruction, active, timezone, created_at, updated_at, last_event_sequence)
       VALUES ('inbox', 'chief', 'Inbox check', 'Look for new mail. 界', 1, 'UTC', ?, ?, 1)`,
    ).run(STAMP, STAMP);
    const insert = db.prepare(
      `INSERT INTO ${TABLE} (${COLUMNS.join(", ")}) VALUES (?, 'codex', 'small', NULL, 'low', ?)`,
    );
    insert.run("inbox", STAMP);
    expect(() => insert.run("missing", STAMP)).toThrow("FOREIGN KEY");
    const before = readTableRows(db);
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(VERSION);
    migrateOpenBotDatabase(db, { throughVersion: VERSION });
    expect(readTableRows(db)).toEqual(before);
    db.exec("DELETE FROM projection_agent_routines WHERE routine_id = 'inbox'");
    expect(query(db, `SELECT * FROM ${TABLE}`)).toEqual([]);
    expectHealthy(db);
  });
});
