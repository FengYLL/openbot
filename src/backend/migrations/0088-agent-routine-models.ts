import type { OpenBotMigration } from "./migration";

export const V88_AGENT_ROUTINE_MODELS_SQL = `
  CREATE TABLE IF NOT EXISTS agent_routine_models (
    routine_id TEXT PRIMARY KEY REFERENCES projection_agent_routines(routine_id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    provider_account_id TEXT,
    reasoning_effort TEXT,
    updated_at TEXT NOT NULL
  );
`;

export const migration: OpenBotMigration = {
  version: 88,
  name: "agent-routine-models",
  up: (db) => db.exec(V88_AGENT_ROUTINE_MODELS_SQL),
};
