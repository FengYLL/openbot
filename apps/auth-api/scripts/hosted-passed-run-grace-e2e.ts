import { readdirSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Effect } from "effect";
import { createAccountAnalytics } from "../src/server/account-analytics";
import { sha256 } from "../src/server/crypto";
import { HostedServerService } from "../src/server/hosted-server-service";
import { sqliteD1 } from "./sqlite-d1";

const ROOT = resolve(import.meta.dirname, "../../..");
const OUT = join(ROOT, ".openbot-build", "hosted-passed-run-grace-e2e");
const MIGRATIONS = join(ROOT, "apps", "auth-api", "migrations");
const OWNER = { id: "owner", email: "owner@example.test" };
const SECOND = 1_000;
const MINUTE = 60 * SECOND;

const REPORT_PATHS = ["read then write", "one statement", "host database"] as const;
type ReportPath = (typeof REPORT_PATHS)[number];

const checks: { name: string; passed: boolean; detail?: unknown }[] = [];

async function run(reportPath: ReportPath) {
  const check = (name: string, passed: boolean, detail?: unknown) => {
    checks.push({ name: `[${reportPath}] ${name}`, passed, ...(detail === undefined ? {} : { detail }) });
  };
  const database = new DatabaseSync(":memory:");
  database.exec("PRAGMA foreign_keys = ON");
  for (const name of readdirSync(MIGRATIONS).sort()) database.exec(readFileSync(join(MIGRATIONS, name), "utf8"));
  const t0 = Date.UTC(2026, 10, 30, 8, 15);
  const clock = { now: t0 };
  database
    .prepare("INSERT INTO users(id, identity_key, email, created_at, updated_at) VALUES (?, ?, ?, 1, 1)")
    .run(OWNER.id, `email:${OWNER.email}`, OWNER.email);
  const insert = database.prepare(
    `INSERT INTO hosted_servers(
       server_id, owner_user_id, name, provider_sandbox_id, size, plan, billing_interval, currency,
       desired_state, observed_state, idempotency_key, auth_session_id, last_active_at, next_run_at,
       created_at, updated_at
     ) VALUES (?, ?, 'Cloud server', ?, 'small', 'starter', 'month', 'eur', 'running', 'running', ?, ?, ?, ?, 1, ?)`,
  );
  const lastUse = t0 - 20 * MINUTE;
  const server = async (id: string, nextRunAt: number | null) => {
    database
      .prepare(
        "INSERT INTO auth_sessions(id, user_id, token_hash, expires_at, created_at, last_used_at) VALUES (?, ?, ?, ?, 1, 1)",
      )
      .run(`session-${id}`, OWNER.id, await Effect.runPromise(sha256(`token-${id}`)), t0 + 24 * 60 * MINUTE);
    insert.run(id, OWNER.id, `bx_${id}`, `key-${id}`, `session-${id}`, lastUse, nextRunAt, lastUse);
  };
  await server("passed", t0);
  await server("soon", t0 + 55 * SECOND);
  await server("unknown", null);
  await server("stale", t0 - 4 * MINUTE);
  await server("raced", t0 - 4 * MINUTE);
  await server("reported", t0 + 5 * MINUTE);
  await server("old-report", t0 + 5 * MINUTE);

  const calls: string[] = [];
  const startedAgain = new Set<string>();
  const boatFetch = async (input: string, init: RequestInit) => {
    const path = new URL(input).pathname.replace("/api/v1", "");
    const method = init.method ?? "GET";
    calls.push(`${method} ${path}`);
    const sandboxId = decodeURIComponent(path.split("/")[2] ?? "");
    if (path.endsWith("/resume")) startedAgain.add(sandboxId);
    if (method === "GET") {
      const state = startedAgain.has(sandboxId) ? "running" : "archived";
      return Response.json({ ok: true, sandbox: { id: sandboxId, state } });
    }
    return Response.json({ ok: true });
  };
  const work: Promise<void>[] = [];
  const analytics = createAccountAnalytics({
    clientId: "client",
    clientSecret: "secret",
    fetch: async () => new Response(null, { status: 200 }),
    schedule: (send) => work.push(Effect.runPromise(send)),
    database: sqliteD1(database),
  });
  const base = sqliteD1(database);
  let reportBeforeIdleUpdate: (() => void) | null = null;
  const prepare = (query: string) => {
    if (query.includes("SET desired_state = 'idle', updated_at = ?") && reportBeforeIdleUpdate) {
      const report = reportBeforeIdleUpdate;
      reportBeforeIdleUpdate = null;
      report();
    }
    return base.prepare(query);
  };
  const hosts = { prepare, batch: base.batch, exec: base.exec, withSession: base.withSession, dump: base.dump };
  const service = new HostedServerService(
    {
      DB: hosts,
      TRUTH_ADD_BACK_CUTS: reportPath === "read then write" ? "" : "hosted-lifecycle",
      HOSTED_SERVERS_ENABLED: "true",
      BOAT_API_KEY: "boat-key",
    },
    {
      fetch: boatFetch,
      hostTruth: reportPath === "host database" ? hosts : null,
      now: () => clock.now,
      analytics,
      schedule: (effect) => work.push(Effect.runPromise(effect)),
    },
  );
  const tick = async (at: number) => {
    clock.now = at;
    const result = await Effect.runPromise(service.tick(at));
    await Promise.all(work.splice(0));
    return result;
  };
  const row = (serverId: string) =>
    database.prepare("SELECT desired_state, next_run_at FROM hosted_servers WHERE server_id = ?").get(serverId);
  const stops = (id: string) => calls.filter((call) => call === `POST /sandboxes/bx_${id}/stop`).length;

  reportBeforeIdleUpdate = () =>
    database.prepare("UPDATE hosted_servers SET next_run_at = ? WHERE server_id = 'raced'").run(t0 + 50 * SECOND);
  await tick(t0 + 5 * SECOND);
  check(
    "a routine time that passed 5 s ago keeps the server on while the host has not sent the next one",
    stops("passed") === 0 && row("passed")?.desired_state === "running",
    { calls, row: row("passed") },
  );
  check("a routine due in 55 s keeps the server on", stops("soon") === 0 && row("soon")?.desired_state === "running", {
    calls,
    row: row("soon"),
  });
  check(
    "a server with no routine time stops after 15 minutes with no use",
    stops("unknown") === 1 && row("unknown")?.desired_state === "idle",
    { calls, row: row("unknown") },
  );
  check(
    "a routine time that passed 4 minutes ago does not keep the server on",
    stops("stale") === 1 && row("stale")?.desired_state === "idle",
    { calls, row: row("stale") },
  );
  check(
    "a report of a routine due soon that lands after the idle check keeps the server on",
    stops("raced") === 0 && row("raced")?.desired_state === "running" && row("raced")?.next_run_at === t0 + 50 * SECOND,
    { calls, row: row("raced") },
  );

  await Effect.runPromise(service.reportActivity("token-reported", "reported", { inUse: false, nextRunAt: t0 }));
  check(
    "a reported routine time that passed seconds ago is kept, not cleared",
    row("reported")?.next_run_at === t0,
    row("reported"),
  );
  await Effect.runPromise(
    service.reportActivity("token-old-report", "old-report", { inUse: false, nextRunAt: t0 - 10 * MINUTE }),
  );
  check(
    "a reported routine time that passed 10 minutes ago is cleared",
    row("old-report")?.next_run_at === null,
    row("old-report"),
  );

  await tick(t0 + 2 * MINUTE);
  check(
    "the server stays on through the grace time after a routine time",
    stops("passed") === 0 && stops("reported") === 0,
    calls,
  );

  await tick(t0 + 3 * MINUTE + 5 * SECOND);
  check(
    "after the grace time a server with no new routine time stops as before",
    stops("passed") === 1 && row("passed")?.desired_state === "idle" && stops("reported") === 1,
    { calls, passed: row("passed"), reported: row("reported") },
  );
  await Effect.runPromise(
    service.reportActivity("token-unknown", "unknown", { inUse: false, nextRunAt: t0 + 3 * MINUTE }),
  );
  check(
    "a report of a routine time that just passed is kept while the server stops",
    row("unknown")?.next_run_at === t0 + 3 * MINUTE,
    row("unknown"),
  );

  for (const at of [5, 8, 11, 14]) await tick(t0 + at * MINUTE);
  const starts = (id: string) => calls.filter((call) => call === `POST /sandboxes/bx_${id}/resume`).length;
  const silent = ["passed", "reported", "stale", "unknown"];
  check(
    "a server that stopped with a passed routine time starts one time, to report its next routine",
    silent.every((id) => starts(id) === 1 && row(id)?.next_run_at === null),
    { calls, rows: silent.map(row) },
  );
  database.close();
}

async function runHourlyRoutine(reportPath: ReportPath, outageMinutes: number) {
  const database = new DatabaseSync(":memory:");
  database.exec("PRAGMA foreign_keys = ON");
  for (const name of readdirSync(MIGRATIONS).sort()) database.exec(readFileSync(join(MIGRATIONS, name), "utf8"));
  const firstRun = Date.UTC(2026, 10, 30, 8, 17);
  const hour = 60 * MINUTE;
  let now = firstRun - MINUTE;
  database
    .prepare("INSERT INTO users(id, identity_key, email, created_at, updated_at) VALUES (?, ?, ?, 1, 1)")
    .run(OWNER.id, `email:${OWNER.email}`, OWNER.email);
  database
    .prepare(
      "INSERT INTO auth_sessions(id, user_id, token_hash, expires_at, created_at, last_used_at) VALUES ('session', ?, ?, ?, 1, 1)",
    )
    .run(OWNER.id, await Effect.runPromise(sha256("token")), firstRun + 24 * hour);
  database
    .prepare(
      `INSERT INTO hosted_servers(
         server_id, owner_user_id, name, provider_sandbox_id, size, plan, billing_interval, currency,
         desired_state, observed_state, idempotency_key, auth_session_id, last_active_at, next_run_at,
         created_at, updated_at
       ) VALUES ('hourly', ?, 'Cloud server', 'bx_hourly', 'small', 'starter', 'month', 'eur', 'running', 'running',
         'key', 'session', ?, ?, 1, ?)`,
    )
    .run(OWNER.id, firstRun - 10 * MINUTE, firstRun, firstRun - 10 * MINUTE);

  let machineOn = true;
  let hostReadyAt = 0;
  let reportedNextRunAt: number | null = null;
  const work: Promise<void>[] = [];
  const base = sqliteD1(database);
  const service = new HostedServerService(
    {
      DB: base,
      TRUTH_ADD_BACK_CUTS: reportPath === "read then write" ? "" : "hosted-lifecycle",
      HOSTED_SERVERS_ENABLED: "true",
      BOAT_API_KEY: "boat-key",
    },
    {
      hostTruth: reportPath === "host database" ? base : null,
      now: () => now,
      schedule: (effect) => work.push(Effect.runPromise(effect)),
      fetch: async (input, init) => {
        const path = new URL(input).pathname;
        if (path.endsWith("/resume") && !machineOn) {
          machineOn = true;
          hostReadyAt = now + 30 * SECOND;
          reportedNextRunAt = null;
        }
        if (path.endsWith("/stop")) machineOn = false;
        return (init.method ?? "GET") === "GET"
          ? Response.json({ ok: true, sandbox: { id: "bx_hourly", state: machineOn ? "running" : "archived" } })
          : Response.json({ ok: true, status: "resuming" });
      },
    },
  );
  const hostSample = async () => {
    const nextRunAt = firstRun + (Math.floor((now - firstRun) / hour) + 1) * hour;
    const offline = now > firstRun && now < firstRun + outageMinutes * MINUTE;
    if (offline || nextRunAt === reportedNextRunAt) return;
    await Effect.runPromise(service.reportActivity("token", "hourly", { inUse: false, nextRunAt }));
    reportedNextRunAt = nextRunAt;
  };
  const runs: boolean[] = [];
  for (; now <= firstRun + 4 * hour; now += 10 * SECOND) {
    const hostReady = machineOn && now >= hostReadyAt;
    if ((now - firstRun) % hour === 0) runs.push(hostReady);
    if (hostReady && now % MINUTE === 20 * SECOND) await hostSample();
    if (now % MINUTE === 0) {
      await Effect.runPromise(service.tick(now));
      await Promise.all(work.splice(0));
    }
  }
  checks.push({
    name: `[${reportPath}] an hourly routine runs each hour when the reports fail for ${outageMinutes} minutes`,
    passed: runs.length === 5 && runs.every(Boolean),
    detail: { runs, row: database.prepare("SELECT desired_state, next_run_at FROM hosted_servers").get() },
  });
  database.close();
}

let passed = false;
try {
  for (const reportPath of REPORT_PATHS) {
    await run(reportPath);
    for (const outageMinutes of [0, 2, 6, 12]) await runHourlyRoutine(reportPath, outageMinutes);
  }
  passed = checks.every((item) => item.passed);
} finally {
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, "report.json"), `${JSON.stringify({ passed, checks }, null, 2)}\n`);
}
for (const item of checks) console.log(`${item.passed ? "ok  " : "FAIL"} ${item.name}`);
console.log(`Report: ${join(OUT, "report.json")}`);
if (!passed) process.exit(1);
