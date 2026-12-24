import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { createOpenBotLogger, toLogValue } from "@openbot/logging";
import { Clock, Effect, Option, Schema, Semaphore } from "effect";
import { openCodeUserConfigSetsModel } from "./opencode-agent-defaults";
import { openCodeDatabasePath, readOpenCodeDatabase } from "./opencode-usage";
import { OPENCODE_CONFINED_ENV } from "./process-confinement";

const logger = createOpenBotLogger("opencode-model-inputs");

const CATALOG_READ_TIMEOUT_MS = 5_000;

const CATALOG_RETRY_MS = 60_000;

const CATALOG_META_KEY = /^models-dev:v(\d+):catalog:meta$/u;

export const MODEL_EFFORT_VARIANT = /\/(?:none|minimal|low|medium|high|xhigh|max|ultra)$/u;

const CATALOG_WORKER_SOURCE = `
const { readFileSync } = require("node:fs");
const { DatabaseSync } = require("node:sqlite");
const { parentPort, workerData } = require("node:worker_threads");
const { gunzipSync } = require("node:zlib");

function storedCatalog({ databasePath, key }) {
  const database = new DatabaseSync(databasePath, { readOnly: true, timeout: 1000 });
  try {
    const row = database.prepare("SELECT value FROM kv WHERE key = ?").get(key);
    const { body, base } = JSON.parse(row.value);
    if (typeof base === "string") return JSON.parse(gunzipSync(Buffer.from(base, "base64")).toString("utf8"));
    return typeof body === "string" ? JSON.parse(body) : body;
  } finally {
    database.close();
  }
}

function* listedInputs(catalog) {
  if (Array.isArray(catalog)) {
    for (const service of catalog)
      for (const model of service?.models ?? []) yield [service.info?.id, model?.id, model?.capabilities?.input];
    return;
  }
  for (const [service, entry] of Object.entries(catalog))
    for (const [model, details] of Object.entries(entry?.models ?? {}))
      yield [service, model, details?.modalities?.input];
}

const catalog = workerData.key ? storedCatalog(workerData) : JSON.parse(readFileSync(workerData.file, "utf8"));
const textOnly = [];
for (const [service, model, inputs] of listedInputs(catalog)) {
  if (!Array.isArray(inputs) || !inputs.includes("text")) continue;
  if (!inputs.some((input) => String(input).startsWith("image"))) textOnly.push(service + "/" + model);
}
parentPort.postMessage(textOnly);
`;

type CatalogSource = { readonly version: string } & (
  | { readonly databasePath: string; readonly key: string }
  | { readonly file: string }
);

const NO_MODELS: ReadonlySet<string> = new Set();

const isModelList = Schema.is(Schema.Array(Schema.String));
const decodeCatalogMeta = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ digest: Schema.optional(Schema.String) })),
);

export function openCodeModelFiles(env: NodeJS.ProcessEnv, home = homedir()): string[] {
  const confined = OPENCODE_CONFINED_ENV.XDG_CACHE_HOME;
  return [env.XDG_CACHE_HOME?.trim() || join(home, ".cache"), ...(confined ? [confined] : [])].map((cache) =>
    join(cache, "opencode", "models.json"),
  );
}

function storedCatalogSource(databasePath: string): CatalogSource | null {
  return readOpenCodeDatabase(databasePath, (database) => {
    const newest = database
      .prepare("SELECT key, value FROM kv WHERE key GLOB 'models-dev:v*:catalog:meta'")
      .all()
      .flatMap(({ key, value }) => {
        const version = typeof key === "string" ? CATALOG_META_KEY.exec(key)?.[1] : undefined;
        return version ? [{ version: Number(version), value }] : [];
      })
      .sort((left, right) => right.version - left.version)[0];
    if (!newest) return null;
    const key = `models-dev:v${newest.version}:catalog`;
    const digest = Option.getOrUndefined(decodeCatalogMeta(newest.value))?.digest;
    return { databasePath, key, version: `${databasePath}\n${key}\n${digest ?? String(newest.value)}` };
  });
}

function modelFileSource(env: NodeJS.ProcessEnv): CatalogSource | null {
  const newest = openCodeModelFiles(env)
    .flatMap((file) => {
      const modified = statSync(file, { throwIfNoEntry: false })?.mtimeMs;
      return modified === undefined ? [] : [{ file, modified }];
    })
    .sort((left, right) => right.modified - left.modified)[0];
  return newest ? { file: newest.file, version: `${newest.file}\n${newest.modified}` } : null;
}

const catalogSource = Effect.fn("OpenCodeModelInputs.catalogSource")(function* (env: NodeJS.ProcessEnv) {
  const databasePath = openCodeDatabasePath(env);
  const stored =
    databasePath && existsSync(databasePath)
      ? yield* Effect.try(() => storedCatalogSource(databasePath)).pipe(Effect.orElseSucceed(() => null))
      : null;
  return stored ?? (yield* Effect.try(() => modelFileSource(env)).pipe(Effect.orElseSucceed(() => null)));
});

const readTextOnlyModels = (source: CatalogSource) =>
  Effect.callback<ReadonlySet<string> | null>((resume) => {
    const unreadable = (error: unknown) => {
      logger.warn("Could not read which OpenCode models take images.", { error: toLogValue(error) });
      resume(Effect.succeed(null));
    };
    let worker: Worker;
    try {
      worker = new Worker(CATALOG_WORKER_SOURCE, { eval: true, workerData: source });
    } catch (error) {
      unreadable(error);
      return;
    }
    worker.once("message", (models: unknown) => resume(Effect.succeed(isModelList(models) ? new Set(models) : null)));
    worker.once("error", unreadable);
    worker.once("exit", () => resume(Effect.succeed(null)));
    return Effect.promise(() => worker.terminate());
  }).pipe(Effect.timeoutOption(CATALOG_READ_TIMEOUT_MS), Effect.map(Option.getOrNull));

const catalogReads = Semaphore.makeUnsafe(1);
let lastRead: {
  readonly version: string;
  readonly models: ReadonlySet<string>;
  readonly retryAt: number;
} | null = null;

const textOnlyModels = Effect.fn("OpenCodeModelInputs.textOnlyModels")(function* (env: NodeJS.ProcessEnv) {
  const source = yield* catalogSource(env);
  if (!source) return NO_MODELS;
  const now = yield* Clock.currentTimeMillis;
  if (lastRead?.version === source.version && now < lastRead.retryAt) return lastRead.models;
  const read = yield* readTextOnlyModels(source);
  const models = read ?? NO_MODELS;
  lastRead = {
    version: source.version,
    models,
    retryAt: read ? Number.POSITIVE_INFINITY : (yield* Clock.currentTimeMillis) + CATALOG_RETRY_MS,
  };
  return models;
}, catalogReads.withPermit);

export const openCodeModelReadsOnlyText = Effect.fn("OpenCodeModelInputs.readsOnlyText")(function* (
  modelId: string,
  env: NodeJS.ProcessEnv,
  projectFolder: string,
) {
  const models = yield* textOnlyModels(env);
  const model = [modelId, modelId.replace(MODEL_EFFORT_VARIANT, "")].find((id) => models.has(id));
  return model !== undefined && !openCodeUserConfigSetsModel(env, model, projectFolder);
});
