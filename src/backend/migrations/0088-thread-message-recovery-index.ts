import type { OpenBotMigration } from "./migration";

export const V88_THREAD_MESSAGE_RECOVERY_INDEX_SQL = `
  CREATE INDEX IF NOT EXISTS thread_messages_recovery
    ON projection_thread_messages(thread_id, created_at, ordinal, message_id)
    WHERE status = 'streaming'
      OR message_json GLOB '*"questionPrompt"*'
      OR message_json GLOB '*"nearPayment"*'
      OR message_json GLOB '*"subagents"*';
`;

export const migration: OpenBotMigration = {
  version: 88,
  name: "thread-message-recovery-index",
  up: (db) => db.exec(V88_THREAD_MESSAGE_RECOVERY_INDEX_SQL),
};
