import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { type DynamicRecord, isDynamicRecord } from "@openbot/contracts/runtime-values";

const AUTH_API_ROOT = resolve(import.meta.dirname, "..");
const WRANGLER = join(AUTH_API_ROOT, "..", "..", "node_modules", ".bin", "wrangler");

export type OperatorTarget = "local" | "test" | "production";
type OperatorDatabaseName = "openbot-auth" | "openbot-billing";

interface OperatorDatabase {
  target: OperatorTarget;
  persistTo: string | null;
  database?: OperatorDatabaseName;
}

export function wranglerArgs(options: OperatorDatabase): string[] {
  const name = options.database ?? "openbot-auth";
  const database = options.target === "test" ? `${name}-test` : name;
  const mode = options.target === "local" ? ["--local"] : ["--remote"];
  const environment = options.target === "test" ? ["--env", "test"] : [];
  const persist = options.persistTo ? ["--persist-to", options.persistTo] : [];
  return ["d1", "execute", database, ...mode, ...environment, ...persist];
}

export function runWrangler(args: string[]): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(WRANGLER, args, { cwd: AUTH_API_ROOT, stdio: ["ignore", "pipe", "inherit"] });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
    });
    child.once("error", reject);
    child.once("exit", (code) =>
      code === 0 ? resolvePromise(output) : reject(new Error(`wrangler failed with exit code ${code ?? "unknown"}.`)),
    );
  });
}

export async function query(options: OperatorDatabase, statement: string): Promise<DynamicRecord[]> {
  const output = await runWrangler([...wranglerArgs(options), "--json", "--command", statement]);
  const parsed = JSON.parse(output.slice(output.indexOf("[")));
  const first = Array.isArray(parsed) ? parsed[0] : null;
  if (!isDynamicRecord(first) || !Array.isArray(first.results)) throw new Error("wrangler returned no results.");
  return first.results.filter(isDynamicRecord);
}

export async function creditDatabase(options: OperatorDatabase): Promise<OperatorDatabaseName> {
  const [state] = await query(
    { ...options, database: "openbot-billing" },
    "SELECT truth FROM billing_d1_state WHERE id = 1",
  );
  if (state?.truth === "billing") return "openbot-billing";
  if (state?.truth === "main") return "openbot-auth";
  throw new Error("openbot-billing does not say which database has the credit tables.");
}
