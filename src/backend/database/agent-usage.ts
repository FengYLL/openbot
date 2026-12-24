import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { KEY_ONLY_PROVIDERS } from "@openbot/contracts/agent-providers";
import {
  type AgentAnalytics,
  type AgentAnalyticsInput,
  type ConversationMessage,
  decodeUsageTokens,
  type HostAnalytics,
  type HostAnalyticsInput,
  parseAgentAnalyticsInput,
  type ServerRecap,
  type UsageTokens,
} from "@openbot/contracts/ipc";
import type { DynamicRecord } from "@openbot/contracts/runtime-values";
import { billedShareOfReportedCost, estimateUsageCost } from "../agent/usage-pricing";
import { type DatabaseCore, supersedeAggregateEvents } from "./database-core";
import { databaseRow, databaseRows, requiredNumberColumn, requiredStringColumn } from "./database-rows";
import { readServerRecaps, type ServerRecapQuery } from "./server-recap";
import { cachedStatement } from "./statement-cache";
import {
  readMemberMessageStats,
  readUsageReport,
  recordCost,
  TOKEN_KEYS,
  usageCollectionStartedAt,
} from "./usage-report";

const ANTIGRAVITY_SUBAGENT_USAGE_OWNER = "antigravity-subagent-usage";

export interface UsageSample {
  agentId: string;
  sessionId: string;
  turnId: string;
  provider: string;
  model: string;
  counterId: string;
  tokens: UsageTokens;
  baseline: boolean;
  reportedCost?: number | null;
  occurredAt?: string;
  lastRequestInputTokens?: number | null;
  requestTokens?: readonly UsageTokens[] | null;
  previousTokens?: UsageTokens | null;
  processTotals?: boolean;
  restartedTotals?: boolean;
  costCounterId?: string;
  zeroCostUnpriced?: boolean;
  skipEmpty?: boolean;
}

export interface SkillLoadSample {
  agentId: string;
  sessionId: string;
  turnId: string;
  itemId: string;
  provider: string;
  model: string;
  skill: string;
  tokens: number | null;
  occurredAt: string;
}

export interface TurnModelUsage {
  provider: string;
  model: string;
  tokens: UsageTokens;
}

export interface TurnUsageTotals {
  tokens: number;
  cachedInput: number;
  cachedInputKnown: boolean;
  uncachedInput: number | null;
  cacheCreation: number | null;
  codexRequests: number | null;
  costUsd: number | null;
  costSource: "reported" | "provider-rate" | "estimate" | "mixed" | null;
}

const CHANGE_VERSION_SQL =
  "SELECT total_changes() AS changes, (SELECT data_version FROM pragma_data_version) AS version";
const connectionIds = new WeakMap<DatabaseSync, number>();
let lastConnectionId = 0;

function connectionId(db: DatabaseSync): number {
  let id = connectionIds.get(db);
  if (id === undefined) {
    id = ++lastConnectionId;
    connectionIds.set(db, id);
  }
  return id;
}

function restartedBelow(saved: UsageTokens, earlier: UsageTokens): boolean {
  return TOKEN_KEYS.some((key) => {
    const now = earlier[key];
    const before = saved[key];
    return now !== null && before !== null && now < before;
  });
}

function mayLeaveNoRecord(sample: UsageSample): boolean {
  return sample.baseline || sample.turnId === "baseline" || sample.skipEmpty === true;
}

function requestMark(digest: string): string {
  return digest.slice(0, 8);
}

function mergedRequests(stored: DynamicRecord | null): unknown[] | null {
  return Array.isArray(stored?.requests) ? stored.requests : null;
}

function mergedRecordId(sample: UsageSample, turnStartedAt: string, basis: string | null): string {
  return createHash("sha256")
    .update(JSON.stringify(["merged-turn", sample.counterId, sample.turnId, sample.model, turnStartedAt, basis]))
    .digest("hex");
}

function turnHoldsRequest(db: DatabaseSync, sample: UsageSample, turnStartedAt: string, digest: string): boolean {
  const rows = databaseRows(
    cachedStatement(
      db,
      "SELECT tokens_json FROM agent_usage_records WHERE agent_id = ? AND occurred_at = ? AND session_id = ? AND turn_id = ?",
    ).all(sample.agentId, turnStartedAt, sample.sessionId, sample.turnId),
  );
  return rows.some((row) =>
    mergedRequests(databaseRow(JSON.parse(requiredStringColumn(row, "tokens_json"))))?.includes(requestMark(digest)),
  );
}

function addToMergedRecord(
  db: DatabaseSync,
  agentId: string,
  recordId: string,
  delta: UsageTokens,
  cost: number,
  digest: string,
): boolean {
  const row = databaseRow(
    cachedStatement(
      db,
      "SELECT tokens_json, estimated_cost_usd FROM agent_usage_records WHERE agent_id = ? AND record_id = ?",
    ).get(agentId, recordId),
  );
  if (!row) return false;
  const stored = databaseRow(JSON.parse(requiredStringColumn(row, "tokens_json")));
  const tokens = decodeUsageTokens(stored);
  for (const key of TOKEN_KEYS) tokens[key] = (tokens[key] ?? 0) + (delta[key] ?? 0);
  cachedStatement(
    db,
    "UPDATE agent_usage_records SET tokens_json = ?, estimated_cost_usd = ?, recorded_at = ? WHERE agent_id = ? AND record_id = ?",
  ).run(
    JSON.stringify({ ...tokens, requests: [...(mergedRequests(stored) ?? []), requestMark(digest)] }),
    requiredNumberColumn(row, "estimated_cost_usd") + cost,
    new Date().toISOString(),
    agentId,
    recordId,
  );
  return true;
}

export class AgentUsage {
  readonly #core: DatabaseCore;
  constructor(core: DatabaseCore) {
    this.#core = core;
  }

  collectionStartedAt(): string {
    return usageCollectionStartedAt(this.#core.connection);
  }

  reroute(agentId: string, sessionId: string, turnId: string, model: string): void {
    this.#core.connection
      .prepare("UPDATE agent_usage_activity SET model = ? WHERE agent_id = ? AND activity_id = ?")
      .run(model, agentId, `turn:${sessionId}:${turnId}`);
  }

  turnModel(agentId: string, sessionId: string, turnId: string): string | null {
    const row = databaseRow(
      this.#core.connection
        .prepare("SELECT model FROM agent_usage_activity WHERE agent_id = ? AND activity_id = ?")
        .get(agentId, `turn:${sessionId}:${turnId}`),
    );
    return row ? requiredStringColumn(row, "model") : null;
  }

  record(sample: UsageSample): void {
    const tokens = decodeUsageTokens(sample.tokens);
    const digest = createHash("sha256")
      .update(JSON.stringify([sample.counterId, sample.turnId, tokens, sample.reportedCost]))
      .digest("hex");
    this.#core.dispatch(
      `analytics:${sample.agentId}:${digest}`,
      mayLeaveNoRecord(sample)
        ? [
            {
              aggregateType: "agent-usage",
              aggregateId: sample.agentId,
              eventType: "usage.recorded",
              payload: { digest },
            },
          ]
        : [],
      (db, sequences) => {
        supersedeAggregateEvents(db, "agent-usage", sample.agentId, sequences[0] ?? Number.MAX_SAFE_INTEGER);
        const alreadyRecorded =
          databaseRow(
            db
              .prepare("SELECT 1 FROM agent_usage_records WHERE agent_id = ? AND record_id = ? LIMIT 1")
              .get(sample.agentId, digest),
          ) !== null;
        if (alreadyRecorded) return null;
        const checkpoint = databaseRow(
          db
            .prepare("SELECT tokens_json FROM agent_usage_checkpoints WHERE agent_id = ? AND counter_id = ?")
            .get(sample.agentId, sample.counterId),
        );
        const saved = checkpoint
          ? decodeUsageTokens(JSON.parse(requiredStringColumn(checkpoint, "tokens_json")))
          : null;
        const keepsCheckpoint =
          saved !== null &&
          !sample.restartedTotals &&
          !(sample.processTotals && restartedBelow(saved, sample.previousTokens ?? tokens));
        const previous = keepsCheckpoint ? checkpoint : null;
        const costCheckpoint = sample.costCounterId
          ? databaseRow(
              db
                .prepare("SELECT tokens_json FROM agent_usage_checkpoints WHERE agent_id = ? AND counter_id = ?")
                .get(sample.agentId, sample.costCounterId),
            )
          : previous;
        const previousValue = costCheckpoint
          ? databaseRow(JSON.parse(requiredStringColumn(costCheckpoint, "tokens_json")))
          : null;
        const previousCost = previousValue?.reportedCost;
        const reportedCost =
          sample.reportedCost == null
            ? typeof previousCost === "number"
              ? previousCost
              : null
            : Math.max(sample.reportedCost, typeof previousCost === "number" ? previousCost : 0);
        const before = keepsCheckpoint ? saved : sample.baseline ? null : (sample.previousTokens ?? null);
        const delta: UsageTokens = { ...tokens };
        for (const key of TOKEN_KEYS) {
          const current = tokens[key];
          const prior = before?.[key];
          delta[key] =
            current === null || (before && prior === null)
              ? null
              : prior === undefined
                ? current
                : Math.max(0, current - (prior ?? 0));
          if (prior !== null && prior !== undefined) tokens[key] = current === null ? prior : Math.max(current, prior);
        }
        const turn = databaseRow(
          db
            .prepare("SELECT occurred_at FROM agent_usage_activity WHERE agent_id = ? AND activity_id = ?")
            .get(sample.agentId, `turn:${sample.sessionId}:${sample.turnId}`),
        );
        const turnStartedAt = turn ? requiredStringColumn(turn, "occurred_at") : null;
        const mergedTurnAt = sample.provider === "codex" && !sample.occurredAt ? turnStartedAt : null;
        const emptyDelta = TOKEN_KEYS.every((key) => delta[key] === 0);
        if (mergedTurnAt && emptyDelta && turnHoldsRequest(db, sample, mergedTurnAt, digest)) return null;
        db.prepare(
          "INSERT INTO agent_usage_checkpoints VALUES (?, ?, ?) ON CONFLICT(agent_id, counter_id) DO UPDATE SET tokens_json = excluded.tokens_json",
        ).run(
          sample.agentId,
          sample.counterId,
          JSON.stringify(sample.costCounterId ? tokens : { ...tokens, reportedCost }),
        );
        const costStartUnknown =
          sample.costCounterId && sample.reportedCost != null && typeof previousCost !== "number"
            ? databaseRow(
                db
                  .prepare("SELECT 1 FROM agent_usage_records WHERE agent_id = ? AND session_id = ? LIMIT 1")
                  .get(sample.agentId, sample.sessionId),
              ) !== null
            : false;
        if (sample.costCounterId && sample.reportedCost != null)
          db.prepare(
            "INSERT INTO agent_usage_checkpoints VALUES (?, ?, ?) ON CONFLICT(agent_id, counter_id) DO UPDATE SET tokens_json = excluded.tokens_json",
          ).run(sample.agentId, sample.costCounterId, JSON.stringify({ reportedCost }));
        if ((!before && sample.baseline) || sample.turnId === "baseline") return null;
        if (sample.skipEmpty && TOKEN_KEYS.every((key) => !delta[key])) return null;
        const reportedDelta =
          sample.reportedCost === undefined ||
          sample.reportedCost === null ||
          costStartUnknown ||
          (!sample.costCounterId && before && typeof previousCost !== "number")
            ? null
            : Math.max(0, sample.reportedCost - (typeof previousCost === "number" ? previousCost : 0));
        const occurredAt = sample.occurredAt ?? turnStartedAt ?? new Date().toISOString();
        const reported =
          reportedDelta === null || (sample.zeroCostUnpriced && reportedDelta === 0)
            ? null
            : {
                cost: reportedDelta * billedShareOfReportedCost(sample.provider, occurredAt),
                basis: reportedCostBasis(sample.provider),
              };
        const estimate =
          reported ??
          estimateUsageCost(
            sample.provider,
            sample.model,
            delta,
            sample.lastRequestInputTokens ?? null,
            sample.requestTokens ?? null,
            occurredAt,
          );
        const cost = estimate.cost;
        const merges = mergedTurnAt !== null && !emptyDelta && reported === null && cost !== null;
        const recordId = merges ? mergedRecordId(sample, mergedTurnAt, estimate.basis) : digest;
        if (merges && addToMergedRecord(db, sample.agentId, recordId, delta, cost, digest)) return null;
        db.prepare("INSERT INTO agent_usage_records VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
          sample.agentId,
          recordId,
          sample.sessionId,
          sample.turnId,
          sample.provider,
          sample.model,
          occurredAt,
          JSON.stringify(merges ? { ...delta, requests: [requestMark(digest)] } : delta),
          cost,
          estimate.basis,
          new Date().toISOString(),
        );
        return null;
      },
    );
  }

  antigravitySubagentUsageSince(): string {
    const connection = this.#core.connection;
    connection
      .prepare("INSERT OR IGNORE INTO agent_usage_checkpoints VALUES (?, ?, ?)")
      .run(ANTIGRAVITY_SUBAGENT_USAGE_OWNER, "since", JSON.stringify(new Date().toISOString()));
    const row = databaseRow(
      connection
        .prepare("SELECT tokens_json FROM agent_usage_checkpoints WHERE agent_id = ? AND counter_id = ?")
        .get(ANTIGRAVITY_SUBAGENT_USAGE_OWNER, "since"),
    );
    const since = row ? JSON.parse(requiredStringColumn(row, "tokens_json")) : null;
    return typeof since === "string" ? since : new Date().toISOString();
  }

  recordSkillLoad(sample: SkillLoadSample): void {
    const cost =
      sample.tokens === null
        ? null
        : estimateUsageCost(
            sample.provider,
            sample.model,
            { uncachedInput: sample.tokens, cachedInput: 0, cacheCreation: 0, output: 0 },
            null,
            null,
            sample.occurredAt,
          ).cost;
    this.#core.connection
      .prepare("INSERT OR IGNORE INTO agent_usage_skill_loads VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(
        sample.agentId,
        JSON.stringify([sample.sessionId, sample.itemId, sample.skill]),
        sample.sessionId,
        sample.turnId,
        sample.provider,
        sample.model,
        sample.skill,
        sample.tokens,
        cost,
        sample.occurredAt,
      );
  }

  startTurn(agentId: string, sessionId: string, turnId: string, provider: string, model: string): void {
    this.#core.connection
      .prepare("INSERT OR IGNORE INTO agent_usage_activity VALUES (?, ?, ?, ?, ?, ?, 'turn', ?)")
      .run(agentId, `turn:${sessionId}:${turnId}`, sessionId, turnId, provider, model, new Date().toISOString());
  }

  readTurn(agentId: string, turnId: string, since: string): TurnModelUsage[] {
    const rows = databaseRows(
      this.#core.connection
        .prepare(
          "SELECT provider, model, tokens_json FROM agent_usage_records WHERE agent_id = ? AND occurred_at >= ? AND turn_id = ?",
        )
        .all(agentId, since, turnId),
    );
    const models = new Map<string, TurnModelUsage>();
    for (const row of rows) {
      const provider = requiredStringColumn(row, "provider");
      const model = requiredStringColumn(row, "model");
      const key = JSON.stringify([provider, model]);
      let entry = models.get(key);
      if (!entry) {
        entry = { provider, model, tokens: { uncachedInput: 0, cachedInput: 0, cacheCreation: 0, output: 0 } };
        models.set(key, entry);
      }
      const tokens = decodeUsageTokens(JSON.parse(requiredStringColumn(row, "tokens_json")));
      for (const key of TOKEN_KEYS) {
        const value = tokens[key];
        const total = entry.tokens[key];
        entry.tokens[key] = value === null || total === null ? null : total + value;
      }
    }
    return [...models.values()];
  }

  readTurnTotals(agentId: string, turnId: string, since: string): TurnUsageTotals | null {
    const rows = databaseRows(
      this.#core.connection
        .prepare(
          "SELECT provider, model, occurred_at, tokens_json, estimated_cost_usd, rate_basis FROM agent_usage_records WHERE agent_id = ? AND occurred_at >= ? AND turn_id = ?",
        )
        .all(agentId, since, turnId),
    );
    return this.#totals(rows);
  }

  readSessionTotals(agentId: string, sessionId: string, since: string): TurnUsageTotals | null {
    return this.#totals(
      databaseRows(
        this.#core.connection
          .prepare(
            "SELECT provider, model, occurred_at, tokens_json, estimated_cost_usd, rate_basis FROM agent_usage_records WHERE agent_id = ? AND occurred_at >= ? AND session_id = ?",
          )
          .all(agentId, since, sessionId),
      ),
      true,
    );
  }

  #totals(rows: ReturnType<typeof databaseRows>, requireComplete = false): TurnUsageTotals | null {
    if (rows.length === 0) return null;
    let tokens = 0;
    let cachedInput = 0;
    let cachedInputKnown = true;
    let uncachedInput: number | null = 0;
    let cacheCreation: number | null = 0;
    let codexRequests = 0;
    let costUsd: number | null = 0;
    let costSource: TurnUsageTotals["costSource"] = null;
    for (const row of rows) {
      const stored = databaseRow(JSON.parse(requiredStringColumn(row, "tokens_json")));
      const counts = decodeUsageTokens(stored);
      for (const key of TOKEN_KEYS) tokens += counts[key] ?? 0;
      cachedInput += counts.cachedInput ?? 0;
      if (counts.cachedInput === null) cachedInputKnown = false;
      uncachedInput =
        uncachedInput === null || counts.uncachedInput === null ? null : uncachedInput + counts.uncachedInput;
      cacheCreation =
        cacheCreation === null || counts.cacheCreation === null ? null : cacheCreation + counts.cacheCreation;
      const cost = requireComplete && TOKEN_KEYS.some((key) => counts[key] === null) ? null : recordCost(row, counts);
      costUsd = costUsd === null || cost === null ? null : costUsd + cost;
      const provider = requiredStringColumn(row, "provider");
      if (provider === "codex" && TOKEN_KEYS.some((key) => (counts[key] ?? 0) > 0))
        codexRequests += mergedRequests(stored)?.length ?? 1;
      const source =
        row.rate_basis !== reportedCostBasis(provider)
          ? "estimate"
          : provider === "grok" || provider === "acp"
            ? "reported"
            : "provider-rate";
      costSource = costSource === null || costSource === source ? source : "mixed";
    }
    return {
      tokens,
      cachedInput,
      cachedInputKnown,
      uncachedInput,
      cacheCreation,
      codexRequests: codexRequests || null,
      costUsd,
      costSource: costUsd === null ? null : costSource,
    };
  }

  read(raw: AgentAnalyticsInput): AgentAnalytics {
    const {
      agents: _agents,
      providerDaily: _providerDaily,
      skills: _skills,
      ...report
    } = this.readHost(parseAgentAnalyticsInput(raw));
    return { ...report, agentId: raw.agentId };
  }

  changeVersion(): string | null {
    const db = this.#core.connection;
    if (db.isTransaction) return null;
    const row = databaseRow(cachedStatement(db, CHANGE_VERSION_SQL).get());
    if (!row) return null;
    return `${connectionId(db)}:${requiredNumberColumn(row, "changes")}:${requiredNumberColumn(row, "version")}`;
  }

  readHost(raw: HostAnalyticsInput): HostAnalytics {
    return readUsageReport(this.#core.connection, raw);
  }

  readMemberMessageStats() {
    return readMemberMessageStats(this.#core.connection);
  }

  readRecaps(query: ServerRecapQuery): ServerRecap[] {
    return readServerRecaps(this.#core.connection, query);
  }
}

interface ThreadRun {
  provider: string;
  model: string;
}

const threadRuns = new WeakMap<DatabaseSync, Map<string, ThreadRun>>();

export function noteThreadRun(
  db: DatabaseSync,
  threadId: string,
  { id: agentId, provider, model }: ThreadRun & { id: string },
  messageIds: readonly string[],
): void {
  const runs = threadRuns.get(db) ?? new Map<string, ThreadRun>();
  runs.set(threadId, { provider, model });
  threadRuns.set(db, runs);
  for (const messageId of messageIds)
    cachedStatement(
      db,
      "UPDATE agent_usage_activity SET provider = ?, model = ? WHERE agent_id = ? AND activity_id = ?",
    ).run(provider, model, agentId, `message:${messageId}`);
}

export function recordThreadUsageMessage(
  db: DatabaseSync,
  agent: { id: string; provider: string; model: string },
  threadId: string | null,
  message: ConversationMessage,
): void {
  const run = threadId === null ? undefined : threadRuns.get(db)?.get(threadId);
  if (run) {
    recordUsageMessage(db, agent.id, message, run.provider, run.model);
    return;
  }
  const own = databaseRow(
    cachedStatement(
      db,
      `SELECT COALESCE(session.provider, model.provider) AS provider,
              CASE WHEN session.provider <> model.provider THEN session.model ELSE model.model END AS model
       FROM projection_agent_threads AS thread
       JOIN agent_routine_models AS model ON model.routine_id = thread.routine_id
       LEFT JOIN projection_provider_sessions AS session
         ON session.thread_id = thread.thread_id AND session.state = 'active'
       WHERE thread.thread_id = ?`,
    ).get(threadId),
  );
  const ran = own && message.turnId ? threadTurnRun(db, agent.id, threadId, message.turnId) : null;
  const counted = ran ?? own;
  recordUsageMessage(
    db,
    agent.id,
    message,
    counted ? String(counted.provider) : agent.provider,
    counted ? String(counted.model) : agent.model,
  );
}

function threadTurnRun(db: DatabaseSync, agentId: string, threadId: string | null, turnId: string) {
  return databaseRow(
    cachedStatement(
      db,
      `SELECT turn.provider, turn.model FROM projection_provider_sessions AS session
       JOIN agent_usage_activity AS turn
         ON turn.agent_id = ? AND turn.activity_id = 'turn:' || session.id || ':' || ?
       WHERE session.thread_id = ?`,
    ).get(agentId, turnId, threadId),
  );
}

function recordUsageMessage(
  db: DatabaseSync,
  agentId: string,
  message: ConversationMessage,
  provider: string,
  model: string,
): void {
  if (message.author !== "user" && message.author !== "assistant") return;
  if (
    message.author === "assistant" &&
    (message.status !== "completed" ||
      (message.itemType && message.itemType !== "agentMessage" && message.itemType !== "final_answer"))
  )
    return;
  cachedStatement(
    db,
    `INSERT OR IGNORE INTO agent_usage_activity
    SELECT ?, ?, '', ?, ?, ?, ?, ? WHERE ? >= (SELECT applied_at FROM schema_migrations WHERE version = 15)`,
  ).run(
    agentId,
    `message:${message.id}`,
    message.turnId ?? "",
    provider,
    model,
    message.author,
    message.createdAt,
    message.createdAt,
  );
}

function reportedCostBasis(provider: string) {
  if (provider === "opencode") return "OpenCode session cost report; API-equivalent rates, not subscription charges";
  if (provider === "grok") return "Grok CLI prompt cost report";
  if (provider === "deepseek")
    return "Pi session cost report; rates of Pi's model list, half outside DeepSeek's peak hours, not subscription charges";
  if (provider === "pi" || KEY_ONLY_PROVIDERS.some((id) => id === provider))
    return "Pi session cost report; rates of Pi's model list, not subscription charges";
  if (provider === "mistral")
    return "Mistral Vibe session cost report; rates of the Mistral model list, not subscription charges";
  if (provider === "acp") return "Custom agent session cost report";
  return "Claude SDK list-price estimate; https://platform.claude.com/docs/en/about-claude/pricing; verified 2026-09-07";
}
