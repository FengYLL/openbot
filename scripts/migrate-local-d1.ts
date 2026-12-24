import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyLocalD1Migrations } from "./local-worker-storage";

const authApiRoot = join(dirname(dirname(fileURLToPath(import.meta.url))), "apps", "auth-api");

await applyLocalD1Migrations({
  config: join(authApiRoot, "wrangler.jsonc"),
  persistTo: join(authApiRoot, ".wrangler", "state"),
});
