import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { GAME_STUDIO_PROFILE, type StudioShareResult } from "@openbot/contracts/game-studio";
import { HOSTED_SITE_UNLINKED_LIMIT, HOSTED_SITE_UPLOAD_LIMITS } from "@openbot/contracts/hosted-sites";
import { DEFAULT_AGENT_DEFAULTS } from "@openbot/contracts/ipc";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import { chromium, type Locator } from "playwright-core";
import { AgentStore } from "../src/backend/agent-store";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import { CentralAuthOperationError } from "../src/main/central-auth-effects";
import { type HostedSiteAuthClient, HostedSiteDesktopService } from "../src/main/hosted-site-service";
import { SHARED_GAMES_FILE, SharedGamesStore } from "../src/main/shared-games-store";
import { StudioGameSharing } from "../src/main/studio-game-sharing";
import { fixtureOption } from "./browser-fixture";
import { developmentChildEnvironment } from "./development-environment";

const api = fixtureOption("api");
assert.ok(api, "Pass --api=<origin> with the address of the local account service that `bun run dev:api` reports.");
assert.ok(["127.0.0.1", "localhost"].includes(new URL(api).hostname), "Use a local account service.");
const origin = new URL(api);
const godotGame = fixtureOption("godot-game");
const executablePath = fixtureOption("browser-executable");
const repository = resolve(import.meta.dirname, "..");
const out = join(repository, ".openbot-build", "studio-share-e2e");
await mkdir(out, { recursive: true });
const root = await mkdtemp(join(tmpdir(), "openbot-studio-share-"));
const home = join(root, "home");
await mkdir(home);
const userId = `e2e-studio-share-${randomBytes(6).toString("hex")}`;
const otherUserId = `${userId}-other`;
const token = randomBytes(24).toString("base64url");
const otherToken = randomBytes(24).toString("base64url");
let accountToken = token;
const report: { passed: boolean; checks: string[] } = { passed: false, checks: [] };

const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;

function d1(...statements: string[]) {
  const result = spawnSync(
    join(repository, "node_modules/.bin/wrangler"),
    ["d1", "execute", "openbot-auth", "--local", "--json", "--command", statements.join("; ")],
    {
      cwd: join(repository, "apps/auth-api"),
      encoding: "utf8",
      env: developmentChildEnvironment(process.env, "app"),
    },
  );
  assert.equal(result.status, 0, `D1 failed: ${result.stderr.slice(0, 400)}`);
}

function pass(name: string) {
  report.checks.push(name);
  process.stdout.write(`PASS ${name}\n`);
}

class RequestRefused extends Error {
  constructor(
    readonly code: string | undefined,
    message: string,
  ) {
    super(message);
  }
}

const auth: HostedSiteAuthClient = {
  requestAuthorized: (path, init, decoder) =>
    Effect.tryPromise({
      try: async () => {
        const headers = new Headers(init.headers);
        headers.set("Authorization", `Bearer ${accountToken}`);
        const response = await fetch(new URL(path, origin), { ...init, headers });
        const body = await response.json();
        if (response.ok) return decoder(body);
        const error = isDynamicRecord(body) && isDynamicRecord(body.error) ? body.error : {};
        throw new RequestRefused(isString(error.code) ? error.code : undefined, `${response.status} ${path}`);
      },
      catch: (cause) => new CentralAuthOperationError({ cause }),
    }),
};

const database = new OpenBotDatabase(join(root, "profile"));
const agents = new AgentStore(join(root, "profile"), home, database, () => DEFAULT_AGENT_DEFAULTS);
await runCauseEffect(agents.initialize());
const folder = join(root, "shared-games");
let signedIn = true;

async function openSharing() {
  const store = new SharedGamesStore(join(root, SHARED_GAMES_FILE));
  await runCauseEffect(store.initialize());
  const sites = new HostedSiteDesktopService(
    auth,
    () => null,
    (siteId) => store.forgetSite(siteId),
  );
  const sharing = new StudioGameSharing({ store, sites, folder, signedIn: () => signedIn });
  sharing.start();
  return { store, sharing };
}

const createGame = (name: string) =>
  runCauseEffect(agents.createAgent({ name, description: GAME_STUDIO_PROFILE, avatarSeed: "game", avatarHue: null }));
let { store, sharing } = await openSharing();
type Game = Awaited<ReturnType<typeof createGame>>;
const ask = (kind: "status" | "share" | "stop", agent: Game) =>
  runCauseEffect(sharing.request({ kind, agentId: agent.id }, agent));
const page = (agent: Game, html: string) => writeFile(join(agent.workspacePath, "index.html"), html);

function sharedLink(result: StudioShareResult) {
  assert.equal(result.kind, "shared", JSON.stringify(result));
  return result;
}

function localAddress(url: string) {
  const label = new URL(url).hostname.split(".")[0];
  return `${origin.protocol}//${label}.openbot.localhost:${origin.port}/`;
}

async function expectChange(canvas: Locator, before: Buffer) {
  for (const end = Date.now() + 10_000; Date.now() < end; ) {
    if (!before.equals(await canvas.screenshot())) return;
  }
  assert.fail("The game picture does not move.");
}

async function openLink(url: string) {
  const response = await fetch(localAddress(url), { headers: { Accept: "text/html" } });
  return { status: response.status, text: await response.text(), policy: response.headers };
}

try {
  const now = Date.now();
  const account = (id: string, session: string) => [
    `INSERT INTO users(id, identity_key, email, name, created_at, updated_at)
     VALUES (${quote(id)}, ${quote(`e2e:${id}`)}, ${quote(`${id}@example.com`)}, 'Share e2e', ${now}, ${now})`,
    `INSERT INTO auth_sessions(id, user_id, token_hash, expires_at, created_at, last_used_at)
     VALUES (${quote(randomUUID())}, ${quote(id)}, ${quote(createHash("sha256").update(session).digest("base64url"))},
       ${now + 3_600_000}, ${now}, ${now})`,
  ];
  d1(...account(userId, token), ...account(otherUserId, otherToken));

  const web = await createGame("Star <Catcher> & Friends");
  assert.deepEqual(await ask("status", web), { kind: "private" });
  assert.deepEqual(await ask("share", web), { kind: "refused", problem: "empty" });
  pass("a new project is private, and an empty project cannot be shared");

  await page(web, `<!doctype html><title>Stars</title><p>key: sk-ant-api03-${"a1B2c3D4e5".repeat(4)}</p>`);
  assert.deepEqual(await ask("share", web), { kind: "refused", problem: "secret" });
  const hidden = Buffer.from(`const key = "sk-ant-api03-${"a1B2c3D4e5".repeat(4)}";`).toString("base64");
  await page(web, `<!doctype html><title>Stars</title><script src="data:text/javascript;base64,${hidden}"></script>`);
  assert.deepEqual(await ask("share", web), { kind: "refused", problem: "secret" });
  await page(web, `<!doctype html><title>Stars</title><p>${"x".repeat(HOSTED_SITE_UPLOAD_LIMITS.totalBytes)}</p>`);
  assert.deepEqual(await ask("share", web), { kind: "refused", problem: "large" });
  await page(web, "<!doctype html><title>Stars</title><p>First game</p>");
  signedIn = false;
  assert.deepEqual(await ask("share", web), { kind: "refused", problem: "signIn" });
  signedIn = true;
  assert.deepEqual(await ask("status", web), { kind: "private" });
  pass("a game with a key, a game that is too large and a signed-out computer are refused");

  const first = sharedLink(await ask("share", web));
  assert.equal(first.current, true);
  assert.ok(first.expiresAt > now + 29 * 86_400_000);
  const opened = await openLink(first.url);
  assert.equal(opened.status, 200);
  assert.ok(opened.text.includes("First game"));
  pass("a shared web game opens from its link without a sign-in");

  await page(web, "<!doctype html><title>Stars</title><p>Second game</p>");
  assert.equal(sharedLink(await ask("status", web)).current, false);
  assert.ok((await openLink(first.url)).text.includes("First game"));
  const second = sharedLink(await ask("share", web));
  assert.equal(second.url, first.url);
  assert.equal(sharedLink(await ask("status", web)).current, true);
  let latest = await openLink(first.url);
  for (const end = Date.now() + 30_000; !latest.text.includes("Second game") && Date.now() < end; ) {
    await Effect.runPromise(Effect.sleep("1 second"));
    latest = await openLink(first.url);
  }
  assert.ok(latest.text.includes("Second game"));
  pass("friends keep the old version until an update, and the update keeps the same link");

  const fillers: Game[] = [];
  while (fillers.length < HOSTED_SITE_UNLINKED_LIMIT - 1) {
    const filler = await createGame(`Filler ${fillers.length + 1}`);
    await page(filler, "<!doctype html><title>Filler</title><p>Filler game</p>");
    sharedLink(await ask("share", filler));
    fillers.push(filler);
  }

  const other = await createGame("Second project");
  await page(other, "<!doctype html><title>Other</title><p>Other game</p>");
  assert.deepEqual(await ask("share", other), { kind: "refused", problem: "limit" });
  assert.deepEqual(await ask("status", other), { kind: "private" });
  for (const filler of fillers) assert.deepEqual(await ask("stop", filler), { kind: "private" });
  pass("the free limit gives a clear answer and changes nothing");

  await runCauseEffect(sharing.stop());
  ({ store, sharing } = await openSharing());
  assert.equal(sharedLink(await ask("status", web)).url, first.url);
  pass("the link stays after a restart");

  accountToken = otherToken;
  assert.deepEqual(await ask("stop", web), { kind: "refused", problem: "failed" });
  await page(web, "<!doctype html><title>Stars</title><p>Third game</p>");
  assert.deepEqual(await ask("share", web), { kind: "refused", problem: "failed" });
  assert.equal(sharedLink(await ask("status", web)).url, first.url);
  assert.equal((await openLink(first.url)).status, 200);
  accountToken = token;
  pass("a second account cannot lose the link that the first account made");

  assert.deepEqual(await ask("stop", web), { kind: "private" });
  assert.deepEqual(await ask("status", web), { kind: "private" });
  let gone = await openLink(first.url);
  for (const end = Date.now() + 30_000; gone.status === 200 && Date.now() < end; ) {
    await Effect.runPromise(Effect.sleep("1 second"));
    gone = await openLink(first.url);
  }
  assert.ok(gone.status === 404 || gone.status === 410, String(gone.status));
  assert.ok(!gone.text.includes("Second game"));
  assert.deepEqual(await ask("stop", web), { kind: "private" });
  pass("a stopped game does not open any more, and a second stop is safe");

  const removed = sharedLink(await ask("share", other));
  signedIn = false;
  await runCauseEffect(sharing.removeAgent(other.id));
  assert.equal(store.pendingDeletes().length, 1);
  await runCauseEffect(sharing.stop());
  ({ store, sharing } = await openSharing());
  assert.equal(store.pendingDeletes().length, 1);
  signedIn = true;
  accountToken = otherToken;
  sharing.resumeDeletes();
  await runCauseEffect(sharing.stop());
  assert.equal(store.pendingDeletes().length, 1);
  accountToken = token;
  ({ store, sharing } = await openSharing());
  sharing.resumeDeletes();
  await runCauseEffect(sharing.stop());
  assert.deepEqual(store.pendingDeletes(), []);
  assert.notEqual((await openLink(removed.url)).status, 200);
  ({ store, sharing } = await openSharing());
  pass("a deleted project removes its shared game, also after a sign-out and a restart");

  const copied = await createGame("Copied computer");
  await page(copied, "<!doctype html><title>Copied</title><p>Old server game</p>");
  const oldServer = sharedLink(await ask("share", copied));
  const waiting = await createGame("Waiting delete");
  await page(waiting, "<!doctype html><title>Waiting</title><p>Waiting game</p>");
  sharedLink(await ask("share", waiting));
  signedIn = false;
  await runCauseEffect(sharing.removeAgent(waiting.id));
  assert.equal(store.pendingDeletes().length, 1);
  signedIn = true;
  await runCauseEffect(sharing.forgetShares());
  assert.deepEqual(await ask("status", copied), { kind: "private" });
  assert.deepEqual(store.pendingDeletes(), []);
  await runCauseEffect(sharing.stop());
  ({ store, sharing } = await openSharing());
  assert.deepEqual(await ask("status", copied), { kind: "private" });
  assert.equal((await openLink(oldServer.url)).status, 200);
  const newServer = sharedLink(await ask("share", copied));
  assert.notEqual(newServer.url, oldServer.url);
  assert.deepEqual(await ask("stop", copied), { kind: "private" });
  assert.equal((await openLink(oldServer.url)).status, 200);
  pass("a new server forgets the links of the old server and does not delete them");

  if (godotGame) {
    const godot = await createGame("Duck <Hop>");
    await cp(resolve(godotGame), godot.workspacePath, { recursive: true });
    await writeFile(join(godot.workspacePath, "extra.gd"), `var key = "sk-ant-api03-${"a1B2c3D4e5".repeat(4)}"\n`);
    assert.deepEqual(await ask("share", godot), { kind: "refused", problem: "secret" });
    await writeFile(join(godot.workspacePath, "extra.gd"), "var speed = 2\n");
    assert.deepEqual(await ask("share", godot), { kind: "refused", problem: "failed" });
    await rm(join(godot.workspacePath, "extra.gd"));
    for (const name of ["extra.scn", "extra.res"]) {
      const text = Buffer.from(`sk-ant-api03-${"a1B2c3D4e5".repeat(4)}\0`);
      await writeFile(
        join(godot.workspacePath, name),
        Buffer.concat([
          Buffer.from("RSRC"),
          Buffer.from([0, 0xff, 0xfe, 0x80]),
          Buffer.from([text.length, 0, 0, 0]),
          text,
        ]),
      );
      assert.deepEqual(await ask("share", godot), { kind: "refused", problem: "secret" });
      await rm(join(godot.workspacePath, name));
    }
    const builtPage = await readFile(join(godot.workspacePath, "index.html"), "utf8");
    const pageKey = `<script>const key = "sk-ant-api03-${"a1B2c3D4e5".repeat(4)}"</script></body>`;
    await writeFile(join(godot.workspacePath, "index.html"), builtPage.replace("</body>", pageKey));
    assert.deepEqual(await ask("share", godot), { kind: "refused", problem: "secret" });
    await writeFile(join(godot.workspacePath, "index.html"), builtPage);
    const link = sharedLink(await ask("share", godot));
    const browser = await chromium.launch(executablePath ? { executablePath } : { channel: "chrome" });
    try {
      const tab = await browser.newPage({ viewport: { width: 1100, height: 700 } });
      const problems: string[] = [];
      tab.on("console", (message) => {
        if (message.type() === "error") problems.push(message.text());
      });
      tab.on("pageerror", (error) => problems.push(error.message));
      const requested: string[] = [];
      tab.on("request", (request) => requested.push(request.url()));
      await tab.goto(localAddress(link.url));
      assert.equal(await tab.title(), "Duck <Hop>");
      try {
        await tab.locator("canvas").waitFor({ timeout: 25_000 });
        await tab.locator("#game-loading").waitFor({ state: "hidden", timeout: 25_000 });
      } catch {
        await tab.screenshot({ path: join(out, "shared-godot-game-failed.png") });
        assert.fail(JSON.stringify({ problems, requested, text: await tab.locator("body").innerText() }));
      }
      await tab.screenshot({ path: join(out, "shared-godot-game.png") });
      const canvas = tab.locator("canvas");
      const before = await canvas.screenshot();
      await canvas.click();
      await tab.keyboard.press("Space");
      await expectChange(canvas, before);
      const own = new URL(localAddress(link.url)).origin;
      assert.deepEqual(
        requested.filter((url) => !url.startsWith(own) && !url.startsWith("blob:") && !url.startsWith("data:")),
        [],
      );
      assert.deepEqual(problems, []);
    } finally {
      await browser.close();
    }
    assert.deepEqual(await ask("stop", godot), { kind: "private" });
    pass("a shared Godot game plays in Chrome with the hosted engine");
  }

  assert.deepEqual(await readdir(folder), []);
  pass("no copy of a shared game stays in the temporary folder");
  report.passed = true;
} finally {
  await runCauseEffect(sharing.stop());
  database.close();
  const ids = `(${quote(userId)}, ${quote(otherUserId)})`;
  d1(
    `DELETE FROM site_hostname_reservations WHERE hostname IN (SELECT hostname FROM hosted_sites WHERE user_id IN ${ids})`,
    `DELETE FROM site_deployments WHERE user_id IN ${ids}`,
    `DELETE FROM hosted_sites WHERE user_id IN ${ids}`,
    `DELETE FROM site_creation_events WHERE user_id IN ${ids}`,
    `DELETE FROM auth_sessions WHERE user_id IN ${ids}`,
    `DELETE FROM users WHERE id IN ${ids}`,
  );
  await rm(root, { recursive: true, force: true });
  await writeFile(join(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
}
process.stdout.write(`Report: ${join(out, "report.json")}\n`);
process.exit(0);
