import { readdirSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Effect, Exit, Schema } from "effect";
import { pruneExpiredAuthData } from "../src/server/auth-data-retention";
import { tickD1Split } from "../src/server/d1-split-copy";
import { d1SplitBlockingRows } from "../src/server/d1-split-tables";
import { HOST_D1, HOST_D1_TABLES } from "../src/server/host-d1-tables";
import { sqliteD1 } from "./sqlite-d1";

const ROOT = resolve(import.meta.dirname, "../../..");
const MAIN_MIGRATIONS = join(ROOT, "apps", "auth-api", "migrations");
const HOST_MIGRATIONS = join(ROOT, "apps", "auth-api", "migrations-hosts");
const OUT = join(ROOT, ".openbot-build", "host-d1-fence");
const NOW = Date.UTC(2026, 11, 18, 12, 0, 0);
const DAY_MS = 24 * 60 * 60_000;

interface Check {
  name: string;
  passed: boolean;
  detail?: unknown;
}

const checks: Check[] = [];

function check(name: string, passed: boolean, detail?: unknown) {
  checks.push({ name, passed, ...(detail === undefined ? {} : { detail }) });
  console.log(`${passed ? "PASS" : "FAIL"} ${name}`);
  if (!passed && detail !== undefined) console.error(JSON.stringify(detail, null, 2));
}

function migratedDatabase(directory: string, foreignKeys: boolean): DatabaseSync {
  const database = new DatabaseSync(":memory:");
  database.exec(`PRAGMA foreign_keys = ${foreignKeys ? "ON" : "OFF"};`);
  for (const file of readdirSync(directory).sort()) {
    if (!file.endsWith(".sql")) continue;
    database.exec(readFileSync(join(directory, file), "utf8"));
  }
  return database;
}

const NameRows = Schema.Array(Schema.Struct({ name: Schema.String }));
const ReverseRows = Schema.Array(Schema.Struct({ table_name: Schema.String, row_key: Schema.String }));

function triggersOf(database: DatabaseSync): Set<string> {
  const rows = Schema.decodeUnknownSync(NameRows)(
    database.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all(),
  );
  return new Set(rows.map((row) => row.name));
}

function movedError(run: () => void): string | null {
  try {
    run();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

const ScalarValue = Schema.Union([Schema.String, Schema.Number, Schema.Null, Schema.Undefined]);
type ScalarValue = typeof ScalarValue.Type;

function scalar(database: DatabaseSync, sql: string): ScalarValue {
  const row = database.prepare(sql).get();
  return Schema.decodeUnknownSync(ScalarValue)(row && typeof row === "object" ? Object.values(row)[0] : undefined);
}

function seedBaseRows(main: DatabaseSync) {
  main
    .prepare(
      `INSERT INTO users(id, identity_key, email, name, created_at, updated_at) VALUES
        ('owner', 'email:owner@example.test', 'owner@example.test', 'Owner', ?, ?),
        ('member', 'email:member@example.test', 'member@example.test', 'Member', ?, ?)`,
    )
    .run(NOW - DAY_MS, NOW - DAY_MS, NOW - DAY_MS, NOW - DAY_MS);
  main
    .prepare(
      `INSERT INTO auth_sessions(id, user_id, token_hash, expires_at, created_at, last_used_at) VALUES
        ('sess-open', 'owner', 'hash-open', ?, ?, ?),
        ('sess-closed', 'owner', 'hash-closed', ?, ?, ?),
        ('sess-active', 'owner', 'hash-active', ?, ?, ?),
        ('sess-expired', 'owner', 'hash-expired', ?, ?, ?)`,
    )
    .run(
      NOW + DAY_MS,
      NOW - DAY_MS,
      NOW,
      NOW + DAY_MS,
      NOW - DAY_MS,
      NOW,
      NOW + DAY_MS,
      NOW - DAY_MS,
      NOW,
      NOW - 10_000,
      NOW - 2 * DAY_MS,
      NOW - DAY_MS,
    );
  main
    .prepare(
      `INSERT INTO remote_hosts(host_id, owner_user_id, name, device_public_key, machine_token_hash, auth_epoch, created_at, updated_at)
       VALUES ('host-1', 'owner', 'Initial Host', 'pub-1', 'mach-1', 1, ?, ?)`,
    )
    .run(NOW - DAY_MS, NOW - DAY_MS);
  main
    .prepare(
      `INSERT INTO remote_memberships(membership_id, host_id, user_id, role, status, created_at, updated_at)
       VALUES ('mem-1', 'host-1', 'owner', 'owner', 'active', ?, ?)`,
    )
    .run(NOW - DAY_MS, NOW - DAY_MS);
  main
    .prepare(
      `INSERT INTO remote_sessions(session_id, host_id, user_id, membership_id, started_at, expires_at, auth_session_hash) VALUES
        ('rs-open', 'host-1', 'owner', 'mem-1', ?, ?, 'hash-open'),
        ('rs-closed', 'host-1', 'owner', 'mem-1', ?, ?, 'hash-closed'),
        ('rs-expired', 'host-1', 'owner', 'mem-1', ?, ?, 'hash-expired')`,
    )
    .run(NOW - 1_000, NOW + DAY_MS, NOW - 1_000, NOW + DAY_MS, NOW - DAY_MS, NOW - 20 * 60_000);
  main
    .prepare(
      `INSERT INTO remote_sessions(session_id, host_id, user_id, membership_id, started_at, expires_at, auth_session_hash) VALUES
        ('rs-clash-del', 'host-1', 'owner', 'mem-1', ?, ?, 'hash-clash-del'),
        ('rs-clash-upd', 'host-1', 'owner', 'mem-1', ?, ?, 'hash-clash-upd')`,
    )
    .run(NOW - 1_000, NOW + DAY_MS, NOW - 1_000, NOW + DAY_MS);
  main
    .prepare(
      `INSERT INTO remote_invites(invite_id, host_id, token_hash, role, created_by_user_id, expires_at, created_at, max_uses, use_count)
       VALUES ('inv-expired', 'host-1', 'inv-hash-1', 'member', 'owner', ?, ?, 1, 0)`,
    )
    .run(NOW - 2 * DAY_MS, NOW - 3 * DAY_MS);
  main
    .prepare(
      `INSERT INTO mobile_connect_links(link_hash, host_id, user_id, desktop_session_id, host_fingerprint, created_at, revoked_at, use_count) VALUES
        ('link-live', 'host-1', 'owner', 'sess-closed', 'fp-1', ?, NULL, 0),
        ('link-revoked-only', 'host-1', 'owner', 'sess-active', 'fp-1', ?, ?, 0),
        ('link-expired', 'host-1', 'owner', 'sess-expired', 'fp-1', ?, ?, 0)`,
    )
    .run(NOW - DAY_MS, NOW - DAY_MS, NOW - 10_000, NOW - 2 * DAY_MS, NOW - 10_000);
  main
    .prepare(
      `INSERT INTO company_sign_in_connections(host_id, issuer, client_id, client_secret_ciphertext, enabled, updated_by_user_id, tested_at, created_at, updated_at)
       VALUES ('host-1', 'https://idp.test', 'cid', 'sec', 1, 'owner', ?, ?, ?)`,
    )
    .run(NOW - DAY_MS, NOW - DAY_MS, NOW - DAY_MS);
  main
    .prepare(
      `INSERT INTO company_sign_in_users(host_id, user_id, external_id, active, updated_at)
       VALUES ('host-1', 'owner', 'ext-1', 1, ?)`,
    )
    .run(NOW - DAY_MS);
  main
    .prepare(
      `INSERT INTO telegram_chat_routes(bot_id, chat_id, host_id, account_id, linked_at)
       VALUES ('bot-1', 'chat-1', 'host-1', 'owner', ?)`,
    )
    .run(NOW - DAY_MS);
  main
    .prepare(
      `INSERT INTO host_truth_sweep(slot, cursor, passes, updated_at)
       VALUES (1, 'c0', 0, ?)`,
    )
    .run(NOW - DAY_MS);
}

const main = migratedDatabase(MAIN_MIGRATIONS, true);
const host = migratedDatabase(HOST_MIGRATIONS, false);

const mainTriggers = triggersOf(main);
const hostTriggers = triggersOf(host);
const missingMainFences = HOST_D1_TABLES.flatMap((table) =>
  ["insert", "update", "delete"]
    .map((op) => `host_d1_${table.name}_fence_${op}`)
    .filter((name) => !mainTriggers.has(name)),
);
const missingHostTriggers = HOST_D1_TABLES.flatMap((table) =>
  ["fence_insert", "fence_update", "fence_delete", "changed_insert", "changed_update", "changed_delete"]
    .map((op) => `host_d1_${table.name}_${op}`)
    .filter((name) => !hostTriggers.has(name)),
);
const oldHostTriggers = [...hostTriggers].filter((name) => /_reverse_(insert|update|delete)$/.test(name));
check(
  "all 23 host tables have fence triggers on main and fence + reverse triggers on HOST_DB",
  missingMainFences.length === 0 && missingHostTriggers.length === 0 && oldHostTriggers.length === 0,
  { missingMainFences, missingHostTriggers, oldHostTriggers },
);

const IndexRows = Schema.Array(Schema.Struct({ name: Schema.String, partial: Schema.Number }));
const ColumnRows = Schema.Array(Schema.Struct({ name: Schema.String }));
const ForeignKeyRows = Schema.Array(Schema.Struct({ id: Schema.Number, table: Schema.String, from: Schema.String }));
const movedNames = new Set(HOST_D1_TABLES.filter((table) => !table.copyOnly).map((table) => table.name));
const squash = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();
const linkDrift = HOST_D1_TABLES.filter((table) => !table.copyOnly).flatMap((table) => {
  const indexes = Schema.decodeUnknownSync(IndexRows)(
    main
      .prepare("SELECT name, partial FROM pragma_index_list(?) WHERE \"unique\" = 1 AND origin <> 'pk'")
      .all(table.name),
  );
  const schemaUnique = indexes
    .map((index) => {
      const columns = Schema.decodeUnknownSync(ColumnRows)(
        main.prepare("SELECT name FROM pragma_index_info(?) ORDER BY seqno").all(index.name),
      ).map((column) => column.name);
      const sql = squash(String(scalar(main, `SELECT sql FROM sqlite_master WHERE name = '${index.name}'`) ?? ""));
      const where = index.partial ? sql.slice(sql.lastIndexOf(" where ") + 7) : "";
      return `${columns.join(",")}|${where}`;
    })
    .filter((item) => item.split("|")[0] !== table.key.join(","))
    .sort();
  const specUnique = (table.unique ?? [])
    .map((unique) => `${unique.columns.join(",")}|${squash(unique.where ?? "")}`)
    .sort();
  const foreignKeys = Schema.decodeUnknownSync(ForeignKeyRows)(
    main.prepare('SELECT id, "table", "from" FROM pragma_foreign_key_list(?) ORDER BY id, seq').all(table.name),
  ).filter((row) => movedNames.has(row.table));
  const grouped = new Map<number, { table: string; columns: string[] }>();
  for (const row of foreignKeys) {
    const group = grouped.get(row.id) ?? { table: row.table, columns: [] };
    group.columns.push(row.from);
    grouped.set(row.id, group);
  }
  const schemaParents = [...grouped.values()].map((parent) => `${parent.table}(${parent.columns.join(",")})`).sort();
  const specParents = (table.parents ?? []).map((parent) => `${parent.table}(${parent.columns.join(",")})`).sort();
  return JSON.stringify(schemaUnique) === JSON.stringify(specUnique) &&
    JSON.stringify(schemaParents) === JSON.stringify(specParents)
    ? []
    : [{ table: table.name, schemaUnique, specUnique, schemaParents, specParents }];
});
check("HOST_D1_TABLES unique indexes and split parents match the main schema", linkDrift.length === 0, linkDrift);

const blockingPlans = HOST_D1_TABLES.flatMap((table) =>
  (table.unique ?? []).map((unique) => {
    const plan = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ detail: Schema.String })))(
      main.prepare(`EXPLAIN QUERY PLAN ${d1SplitBlockingRows(table, unique)}`).all("[]"),
    ).map((row) => row.detail);
    return { table: table.name, unique: unique.columns.join(","), plan };
  }),
);
const unindexedPlans = blockingPlans.filter(
  (item) => !item.plan.some((detail) => detail.startsWith(`SEARCH ${item.table} USING`) && detail.includes("INDEX")),
);
check(
  "copy-back unique lookups on main search by index instead of scanning",
  blockingPlans.length > 0 && unindexedPlans.length === 0,
  unindexedPlans,
);

seedBaseRows(main);
main.prepare("UPDATE auth_sessions SET revoked_at = ? WHERE id = 'sess-open'").run(NOW);
check(
  "open mode: auth_session_revokes_remote_sessions ends rs-open and emits a remote_auth_events row",
  scalar(main, "SELECT ended_at FROM remote_sessions WHERE session_id = 'rs-open'") === NOW &&
    Number(scalar(main, "SELECT COUNT(*) FROM remote_auth_events")) === 1,
  {
    endedAt: scalar(main, "SELECT ended_at FROM remote_sessions WHERE session_id = 'rs-open'"),
    events: scalar(main, "SELECT COUNT(*) FROM remote_auth_events"),
  },
);

const mainD1 = sqliteD1(main);
const hostD1 = sqliteD1(host);
let time = NOW + 1_000;
let settled = false;
for (let step = 0; step < 30; step += 1) {
  const result = await Effect.runPromise(
    tickD1Split(HOST_D1, { main: mainD1, split: hostD1, mode: "shadow", backfillRows: 100 }, time),
  );
  time += 1_000;
  if (result && !result.busy && result.drained === 0 && result.backfilled === 0) {
    settled = true;
    break;
  }
}
check("shadow mode: backfill and drain settle on HOST_DB", settled, {
  hostCount: scalar(host, "SELECT COUNT(*) FROM remote_hosts"),
  sessionCount: scalar(host, "SELECT COUNT(*) FROM remote_sessions"),
});

main.prepare("UPDATE host_d1_capture SET closed = 1 WHERE id = 1").run();
const interrupted = await Effect.runPromiseExit(
  tickD1Split(HOST_D1, { main: mainD1, split: hostD1, mode: "write", backfillRows: 100 }, time),
);
time += 1_000;
const interruptedState = host.prepare("SELECT truth, closed, hold FROM host_d1_state WHERE id = 1").get();
check(
  "interrupted cutover: a write-mode run that finds main fenced while truth is main re-opens main and holds the switch",
  Exit.isFailure(interrupted) &&
    scalar(main, "SELECT closed FROM host_d1_capture WHERE id = 1") === 0 &&
    scalar(host, "SELECT truth FROM host_d1_state WHERE id = 1") === "main" &&
    scalar(host, "SELECT hold FROM host_d1_state WHERE id = 1") === "cutover:interrupted",
  {
    failed: Exit.isFailure(interrupted),
    mainClosed: scalar(main, "SELECT closed FROM host_d1_capture WHERE id = 1"),
    hostState: interruptedState,
  },
);
host.prepare("UPDATE host_d1_state SET hold = NULL WHERE id = 1").run();

const cutover = await Effect.runPromise(
  tickD1Split(HOST_D1, { main: mainD1, split: hostD1, mode: "write", backfillRows: 100 }, time),
);
time += 1_000;
check(
  "write mode: tickD1Split closes main fence, verifies aggregates, and flips truth to host with reverse=1",
  cutover?.step === "cutover" &&
    cutover.truth === "split" &&
    scalar(main, "SELECT closed FROM host_d1_capture WHERE id = 1") === 1 &&
    scalar(host, "SELECT truth FROM host_d1_state WHERE id = 1") === "host" &&
    scalar(host, "SELECT reverse FROM host_d1_state WHERE id = 1") === 1,
  {
    cutover,
    mainClosed: scalar(main, "SELECT closed FROM host_d1_capture WHERE id = 1"),
    hostState: host.prepare("SELECT truth, closed, reverse, hold FROM host_d1_state WHERE id = 1").get(),
  },
);

const fencedErrors = {
  hostUpdate: movedError(() => main.prepare("UPDATE remote_hosts SET name = 'Blocked' WHERE host_id = 'host-1'").run()),
  hostInsert: movedError(() =>
    main
      .prepare("INSERT INTO hosting_webhook_deliveries(delivery_id, received_at) VALUES ('del-blocked', ?)")
      .run(time),
  ),
  sessionDelete: movedError(() => main.prepare("DELETE FROM remote_sessions WHERE session_id = 'rs-closed'").run()),
  linkDirectDelete: movedError(() =>
    main.prepare("DELETE FROM mobile_connect_links WHERE link_hash = 'link-live'").run(),
  ),
};
check(
  "main fence: direct writes and direct mobile_connect_links deletes abort with host_d1_moved",
  Object.values(fencedErrors).every((message) => message?.includes("host_d1_moved")),
  fencedErrors,
);

const eventsBeforeClosedLogout = Number(scalar(main, "SELECT COUNT(*) FROM remote_auth_events"));
const closedLogoutError = movedError(() =>
  main.prepare("UPDATE auth_sessions SET revoked_at = ? WHERE id = 'sess-closed'").run(time),
);
check(
  "main fence: revoking an auth_sessions row succeeds without hitting remote_sessions fence or adding duplicate main events",
  closedLogoutError === null &&
    scalar(main, "SELECT ended_at FROM remote_sessions WHERE session_id = 'rs-closed'") === null &&
    Number(scalar(main, "SELECT COUNT(*) FROM remote_auth_events")) === eventsBeforeClosedLogout,
  {
    closedLogoutError,
    rsClosedEndedAt: scalar(main, "SELECT ended_at FROM remote_sessions WHERE session_id = 'rs-closed'"),
    eventsBefore: eventsBeforeClosedLogout,
    eventsAfter: Number(scalar(main, "SELECT COUNT(*) FROM remote_auth_events")),
  },
);

main.prepare("UPDATE host_d1_capture SET enabled = 1 WHERE id = 1").run();
const cutoverCascadeError = movedError(() => main.prepare("DELETE FROM auth_sessions WHERE id = 'sess-expired'").run());
main.prepare("UPDATE host_d1_capture SET enabled = 0 WHERE id = 1").run();
check(
  "cutover window: auth_sessions delete cascading to mobile_connect_links aborts with host_d1_moved while enabled=1",
  Boolean(cutoverCascadeError?.includes("host_d1_moved")) &&
    Number(scalar(main, "SELECT COUNT(*) FROM auth_sessions WHERE id = 'sess-expired'")) === 1 &&
    Number(scalar(main, "SELECT COUNT(*) FROM mobile_connect_links WHERE link_hash = 'link-expired'")) === 1,
  {
    cutoverCascadeError,
    mainExpiredSession: scalar(main, "SELECT COUNT(*) FROM auth_sessions WHERE id = 'sess-expired'"),
    mainExpiredLink: scalar(main, "SELECT COUNT(*) FROM mobile_connect_links WHERE link_hash = 'link-expired'"),
  },
);

host.prepare("UPDATE host_d1_state SET closed = 1 WHERE id = 1").run();
const fencedRetentionExit = await Effect.runPromiseExit(pruneExpiredAuthData(mainD1, time, null, mainD1, hostD1));
host.prepare("UPDATE host_d1_state SET closed = 0 WHERE id = 1").run();
check(
  "retention order: when HOST_DB is fenced, pruneExpiredAuthData fails before deleting auth_sessions on main",
  Exit.isFailure(fencedRetentionExit) &&
    Number(scalar(main, "SELECT COUNT(*) FROM auth_sessions WHERE id = 'sess-expired'")) === 1 &&
    Number(scalar(main, "SELECT COUNT(*) FROM mobile_connect_links WHERE link_hash = 'link-expired'")) === 1 &&
    Number(scalar(host, "SELECT COUNT(*) FROM mobile_connect_links WHERE link_hash = 'link-expired'")) === 1,
  {
    failed: Exit.isFailure(fencedRetentionExit),
    mainExpiredSession: scalar(main, "SELECT COUNT(*) FROM auth_sessions WHERE id = 'sess-expired'"),
    mainExpiredLink: scalar(main, "SELECT COUNT(*) FROM mobile_connect_links WHERE link_hash = 'link-expired'"),
    hostExpiredLink: scalar(host, "SELECT COUNT(*) FROM mobile_connect_links WHERE link_hash = 'link-expired'"),
  },
);

const prunedSessionUsers: string[] = [];
const retentionResult = await Effect.runPromise(
  pruneExpiredAuthData(
    mainD1,
    time,
    (userIds) => Effect.sync(() => prunedSessionUsers.push(...userIds)),
    mainD1,
    hostD1,
  ),
);
check(
  "main fence: pruneExpiredAuthData succeeds with main fenced, cascades old main mobile_connect_links on auth_sessions delete, and prunes host tables on HOST_DB",
  retentionResult.sessions === 3 &&
    retentionResult.remoteSessions === 1 &&
    retentionResult.remoteInvites === 1 &&
    retentionResult.mobileConnectLinks === 1 &&
    prunedSessionUsers.includes("owner") &&
    Number(
      scalar(main, "SELECT COUNT(*) FROM mobile_connect_links WHERE link_hash IN ('link-live', 'link-expired')"),
    ) === 0 &&
    Number(scalar(host, "SELECT COUNT(*) FROM remote_sessions WHERE session_id = 'rs-expired'")) === 0 &&
    Number(scalar(host, "SELECT COUNT(*) FROM remote_invites WHERE invite_id = 'inv-expired'")) === 0 &&
    Number(scalar(host, "SELECT COUNT(*) FROM mobile_connect_links")) === 0,
  {
    retentionResult,
    prunedSessionUsers,
    mainRemainingLinks: scalar(main, "SELECT COUNT(*) FROM mobile_connect_links"),
    hostRemainingLinks: scalar(host, "SELECT COUNT(*) FROM mobile_connect_links"),
    hostExpiredSessions: scalar(host, "SELECT COUNT(*) FROM remote_sessions WHERE session_id = 'rs-expired'"),
  },
);

host.prepare("UPDATE remote_hosts SET name = 'After Cutover', updated_at = ? WHERE host_id = 'host-1'").run(time);
host.prepare("UPDATE remote_hosts SET name = 'After Cutover 2', updated_at = ? WHERE host_id = 'host-1'").run(time + 1);
host
  .prepare(
    "UPDATE company_sign_in_users SET user_id = 'member', updated_at = ? WHERE host_id = 'host-1' AND user_id = 'owner'",
  )
  .run(time);
host.prepare("UPDATE telegram_chat_routes SET chat_id = 'chat-2' WHERE bot_id = 'bot-1' AND chat_id = 'chat-1'").run();
host.prepare("INSERT INTO hosting_webhook_deliveries(delivery_id, received_at) VALUES ('del-after', ?)").run(time);
host.prepare("UPDATE host_truth_sweep SET cursor = 'after', passes = 3, updated_at = ? WHERE slot = 1").run(time);
host.prepare("DELETE FROM remote_sessions WHERE session_id = 'rs-closed'").run();

const reverseRows = Schema.decodeUnknownSync(ReverseRows)(
  host.prepare("SELECT table_name, row_key FROM host_d1_reverse_changes ORDER BY table_name, row_key").all(),
);
const reverseSet = new Set(reverseRows.map((row) => `${row.table_name}:${row.row_key}`));
check(
  "HOST_DB reverse triggers record deduplicated inserts, updates, composite-PK key changes, and deletes",
  reverseSet.has('remote_hosts:["host-1"]') &&
    reverseRows.filter((row) => row.table_name === "remote_hosts").length === 1 &&
    reverseSet.has('company_sign_in_users:["host-1","owner"]') &&
    reverseSet.has('company_sign_in_users:["host-1","member"]') &&
    reverseSet.has('telegram_chat_routes:["bot-1","chat-1"]') &&
    reverseSet.has('telegram_chat_routes:["bot-1","chat-2"]') &&
    reverseSet.has('hosting_webhook_deliveries:["del-after"]') &&
    reverseSet.has("host_truth_sweep:[1]") &&
    reverseSet.has('remote_sessions:["rs-closed"]'),
  reverseRows,
);

host.prepare("UPDATE host_d1_state SET closed = 1 WHERE id = 1").run();
const hostFencedError = movedError(() =>
  host.prepare("UPDATE remote_hosts SET name = 'Blocked on host' WHERE host_id = 'host-1'").run(),
);
host.prepare("UPDATE host_d1_state SET bypass = 1 WHERE id = 1").run();
const hostBypassError = movedError(() =>
  host.prepare("UPDATE remote_hosts SET name = 'Bypass ok' WHERE host_id = 'host-1'").run(),
);
host.prepare("UPDATE host_d1_state SET bypass = 0, closed = 0 WHERE id = 1").run();
host.prepare("UPDATE remote_hosts SET name = 'After Cutover 2' WHERE host_id = 'host-1'").run();
check(
  "HOST_DB fence blocks writes when closed=1, bypass=0 and allows bypass=1",
  Boolean(hostFencedError?.includes("host_d1_moved")) && hostBypassError === null,
  { hostFencedError, hostBypassError },
);

const hostOneChange = () =>
  Number(
    scalar(
      host,
      `SELECT change_id FROM host_d1_reverse_changes WHERE table_name = 'remote_hosts' AND row_key = '["host-1"]'`,
    ),
  );
const renameHostOne = () => {
  const before = Number(scalar(host, "SELECT total_changes()"));
  host.prepare("UPDATE remote_hosts SET name = 'After Cutover 2' WHERE host_id = 'host-1'").run();
  return Number(scalar(host, "SELECT total_changes()")) - before;
};
const listedChange = hostOneChange();
const freeWrites = renameHostOne();
const freeChange = hostOneChange();
host.prepare("UPDATE host_d1_state SET lease_owner = 'copy-back', lease_until = 0 WHERE id = 1").run();
const leaseWrites = renameHostOne();
const leaseChange = hostOneChange();
host.prepare("UPDATE host_d1_state SET lease_owner = NULL WHERE id = 1").run();
check(
  "reverse log: a listed row adds no write without a copy lease, and gets a new change id under a copy lease",
  freeWrites === 1 && freeChange === listedChange && leaseWrites === 3 && leaseChange > listedChange,
  { listedChange, freeWrites, freeChange, leaseWrites, leaseChange },
);

host.prepare("UPDATE remote_sessions SET ended_at = ? WHERE session_id IN ('rs-clash-del', 'rs-clash-upd')").run(time);
host
  .prepare(
    `INSERT INTO remote_sessions(session_id, host_id, user_id, membership_id, started_at, expires_at, auth_session_hash) VALUES
      ('rs-clash-del-2', 'host-1', 'owner', 'mem-1', ?, ?, 'hash-clash-del'),
      ('rs-clash-upd-2', 'host-1', 'owner', 'mem-1', ?, ?, 'hash-clash-upd')`,
  )
  .run(time, time + DAY_MS, time, time + DAY_MS);
host
  .prepare(
    `INSERT INTO remote_hosts(host_id, owner_user_id, name, device_public_key, machine_token_hash, auth_epoch, created_at, updated_at)
     VALUES ('host-2', 'owner', 'Second Host', 'pub-2', 'mach-2', 1, ?, ?)`,
  )
  .run(time, time);
host
  .prepare(
    `INSERT INTO remote_memberships(membership_id, host_id, user_id, role, status, created_at, updated_at)
     VALUES ('mem-2', 'host-2', 'owner', 'owner', 'active', ?, ?)`,
  )
  .run(time, time);
const filler = host.prepare("INSERT INTO hosting_webhook_deliveries(delivery_id, received_at) VALUES (?, ?)");
for (let index = 0; index < 250; index += 1) filler.run(`del-filler-${index}`, time);
host.prepare("UPDATE host_d1_state SET lease_owner = 'copy-back', lease_until = 0 WHERE id = 1").run();
host.prepare("DELETE FROM remote_sessions WHERE session_id = 'rs-clash-del'").run();
host.prepare("UPDATE remote_sessions SET expires_at = ? WHERE session_id = 'rs-clash-upd'").run(time + 1);
host.prepare("UPDATE remote_hosts SET name = 'Second Host 2' WHERE host_id = 'host-2'").run();
const lateKeys = Schema.decodeUnknownSync(ReverseRows)(
  host
    .prepare(
      `SELECT table_name, row_key FROM host_d1_reverse_changes
        WHERE change_id > (SELECT change_id FROM host_d1_reverse_changes ORDER BY change_id LIMIT 1 OFFSET 199)`,
    )
    .all(),
).map((row) => `${row.table_name}:${row.row_key}`);
check(
  "reverse log: re-changed parents and clashing sessions land after the first 200-row drain round",
  lateKeys.includes('remote_sessions:["rs-clash-del"]') &&
    lateKeys.includes('remote_sessions:["rs-clash-upd"]') &&
    lateKeys.includes('remote_hosts:["host-2"]') &&
    !lateKeys.includes('remote_sessions:["rs-clash-del-2"]') &&
    !lateKeys.includes('remote_memberships:["mem-2"]'),
  lateKeys.filter((key) => !key.startsWith("hosting_webhook_deliveries:")),
);

const rollback = await Effect.runPromise(
  tickD1Split(HOST_D1, { main: mainD1, split: hostD1, mode: "read", backfillRows: 100 }, time + 65_000),
);
check(
  "rollback: tickD1Split drains reverse changes back to main, flips truth to main, and re-opens main fence",
  rollback?.step === "rollback" &&
    rollback.truth === "main" &&
    scalar(main, "SELECT closed FROM host_d1_capture WHERE id = 1") === 0 &&
    scalar(host, "SELECT truth FROM host_d1_state WHERE id = 1") === "main" &&
    scalar(host, "SELECT reverse FROM host_d1_state WHERE id = 1") === 0 &&
    scalar(main, "SELECT name FROM remote_hosts WHERE host_id = 'host-1'") === "After Cutover 2" &&
    scalar(main, "SELECT user_id FROM company_sign_in_users WHERE host_id = 'host-1'") === "member" &&
    scalar(main, "SELECT chat_id FROM telegram_chat_routes WHERE bot_id = 'bot-1'") === "chat-2" &&
    scalar(main, "SELECT cursor FROM host_truth_sweep WHERE slot = 1") === "after" &&
    Number(scalar(main, "SELECT COUNT(*) FROM hosting_webhook_deliveries WHERE delivery_id = 'del-after'")) === 1 &&
    Number(scalar(main, "SELECT COUNT(*) FROM remote_sessions WHERE session_id = 'rs-closed'")) === 0,
  {
    rollback,
    hostName: scalar(main, "SELECT name FROM remote_hosts WHERE host_id = 'host-1'"),
    companyUser: scalar(main, "SELECT user_id FROM company_sign_in_users WHERE host_id = 'host-1'"),
    telegramChat: scalar(main, "SELECT chat_id FROM telegram_chat_routes WHERE bot_id = 'bot-1'"),
    sweepCursor: scalar(main, "SELECT cursor FROM host_truth_sweep WHERE slot = 1"),
    deliveryCount: scalar(main, "SELECT COUNT(*) FROM hosting_webhook_deliveries WHERE delivery_id = 'del-after'"),
    closedSessionLeft: scalar(main, "SELECT COUNT(*) FROM remote_sessions WHERE session_id = 'rs-closed'"),
  },
);

const sessionsOnMain = main
  .prepare(
    "SELECT session_id, ended_at, expires_at FROM remote_sessions WHERE session_id LIKE 'rs-clash-%' ORDER BY session_id",
  )
  .all();
check(
  "rollback copy-back: unique clashes and missing parents across drain rounds are written in order",
  JSON.stringify(sessionsOnMain) ===
    JSON.stringify([
      { session_id: "rs-clash-del-2", ended_at: null, expires_at: time + DAY_MS },
      { session_id: "rs-clash-upd", ended_at: time, expires_at: time + 1 },
      { session_id: "rs-clash-upd-2", ended_at: null, expires_at: time + DAY_MS },
    ]) &&
    scalar(main, "SELECT name FROM remote_hosts WHERE host_id = 'host-2'") === "Second Host 2" &&
    scalar(main, "SELECT host_id FROM remote_memberships WHERE membership_id = 'mem-2'") === "host-2" &&
    Number(scalar(main, "SELECT COUNT(*) FROM hosting_webhook_deliveries WHERE delivery_id LIKE 'del-filler-%'")) ===
      250 &&
    scalar(host, "SELECT hold FROM host_d1_state WHERE id = 1") === null,
  {
    sessionsOnMain,
    host2: scalar(main, "SELECT name FROM remote_hosts WHERE host_id = 'host-2'"),
    mem2: scalar(main, "SELECT host_id FROM remote_memberships WHERE membership_id = 'mem-2'"),
    fillers: scalar(main, "SELECT COUNT(*) FROM hosting_webhook_deliveries WHERE delivery_id LIKE 'del-filler-%'"),
    hold: scalar(host, "SELECT hold FROM host_d1_state WHERE id = 1"),
  },
);

await mkdir(OUT, { recursive: true });
await writeFile(join(OUT, "report.json"), `${JSON.stringify({ checks }, null, 2)}\n`);
console.log(`Report: ${join(OUT, "report.json")}`);

const failed = checks.filter((item) => !item.passed);
if (failed.length > 0) {
  console.error(`${failed.length} check(s) failed.`);
  process.exit(1);
}
