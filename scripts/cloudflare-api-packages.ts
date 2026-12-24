import { relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const NEVER_LOADED =
  /^packages\/(?:(?:charts|team-client|user-errors|whatsapp)\/src\/|ui\/src\/(?!features\/mobile-app\/))/;

export function apiNeverLoads(path: string): boolean {
  return NEVER_LOADED.test(path);
}

export function assertApiFiles(worker: string, files: Iterable<string>): void {
  const unexpected = Array.from(files, (file) => {
    const [path = file] = file.replaceAll("\0", "").split("?");
    return relative(ROOT, resolve(ROOT, path)).replaceAll("\\", "/");
  }).filter((path) => apiNeverLoads(path) || path.endsWith(".css"));
  if (unexpected.length === 0) return;
  throw new Error(
    `${worker} loads files that scripts/cloudflare-deploy-targets.ts ignores for the API: ${unexpected.join(", ")}. Remove the import, or change NEVER_LOADED in scripts/cloudflare-api-packages.ts.`,
  );
}
