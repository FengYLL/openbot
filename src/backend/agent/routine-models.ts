import {
  type AgentModelChoice,
  type AgentProviderId,
  type AgentReasoningEffort,
  type AgentSummary,
  copyRoutineModel,
  DEFAULT_PROVIDER_ACCOUNT_ID,
  isNullableRoutineModel,
  type ListRoutineModelsInput,
  type RoutineModelChoice,
  type RoutineModelEntry,
  type SetRoutineModelInput,
  sameAgentModelChoice,
} from "@openbot/contracts/ipc";
import type { DynamicRecord } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import { RoutineInputError } from "@openbot/team-client/routine-schedule";
import { databaseRow, databaseRows } from "../database/database-rows";
import { cachedStatement } from "../database/statement-cache";
import type { OpenBotDatabase } from "../openbot-database";

export interface RoutineModelHooks {
  agent(agentId: string): AgentSummary | undefined;
  allowed(agent: AgentSummary, choice: AgentModelChoice): boolean;
  offered(choice: AgentModelChoice): boolean;
  held(agent: AgentSummary, choice: AgentModelChoice): boolean;
  ready(agent: AgentSummary, choice: AgentModelChoice): boolean;
  account(agent: AgentSummary, choice: AgentModelChoice): AgentModelChoice;
  effort(choice: AgentModelChoice, wanted: AgentReasoningEffort): AgentReasoningEffort;
  changed(agentId: string): void;
}

export interface RoutineModelsOptions {
  database: OpenBotDatabase;
  hooks: RoutineModelHooks;
}

export class RoutineModels {
  readonly #database: OpenBotDatabase;
  readonly #hooks: RoutineModelHooks;
  readonly #lastRuns = new Map<string, { model: RoutineModelChoice; own: boolean }>();

  constructor(options: RoutineModelsOptions) {
    this.#database = options.database;
    this.#hooks = options.hooks;
  }

  list({ agentId }: ListRoutineModelsInput): RoutineModelEntry[] {
    return databaseRows(
      cachedStatement(
        this.#database.connection,
        `SELECT model.* FROM projection_agent_routines AS routine
         JOIN agent_routine_models AS model ON model.routine_id = routine.routine_id
         WHERE routine.agent_id = ? ORDER BY model.routine_id`,
      ).all(agentId),
    ).flatMap((row) => {
      const model = toChoice(row);
      return model ? [{ routineId: String(row.routine_id), model }] : [];
    });
  }

  set(
    { agentId, routineId, model: requested }: SetRoutineModelInput,
    now = new Date().toISOString(),
  ): RoutineModelChoice | null {
    const agent = this.#hooks.agent(agentId);
    if (!agent || !this.#owns(agentId, routineId)) throw new RoutineInputError(sourceText("error.backend.routineGone"));
    const saved = this.choice(routineId);
    const model = requested && withAccount(requested, agent);
    if (model && !isSame(saved, model)) {
      if (!this.#hooks.allowed(agent, model))
        throw new RoutineInputError(sourceText("error.agent.workspaceOnlyMacOnly"));
      if (!this.#hooks.offered(withoutDefaultAccount(model)))
        throw new RoutineInputError(sourceText("error.agent.modelUnavailable"));
    }
    this.#write(routineId, model, now);
    this.#hooks.changed(agentId);
    return this.choice(routineId);
  }

  #write(routineId: string, model: RoutineModelChoice | null, now: string): void {
    const db = this.#database.connection;
    if (!model) {
      cachedStatement(db, "DELETE FROM agent_routine_models WHERE routine_id = ?").run(routineId);
      return;
    }
    cachedStatement(
      db,
      `INSERT INTO agent_routine_models
         (routine_id, provider, model, provider_account_id, reasoning_effort, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(routine_id) DO UPDATE SET provider = excluded.provider, model = excluded.model,
         provider_account_id = excluded.provider_account_id, reasoning_effort = excluded.reasoning_effort,
         updated_at = excluded.updated_at`,
    ).run(routineId, model.provider, model.model, model.providerAccountId ?? null, model.reasoningEffort ?? null, now);
  }

  choice(routineId: string): RoutineModelChoice | null {
    const row = databaseRow(
      cachedStatement(this.#database.connection, "SELECT * FROM agent_routine_models WHERE routine_id = ?").get(
        routineId,
      ),
    );
    return row ? toChoice(row) : null;
  }

  agentIdsOn(provider: AgentProviderId): Set<string> {
    return new Set(
      databaseRows(
        cachedStatement(
          this.#database.connection,
          `SELECT DISTINCT routine.agent_id FROM agent_routine_models AS model
           JOIN projection_agent_routines AS routine ON routine.routine_id = model.routine_id
           WHERE model.provider = ?`,
        ).all(provider),
      ).map((row) => String(row.agent_id)),
    );
  }

  duplicate(copies: ReadonlyMap<string, { id: string }>, now = new Date().toISOString()): void {
    for (const [sourceId, copy] of copies) {
      const model = this.choice(sourceId);
      if (model) this.#write(copy.id, model, now);
    }
  }

  leaveAccount(provider: AgentProviderId, accountId: string): void {
    const db = this.#database.connection;
    const agentIds = databaseRows(
      cachedStatement(
        db,
        `SELECT DISTINCT routine.agent_id FROM agent_routine_models AS model
         JOIN projection_agent_routines AS routine ON routine.routine_id = model.routine_id
         WHERE model.provider = ? AND model.provider_account_id = ?`,
      ).all(provider, accountId),
    ).map((row) => String(row.agent_id));
    cachedStatement(
      db,
      "UPDATE agent_routine_models SET provider_account_id = ? WHERE provider = ? AND provider_account_id = ?",
    ).run(DEFAULT_PROVIDER_ACCOUNT_ID, provider, accountId);
    for (const agentId of agentIds) this.#hooks.changed(agentId);
  }

  runsOwnModel(agent: AgentSummary, routineId: string): boolean {
    return this.#ownChoice(agent, routineId) !== null;
  }

  runAgent(agent: AgentSummary, routineId: string | null): AgentSummary {
    const own = this.#ownChoice(agent, routineId);
    if (!own) return agent;
    const target = this.#hooks.account(agent, own);
    const chosen =
      agent.backupModels?.automatic && this.#hooks.held(agent, target)
        ? (this.#backup(agent, target) ?? { ...own, ...target })
        : { ...own, ...target };
    return onModel(agent, chosen, this.#hooks.effort(chosen, chosen.reasoningEffort ?? agent.reasoningEffort));
  }

  runStarted(agent: AgentSummary, routineId: string, run: AgentSummary): void {
    this.#lastRuns.set(routineId, { model: copyRoutineModel(run), own: run !== agent });
  }

  lastRunAgent(agent: AgentSummary, routineId: string, threadId: string | null): AgentSummary {
    const last =
      this.#lastRuns.get(routineId)?.model ?? (threadId ? this.#sessionModel(agent, routineId, threadId) : null);
    return last ? onModel(agent, last, last.reasoningEffort ?? agent.reasoningEffort) : this.runAgent(agent, routineId);
  }

  turnFailsOver(agent: AgentSummary, routineId: string): boolean | null {
    const last = this.#lastRuns.get(routineId);
    return last?.own ? this.failsOver(agent, routineId, last.model) : null;
  }

  #sessionModel(agent: AgentSummary, routineId: string, threadId: string): RoutineModelChoice | null {
    const session = this.#database.listProviderSessions(threadId).findLast((candidate) => candidate.state === "active");
    if (!session || session.provider === this.runAgent(agent, routineId).provider) return null;
    const { provider, model } = session;
    const known = [this.choice(routineId), ...(agent.backupModels?.order ?? [])].find(
      (choice) => choice?.provider === provider && choice.model === model,
    );
    return known ? withoutDefaultAccount(known) : { provider, model };
  }

  failsOver(agent: AgentSummary, routineId: string, failed: AgentModelChoice): boolean {
    return (
      this.#ownChoice(agent, routineId) !== null &&
      agent.backupModels?.automatic === true &&
      this.#backup(agent, failed) !== undefined
    );
  }

  #ownChoice(agent: AgentSummary, routineId: string | null): RoutineModelChoice | null {
    const own = routineId === null ? null : this.choice(routineId);
    return own && this.#hooks.allowed(agent, own) ? withoutDefaultAccount(own) : null;
  }

  #backup(agent: AgentSummary, left: AgentModelChoice): RoutineModelChoice | undefined {
    return agent.backupModels?.order.find(
      (choice) =>
        !sameAgentModelChoice(choice, left) && this.#hooks.allowed(agent, choice) && this.#hooks.ready(agent, choice),
    );
  }

  #owns(agentId: string, routineId: string): boolean {
    return (
      cachedStatement(
        this.#database.connection,
        "SELECT 1 FROM projection_agent_routines WHERE routine_id = ? AND agent_id = ?",
      ).get(routineId, agentId) !== undefined
    );
  }
}

function onModel(agent: AgentSummary, choice: AgentModelChoice, reasoningEffort: AgentReasoningEffort): AgentSummary {
  if (sameAgentModelChoice(agent, choice)) return { ...agent, reasoningEffort };
  const {
    providerAccountId: _account,
    pinnedAccountId: _pinned,
    fastMode: _fast,
    ultrafast: _ultrafast,
    usageLimitReturn: _return,
    pendingRuntime: _pending,
    ...rest
  } = agent;
  return {
    ...rest,
    provider: choice.provider,
    model: choice.model,
    reasoningEffort,
    ...(choice.providerAccountId === undefined ? {} : { providerAccountId: choice.providerAccountId }),
  };
}

function withAccount(choice: RoutineModelChoice, agent: AgentSummary): RoutineModelChoice {
  const followed = choice.provider === agent.provider ? agent.providerAccountId : undefined;
  return { ...choice, providerAccountId: choice.providerAccountId ?? followed ?? DEFAULT_PROVIDER_ACCOUNT_ID };
}

function withoutDefaultAccount({ providerAccountId, ...choice }: RoutineModelChoice): RoutineModelChoice {
  return providerAccountId === undefined || providerAccountId === DEFAULT_PROVIDER_ACCOUNT_ID
    ? choice
    : { ...choice, providerAccountId };
}

function isSame(saved: RoutineModelChoice | null, next: RoutineModelChoice): boolean {
  return saved !== null && sameAgentModelChoice(saved, next);
}

function toChoice(row: DynamicRecord): RoutineModelChoice | null {
  const choice = {
    provider: row.provider,
    model: row.model,
    ...(row.provider_account_id === null ? {} : { providerAccountId: row.provider_account_id }),
    ...(row.reasoning_effort === null ? {} : { reasoningEffort: row.reasoning_effort }),
  };
  return isNullableRoutineModel(choice) && choice ? copyRoutineModel(choice) : null;
}
