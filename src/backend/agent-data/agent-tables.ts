import { access, chmod, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  type ReadSharedTableInput,
  SHARED_TABLE_READ_LIMITS,
  type SharedTable,
  type SharedTableCell,
  type SharedTablePage,
} from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { redactPostText } from "@openbot/logging";
import { Effect, Schema, Semaphore } from "effect";
import {
  AGENT_DATABASE_LIMITS,
  AGENT_DATABASE_METADATA_TABLE,
  type AgentDatabaseLimits,
  type AgentDatabaseParameter,
  type AgentDatabaseRows,
  type AgentDatabaseStatement,
  type AgentDatabaseValue,
} from "./agent-database-protocol";
import { type AgentDatabaseCheck, type AgentSchemaChange, checkAgentSql, schemaChange } from "./agent-database-rules";
import type { AgentDatabaseSupervisor } from "./agent-database-supervisor";

export interface AgentTablesOptions {
  sharedRoot: string;
  supervisor: AgentDatabaseSupervisor;
  agentExists: (agentId: string) => boolean;
}

export interface AgentTableSummary {
  name: string;
  ownerAgentId: string | null;
  ownerDeleted: boolean;
  rowCount: number | null;
  sql: string;
}

export interface AgentDatabaseQueryResult {
  columns: string[];
  rows: AgentDatabaseValue[][];
  truncated: boolean;
}

export interface AgentDatabaseWriteResult {
  changes: number;
  lastInsertRowid: number | null;
}

type AgentTableResult = { ok: true; value: AgentDatabaseRows } | { ok: false; message: string; overPageSize?: boolean };

const DIRECTORY = "Data";
const FILE_NAME = "agent-data.db";
const SECRET_MARGIN_CHARS = 16_000;
const PAGE_CELL_CHARS = SHARED_TABLE_READ_LIMITS.cellText + SECRET_MARGIN_CHARS;
const WIDE_ROW_BYTES = 16_000_000;
const MAX_JSON_BYTES_PER_CHAR = 6;

const HIDDEN_TABLES = `name NOT LIKE 'sqlite~_%' ESCAPE '~' AND name <> '${AGENT_DATABASE_METADATA_TABLE}'`;

export class AgentTables {
  readonly #directory: string;
  readonly #path: string;
  readonly #supervisor: AgentDatabaseSupervisor;
  readonly #agentExists: (agentId: string) => boolean;
  readonly #schemaLock = Semaphore.makeUnsafe(1);
  #ready: Effect.Effect<AgentDatabaseCheck<true>, AgentTablesError> | null = null;

  constructor(options: AgentTablesOptions) {
    this.#directory = join(options.sharedRoot, DIRECTORY);
    this.#path = join(this.#directory, FILE_NAME);
    this.#supervisor = options.supervisor;
    this.#agentExists = options.agentExists;
  }

  list(): Effect.Effect<AgentDatabaseCheck<AgentTableSummary[]>, AgentTablesError> {
    return this.#schemaLock.withPermit(this.#listWithSchemaLockHeld());
  }

  #listWithSchemaLockHeld(): Effect.Effect<AgentDatabaseCheck<AgentTableSummary[]>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<
      AgentDatabaseCheck<AgentTableSummary[]>,
      AgentTablesError
    > {
      const ready = yield* this.#ensure();
      if (!ready.ok) return ready;

      const schema = yield* this.#catalogRows(
        `SELECT name, sql FROM sqlite_master WHERE type = 'table' AND ${HIDDEN_TABLES}`,
      );
      if (!schema.ok) return schema;

      const names = schema.value.map((row) => String(row[0]));
      const [owners, counts] = yield* Effect.all([this.#owners(), this.#rowCounts(names)], {
        concurrency: "unbounded",
      });
      if (!owners.ok) return owners;
      return {
        ok: true,
        value: schema.value.map((row) => {
          const name = String(row[0]);
          const ownerAgentId = owners.value.get(name) ?? null;
          return {
            name,
            ownerAgentId,
            ownerDeleted: ownerAgentId !== null && !this.#agentExists(ownerAgentId),
            rowCount: counts.get(name) ?? null,
            sql: row[1] === null ? "" : String(row[1]),
          };
        }),
      };
    });
  }

  listShared(): Effect.Effect<SharedTable[], AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<SharedTable[], AgentTablesError> {
      const tables = yield* this.list();
      if (!tables.ok)
        return yield* new AgentTablesError({ message: sourceText("error.backend.sharedDataUnavailable") });
      return tables.value.map(({ name, ownerAgentId, rowCount }) => ({ name, ownerAgentId, rowCount }));
    });
  }

  readPage(input: ReadSharedTableInput): Effect.Effect<SharedTablePage, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<SharedTablePage, AgentTablesError> {
      const ready = yield* this.#ensure();
      if (!ready.ok) return yield* new AgentTablesError({ message: sourceText("error.backend.sharedDataUnavailable") });
      const schema = yield* this.#readForUser(
        `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ? AND ${HIDDEN_TABLES}`,
        [input.name],
      );
      if (schema.rows.length === 0)
        return yield* new AgentTablesError({ message: sourceText("error.backend.sharedTableMissing") });
      const { columns } = yield* this.#readForUser(`SELECT * FROM "${quote(input.name)}" LIMIT 0`, []);
      const matching = matchingRows(input, columns);
      const sorted = input.sort && columns.includes(input.sort.column) ? input.sort : null;
      const order = [
        ...(sorted
          ? [`"${quote(sorted.column)}" COLLATE NOCASE ${sorted.descending ? "DESC" : "ASC"} NULLS LAST`]
          : []),
        ...(/\bWITHOUT\s+ROWID\b/iu.test(String(schema.rows[0]?.[0] ?? "")) ? [] : ["rowid"]),
      ];
      const count = yield* this.#readForUser(`SELECT COUNT(*) ${matching.sql}`, matching.parameters);
      const page = yield* this.#readRowsForUser(
        `SELECT * ${matching.sql}${order.length > 0 ? ` ORDER BY ${order.join(", ")}` : ""} LIMIT ? OFFSET ?`,
        matching.parameters,
        input.offset,
        columns,
      );
      const total = Number(count.rows[0]?.[0] ?? 0);
      const end = input.offset + page.rows.length;
      return {
        columns: page.columns,
        rows: page.rows,
        total,
        next: page.rows.length > 0 && end < total ? end : null,
      };
    });
  }

  #readRowsForUser(
    sql: string,
    parameters: AgentDatabaseParameter[],
    offset: number,
    columns: readonly string[],
  ): Effect.Effect<Pick<SharedTablePage, "columns" | "rows">, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<
      Pick<SharedTablePage, "columns" | "rows">,
      AgentTablesError
    > {
      const page = yield* this.#sendForUser(sql, [...parameters, SHARED_TABLE_READ_LIMITS.rows, offset]);
      if (page.ok || !page.overPageSize) {
        const { columns: names, rows } = yield* readResult(page);
        return { columns: names, rows: rows.map((row) => row.map((cell) => cellForUser(cell, PAGE_CELL_CHARS))) };
      }
      const nameBytes = jsonBytes(columns);
      const cellBytes = (WIDE_ROW_BYTES - nameBytes) / columns.length;
      const readChars = Math.min(PAGE_CELL_CHARS, Math.floor(cellBytes / MAX_JSON_BYTES_PER_CHAR) - 2);
      const wide = yield* readResult(
        yield* this.#sendForUser(sql, [...parameters, 1, offset], {
          maxResultBytes: WIDE_ROW_BYTES,
          maxCellChars: readChars,
        }),
      );
      return {
        columns: wide.columns,
        rows: wide.rows.map((row) =>
          fitRow(
            row.map((cell) => cellForUser(cell, readChars)),
            SHARED_TABLE_READ_LIMITS.pageBytes - nameBytes,
          ),
        ),
      };
    });
  }

  #readForUser(sql: string, parameters: AgentDatabaseParameter[]): Effect.Effect<AgentDatabaseRows, AgentTablesError> {
    return this.#sendForUser(sql, parameters).pipe(Effect.flatMap(readResult));
  }

  #sendForUser(
    sql: string,
    parameters: AgentDatabaseParameter[],
    limits: Pick<AgentDatabaseLimits, "maxResultBytes" | "maxCellChars"> = {
      maxResultBytes: SHARED_TABLE_READ_LIMITS.pageBytes,
      maxCellChars: PAGE_CELL_CHARS,
    },
  ): Effect.Effect<AgentTableResult, AgentTablesError> {
    return this.#send({ mode: "read", sql, parameters, limits: { ...AGENT_DATABASE_LIMITS, ...limits } });
  }

  query(
    sql: string,
    parameters: AgentDatabaseParameter[],
    maxResultBytes: number = AGENT_DATABASE_LIMITS.maxResultBytes,
  ): Effect.Effect<AgentDatabaseCheck<AgentDatabaseQueryResult>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<
      AgentDatabaseCheck<AgentDatabaseQueryResult>,
      AgentTablesError
    > {
      const checked = yield* this.#prepare(sql, "read");
      if (!checked.ok) return checked;
      const limit = Math.min(maxResultBytes, AGENT_DATABASE_LIMITS.maxResultBytes);
      const result = yield* this.#send({
        mode: "read",
        sql: checked.value,
        parameters,
        limits: { ...AGENT_DATABASE_LIMITS, maxResultBytes: limit, maxCellChars: limit },
      });
      if (!result.ok) return { ok: false, message: result.message };
      const { columns, rows, truncated } = result.value;
      return { ok: true, value: { columns, rows, truncated } };
    });
  }

  execute(
    agentId: string,
    sql: string,
    parameters: AgentDatabaseParameter[],
  ): Effect.Effect<AgentDatabaseCheck<AgentDatabaseWriteResult>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<
      AgentDatabaseCheck<AgentDatabaseWriteResult>,
      AgentTablesError
    > {
      const checked = yield* this.#prepare(sql, "write");
      if (!checked.ok) return checked;
      const change = schemaChange(checked.value);
      if (change === null) return yield* this.#write(checked.value, parameters, []);
      return yield* this.#schemaLock.withPermit(this.#changeSchema(agentId, change, checked.value, parameters));
    });
  }

  remove(agentId: string, name: string): Effect.Effect<AgentDatabaseCheck<string>, AgentTablesError> {
    const remove = Effect.gen({ self: this }, function* (): Effect.fn.Return<
      AgentDatabaseCheck<string>,
      AgentTablesError
    > {
      const table = yield* this.#find(name);
      if (!table.ok) return table;

      const owner = table.value.ownerAgentId;
      if (owner !== null && this.#isProtectedFrom(agentId, owner)) {
        return {
          ok: false,
          message: `${table.value.name} was created by another agent. Ask that agent to remove it, or the user can remove it in agent settings.`,
        };
      }
      return yield* this.#drop(table.value.name);
    });
    return this.#schemaLock.withPermit(remove);
  }

  removeAsUser(name: string): Effect.Effect<void, AgentTablesError> {
    const remove = Effect.gen({ self: this }, function* (): Effect.fn.Return<void, AgentTablesError> {
      const table = yield* this.#find(name);
      if (!table.ok) return yield* new AgentTablesError({ message: table.message });
      const dropped = yield* this.#drop(table.value.name);
      if (!dropped.ok) return yield* new AgentTablesError({ message: dropped.message });
    });
    return this.#schemaLock.withPermit(remove);
  }

  prewarm(): Effect.Effect<void> {
    return Effect.tryPromise(() => access(this.#path)).pipe(
      Effect.andThen(Effect.try(() => this.#supervisor.prewarm())),
      Effect.ignore,
    );
  }

  dispose(): void {
    this.#supervisor.dispose();
  }

  #changeSchema(
    agentId: string,
    change: AgentSchemaChange,
    sql: string,
    parameters: AgentDatabaseParameter[],
  ): Effect.Effect<AgentDatabaseCheck<AgentDatabaseWriteResult>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<
      AgentDatabaseCheck<AgentDatabaseWriteResult>,
      AgentTablesError
    > {
      const existing = yield* this.#tableNames();
      if (!existing.ok) return existing;
      if (change === "create" && existing.value.length >= INPUT_LIMITS.sharedTables) {
        return {
          ok: false,
          message: `There are already ${INPUT_LIMITS.sharedTables} tables. Add columns or rows to a table that exists, or remove one you created.`,
        };
      }
      const protectedTables = yield* this.#tablesProtectedFrom(agentId);
      if (!protectedTables.ok) return protectedTables;
      return yield* Effect.uninterruptible(
        Effect.gen({ self: this }, function* (): Effect.fn.Return<
          AgentDatabaseCheck<AgentDatabaseWriteResult>,
          AgentTablesError
        > {
          const result = yield* this.#write(sql, parameters, protectedTables.value);
          if (!result.ok) return result;
          yield* this.#forgetRemovedTables();
          yield* this.#claimNewTables(agentId, existing.value);
          return result;
        }),
      );
    });
  }

  #write(
    sql: string,
    parameters: AgentDatabaseParameter[],
    protectedTables: string[],
  ): Effect.Effect<AgentDatabaseCheck<AgentDatabaseWriteResult>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<
      AgentDatabaseCheck<AgentDatabaseWriteResult>,
      AgentTablesError
    > {
      const result = yield* this.#send({ mode: "write", sql, parameters, protectedTables });
      if (!result.ok) return { ok: false, message: result.message };
      const { changes, lastInsertRowid } = result.value;
      return { ok: true, value: { changes, lastInsertRowid } };
    });
  }

  #drop(name: string): Effect.Effect<AgentDatabaseCheck<string>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<AgentDatabaseCheck<string>, AgentTablesError> {
      const result = yield* this.#send({ mode: "write", sql: `DROP TABLE "${quote(name)}"`, provision: true });
      if (!result.ok) return { ok: false, message: result.message };
      yield* this.#forgetRemovedTables();
      return { ok: true, value: name };
    });
  }

  #find(name: string): Effect.Effect<AgentDatabaseCheck<AgentTableSummary>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<
      AgentDatabaseCheck<AgentTableSummary>,
      AgentTablesError
    > {
      const wanted = name.trim().toLowerCase();
      const tables = yield* this.#listWithSchemaLockHeld();
      if (!tables.ok) return tables;
      const table = tables.value.find((entry) => entry.name.toLowerCase() === wanted);
      if (!table) return { ok: false, message: `There is no table called ${name}.` };
      return { ok: true, value: table };
    });
  }

  #prepare(sql: string, mode: "read" | "write"): Effect.Effect<AgentDatabaseCheck<string>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<AgentDatabaseCheck<string>, AgentTablesError> {
      const ready = yield* this.#ensure();
      if (!ready.ok) return ready;
      return checkAgentSql(sql, mode);
    });
  }

  #ensure(): Effect.Effect<AgentDatabaseCheck<true>, AgentTablesError> {
    return Effect.gen({ self: this }, function* () {
      this.#ready ??= yield* Effect.cached(
        this.#provision().pipe(
          Effect.tapError(() =>
            Effect.sync(() => {
              this.#ready = null;
            }),
          ),
        ),
      );
      return yield* this.#ready;
    });
  }

  #provision(): Effect.Effect<AgentDatabaseCheck<true>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<AgentDatabaseCheck<true>, AgentTablesError> {
      yield* tableIO(() => mkdir(this.#directory, { recursive: true, mode: 0o700 }));
      const created = yield* this.#send({
        mode: "write",
        provision: true,
        sql: `CREATE TABLE IF NOT EXISTS ${AGENT_DATABASE_METADATA_TABLE} (table_name TEXT PRIMARY KEY, owner_agent_id TEXT NOT NULL, created_at TEXT NOT NULL)`,
      });
      if (!created.ok) {
        this.#ready = null;
        return { ok: false, message: created.message };
      }
      yield* tableIO(() => chmod(this.#path, 0o600)).pipe(Effect.catch(() => Effect.void));
      return { ok: true, value: true };
    });
  }

  #forgetRemovedTables(): Effect.Effect<void, AgentTablesError> {
    return Effect.asVoid(
      this.#send({
        mode: "write",
        provision: true,
        sql: `DELETE FROM ${AGENT_DATABASE_METADATA_TABLE} WHERE table_name NOT IN (SELECT name FROM sqlite_master WHERE type = 'table')`,
      }),
    );
  }

  #claimNewTables(agentId: string, existing: string[]): Effect.Effect<void, AgentTablesError> {
    return Effect.asVoid(
      this.#send({
        mode: "write",
        provision: true,
        sql: `INSERT OR IGNORE INTO ${AGENT_DATABASE_METADATA_TABLE} (table_name, owner_agent_id, created_at) SELECT name, ?, ? FROM sqlite_master WHERE type = 'table' AND ${HIDDEN_TABLES} AND name NOT IN (SELECT value FROM json_each(?))`,
        parameters: [agentId, new Date().toISOString(), JSON.stringify(existing)],
      }),
    );
  }

  #catalogRows(sql: string, parameters: AgentDatabaseParameter[] = []) {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<
      AgentDatabaseCheck<AgentDatabaseValue[][]>,
      AgentTablesError
    > {
      const rows: AgentDatabaseValue[][] = [];
      for (;;) {
        const page = yield* this.#send({
          mode: "read",
          sql: `${sql} ORDER BY 1 LIMIT -1 OFFSET ?`,
          parameters: [...parameters, rows.length],
        });
        if (!page.ok) return page;
        rows.push(...page.value.rows);
        if (!page.value.truncated) return { ok: true, value: rows };
      }
    });
  }

  #tableNames(): Effect.Effect<AgentDatabaseCheck<string[]>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<AgentDatabaseCheck<string[]>, AgentTablesError> {
      const result = yield* this.#catalogRows(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND ${HIDDEN_TABLES}`,
      );
      if (!result.ok) return { ok: false, message: result.message };
      return { ok: true, value: result.value.map((row) => String(row[0])) };
    });
  }

  #owners(): Effect.Effect<AgentDatabaseCheck<Map<string, string>>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<
      AgentDatabaseCheck<Map<string, string>>,
      AgentTablesError
    > {
      const result = yield* this.#catalogRows(
        `SELECT table_name, owner_agent_id FROM ${AGENT_DATABASE_METADATA_TABLE}`,
      );
      if (!result.ok) return result;
      const owners = new Map<string, string>();
      for (const row of result.value) {
        if (typeof row[0] === "string" && typeof row[1] === "string" && row[1].length > 0) owners.set(row[0], row[1]);
      }
      return { ok: true, value: owners };
    });
  }

  #isProtectedFrom(agentId: string, ownerAgentId: string): boolean {
    return ownerAgentId !== agentId && this.#agentExists(ownerAgentId);
  }

  #tablesProtectedFrom(agentId: string): Effect.Effect<AgentDatabaseCheck<string[]>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<AgentDatabaseCheck<string[]>, AgentTablesError> {
      const owners = yield* this.#owners();
      if (!owners.ok) return owners;
      const tables = [...owners.value]
        .filter(([, owner]) => this.#isProtectedFrom(agentId, owner))
        .map(([table]) => table);
      return { ok: true, value: tables };
    });
  }

  #rowCounts(names: string[]): Effect.Effect<Map<string, number>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<Map<string, number>, AgentTablesError> {
      if (names.length === 0) return new Map();
      const sql = names
        .map((name) => `SELECT ? AS name, COUNT(*) AS row_count FROM "${quote(name)}"`)
        .join(" UNION ALL ");
      const result = yield* this.#catalogRows(sql, names);
      if (!result.ok) return new Map();
      const counts = new Map<string, number>();
      for (const row of result.value) {
        if (typeof row[0] === "string" && typeof row[1] === "number") counts.set(row[0], row[1]);
      }
      return counts;
    });
  }

  #send(request: {
    mode: "read" | "write";
    sql: string;
    parameters?: AgentDatabaseParameter[];
    protectedTables?: string[];
    provision?: boolean;
    limits?: AgentDatabaseLimits;
  }): Effect.Effect<AgentTableResult, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<AgentTableResult, AgentTablesError> {
      const statement: Omit<AgentDatabaseStatement, "id"> = {
        kind: "statement",
        databasePath: this.#path,
        mode: request.mode,
        provision: request.provision ?? false,
        protectedTables: request.protectedTables ?? [],
        sql: request.sql,
        parameters: request.parameters ?? [],
        limits: request.limits ?? AGENT_DATABASE_LIMITS,
      };
      let outcome = yield* this.#supervisor.send(statement);
      if (!outcome.ok && outcome.failure.kind === "missing" && !statement.provision) {
        yield* this.#supervisor.send({ kind: "close", databasePath: this.#path });
        this.#ready = null;
        const ready = yield* this.#ensure();
        if (!ready.ok) return ready;
        outcome = yield* this.#supervisor.send(statement);
      }
      if (outcome.ok) return { ok: true, value: outcome.result };
      const { kind, message } = outcome.failure;
      return { ok: false, message, overPageSize: kind === "size-limit" };
    });
  }
}

function matchingRows(
  input: ReadSharedTableInput,
  columns: readonly string[],
): { sql: string; parameters: AgentDatabaseParameter[] } {
  const conditions: string[] = [];
  const parameters: AgentDatabaseParameter[] = [];
  const contains = (value: string, text: string) => {
    const patterns = likePatterns(text);
    conditions.push(`(${patterns.map(() => `${value} LIKE ? ESCAPE '\\'`).join(" OR ")})`);
    parameters.push(...patterns);
  };
  if (input.search.trim() !== "" && columns.length > 0)
    contains(
      columns.map((column) => `IFNULL(CAST("${quote(column)}" AS TEXT), '')`).join(" || char(10) || "),
      input.search,
    );
  for (const filter of input.filters) {
    if (!columns.includes(filter.column)) continue;
    const column = `"${quote(filter.column)}"`;
    if (filter.text !== null && filter.text.trim() !== "") contains(`CAST(${column} AS TEXT)`, filter.text);
    if (filter.min === null && filter.max === null) continue;
    conditions.push(`typeof(${column}) IN ('integer', 'real')`);
    if (filter.min !== null) {
      conditions.push(`${column} >= ?`);
      parameters.push(filter.min);
    }
    if (filter.max !== null) {
      conditions.push(`${column} <= ?`);
      parameters.push(filter.max);
    }
  }
  const where = conditions.length > 0 ? ` WHERE ${conditions.join(" AND ")}` : "";
  return { sql: `FROM "${quote(input.name)}"${where}`, parameters };
}

function likePatterns(text: string): string[] {
  const wanted = text.trim();
  const lower = wanted.toLowerCase();
  const spellings = new Set([wanted, lower, wanted.toUpperCase(), lower.charAt(0).toUpperCase() + lower.slice(1)]);
  return [...spellings].map((spelling) => `%${spelling.replace(/[\\%_]/gu, "\\$&")}%`);
}

function readResult(result: AgentTableResult): Effect.Effect<AgentDatabaseRows, AgentTablesError> {
  return result.ok
    ? Effect.succeed(result.value)
    : Effect.fail(new AgentTablesError({ message: redactPostText(result.message) }));
}

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}

function shortText(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function textForUser(text: string, readChars: number): string {
  const redacted = redactPostText(text);
  if (text.length <= readChars) return redacted;
  return `${redacted.slice(0, Math.max(0, redacted.length - 1 - SECRET_MARGIN_CHARS))}…`;
}

function cellForUser(value: AgentDatabaseValue, readChars: number): SharedTableCell {
  if (value === null) return null;
  if (typeof value === "string") return shortText(textForUser(value, readChars), SHARED_TABLE_READ_LIMITS.cellText);
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  return { bytes: value.blobBytes };
}

function fitRow(cells: SharedTableCell[], maxBytes: number): SharedTableCell[] {
  let fitted = cells;
  let limit: number = SHARED_TABLE_READ_LIMITS.cellText;
  while (limit > 0 && jsonBytes(fitted) > maxBytes) {
    limit = Math.floor(limit / 2);
    fitted = cells.map((cell) => (typeof cell === "string" ? shortText(cell, limit) : cell));
  }
  return fitted;
}

function quote(name: string): string {
  return name.replaceAll('"', '""');
}

class AgentTablesError extends Schema.TaggedError<AgentTablesError>()("AgentTablesError", { message: Schema.String }) {}

function tableIO<A>(operation: () => Promise<A>): Effect.Effect<A, AgentTablesError> {
  return Effect.tryPromise({
    try: operation,
    catch: (error) => new AgentTablesError({ message: error instanceof Error ? error.message : String(error) }),
  });
}
