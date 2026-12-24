import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Effect } from "effect";

const SCRIPT_TAG = /<script\b[^>]*>/g;
const MODULE_SOURCE = /\bsrc="\.\/([^"]+\.js)"/;

export interface RendererEntryHold {
  entryPath: string;
  released: Promise<void>;
  release: () => void;
}

export const holdRendererEntry = Effect.fn("RendererEntryHold.create")(function* (rendererRoot: string) {
  const page = yield* Effect.tryPromise(() => readFile(resolve(rendererRoot, "index.html"), "utf8")).pipe(
    Effect.orElseSucceed(() => null),
  );
  const entry = page === null ? null : onlyModuleSource(page);
  if (entry === null) return null;
  const { promise: released, resolve: release } = Promise.withResolvers<void>();
  const hold: RendererEntryHold = { entryPath: resolve(rendererRoot, entry), released, release };
  return hold;
});

function onlyModuleSource(page: string): string | null {
  const scripts = page.match(SCRIPT_TAG) ?? [];
  const [script] = scripts;
  if (scripts.length !== 1 || !script?.includes('type="module"')) return null;
  return MODULE_SOURCE.exec(script)?.[1] ?? null;
}
