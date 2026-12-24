import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { unstable_readConfig, unstable_splitSqlQuery } from "wrangler";
import { z } from "zod";

const CREATE_MIGRATIONS_TABLE = `CREATE TABLE IF NOT EXISTS "d1_migrations"(
		id         INTEGER PRIMARY KEY AUTOINCREMENT,
		name       TEXT UNIQUE,
		applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
);`;

const d1DatabasesSchema = z.array(
  z.object({
    binding: z.string(),
    database_name: z.string(),
    database_id: z.string(),
    migrations_dir: z.string(),
  }),
);

export type LocalD1Database = Awaited<ReturnType<Miniflare["getD1Database"]>>;
type LocalR2Bucket = Awaited<ReturnType<Miniflare["getR2Bucket"]>>;

export interface LocalWorkerStorage {
  database: (name: string) => Promise<LocalD1Database>;
  bucket: (name: string) => Promise<LocalR2Bucket>;
}

interface LocalWorkerLocation {
  config: string;
  persistTo: string;
}

export async function withLocalWorkerStorage(
  { config, persistTo, buckets = [] }: LocalWorkerLocation & { buckets?: string[] },
  use: (storage: LocalWorkerStorage) => Promise<void>,
): Promise<void> {
  const databases = readD1Databases(config);
  const miniflare = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: "",
      resourcePersistencePath: join(persistTo, "v3"),
      d1Databases: Object.fromEntries(databases.map((entry) => [entry.database_name, entry.database_id])),
      r2Buckets: buckets,
    }),
  );
  try {
    await use({
      database: (name) => miniflare.getD1Database(name),
      bucket: (name) => miniflare.getR2Bucket(name),
    });
  } finally {
    await miniflare.dispose();
  }
}

export async function applyLocalD1Migrations({
  config,
  persistTo,
  database: only,
}: LocalWorkerLocation & { database?: string }): Promise<void> {
  const selected = readD1Databases(config).filter(
    (entry) => only === undefined || entry.database_name === only || entry.binding === only,
  );
  if (selected.length === 0) throw new Error(`No D1 database matches ${only ?? "any name"} in ${config}.`);
  await withLocalWorkerStorage({ config, persistTo }, async (storage) => {
    for (const entry of selected) {
      const database = await storage.database(entry.database_name);
      const applied = await applyMigrations(database, resolve(dirname(config), entry.migrations_dir));
      process.stdout.write(
        `${entry.database_name}: ${applied === 0 ? "no migrations to apply" : `applied ${applied} migrations`}\n`,
      );
    }
  });
}

export function sqlStatements(database: LocalD1Database, sql: string) {
  return unstable_splitSqlQuery(sql).map((statement) => database.prepare(statement));
}

function readD1Databases(config: string) {
  return d1DatabasesSchema.parse(unstable_readConfig({ config }).d1_databases);
}

async function applyMigrations(database: LocalD1Database, directory: string): Promise<number> {
  await database.prepare(CREATE_MIGRATIONS_TABLE).run();
  const { results } = await database.prepare(`SELECT name FROM "d1_migrations"`).all<{ name: string }>();
  const applied = new Set(results.map((row) => row.name));
  const pending = readdirSync(directory)
    .filter((name) => name.endsWith(".sql") && !applied.has(name))
    .sort();
  for (const name of pending) {
    try {
      await database.batch([
        ...sqlStatements(database, readFileSync(join(directory, name), "utf8")),
        database.prepare(`INSERT INTO "d1_migrations" (name) VALUES (?)`).bind(name),
      ]);
    } catch (error) {
      throw new Error(`Could not apply the migration ${name}.`, { cause: error });
    }
  }
  return pending.length;
}
