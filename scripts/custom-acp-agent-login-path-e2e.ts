import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { redactText } from "@openbot/logging";
import { Effect } from "effect";
import lockValue from "../native-runtime.lock.json";
import type { resolveAgentCommand } from "../src/backend/acp-agent-command";
import { runInLoginShell } from "../src/backend/cli";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { decodeModelListResponse } from "../src/backend/protocol";
import { requireProviderDriver } from "../src/backend/provider-drivers";
import { createCustomAgentChanges, resolveCustomAgentCommand } from "../src/main/custom-agent-changes";
import { CustomAgentStore } from "../src/main/custom-agent-store";
import { ProviderRuntimeManager, runtimeTarget } from "../src/main/provider-runtime-manager";
import { antigravityAssetName, antigravityReleaseUrl } from "../src/main/provider-runtime-releases";
import { parseAgentRuntimeLock } from "./agent-runtime-lock";
import { prepareLoginShell, stopClients, xorCipher } from "./provider-fakes/host";

const interpreter = "openbot-login-path-node";
const sandbox = await mkdtemp(join(tmpdir(), "openbot-login-path-e2e-"));
const result: { passed: boolean; check?: unknown; models?: unknown; managedPath?: unknown; error?: string } = {
  passed: false,
};

function agentSource(program: string, version = "1.0.0") {
  const support = resolve(import.meta.dirname, "provider-fakes/acp-agent.ts");
  return `#!${program}
import { serveFakeAcpAgent } from ${JSON.stringify(support)};
if (process.argv.includes("--version")) {
  console.log(${JSON.stringify(version)});
  process.exit(0);
}
serveFakeAcpAgent({
  initialize(request, peer) {
    const agentInfo = { name: "fake", version: ${JSON.stringify(version)} };
    peer.reply(request, { agentInfo, protocolVersion: 1, agentCapabilities: {} });
  },
  "session/new"(request, peer) {
    const availableModels = [{ name: "Fast", modelId: "fast" }];
    peer.reply(request, { sessionId: "s-1", models: { currentModelId: "fast", availableModels } });
  }
});
`;
}

async function installAgent() {
  const home = join(sandbox, "home");
  const bin = join(home, "tools");
  await mkdir(bin, { recursive: true });
  const executable = join(bin, interpreter);
  await symlink(process.execPath, executable);
  const environment = `export PATH=${JSON.stringify(bin)}:"$PATH"\n`;
  await prepareLoginShell(home, environment, process.env.LOGIN_PATH_CONTROL ? bin : undefined);

  const found = await runCauseEffect(runInLoginShell(`command -v ${interpreter}`));
  assert.ok(found.trim().endsWith(`/tools/${interpreter}`), "Precondition: the login shell finds the interpreter.");
  const command = join(sandbox, "fake-acp-agent");
  await writeFile(command, agentSource(`/usr/bin/env ${interpreter}`), { mode: 0o755 });
  return { command, args: [], env: [] };
}

interface AgentSettings {
  command: string;
  args: string[];
  env: { name: string; value: string }[];
}

async function startAgent(settings: AgentSettings, resolveCommand?: typeof resolveAgentCommand) {
  const store = new CustomAgentStore({
    cipher: xorCipher,
    path: join(sandbox, "custom-agents.json"),
    ...(resolveCommand ? { resolve: (command) => resolveCommand(command).pipe(Effect.orElseSucceed(() => null)) } : {}),
  });
  await runCauseEffect(store.load());
  await runCauseEffect(store.save({ ...settings, id: "alpha", name: "Alpha", usagePrompt: null }));
  const unused = () => Effect.die(new Error("Check agent changes no agent."));
  const changes = createCustomAgentChanges({
    service: {
      saveCustomAgent: unused,
      removeCustomAgent: unused,
      reloadCustomAgents: unused,
      customAgentUsage: unused,
    },
    customAgents: store,
    ...(resolveCommand ? { resolve: resolveCommand } : {}),
  });
  const check = await runCauseEffect(changes.check(settings));
  assert.equal(check.agentName, "fake", "Check agent starts the agent.");

  const driver = requireProviderDriver("acp");
  const cli = await runCauseEffect(driver.resolveCli());
  const client = driver.createClient(
    cli,
    20_000,
    {
      customAgents: () => store.configs(),
      customProviders: () => [],
      apiKey: () => null,
      mcpServers: () => [],
      ...(resolveCommand ? { resolveCustomAgentCommand: resolveCommand } : {}),
    },
    undefined,
  );
  try {
    client.start();
    const models = await runCauseEffect(client.request("model/list", {}, (response) => response));
    const { data } = decodeModelListResponse(models);
    assert.ok(
      data.some(({ model }) => model === "alpha/fast"),
      "The agent lists its model.",
    );
    const [listed] = await runCauseEffect(store.list());
    return { check, models, listed };
  } finally {
    await stopClients([client]);
  }
}

async function verifyLoginPath() {
  const { check, models } = await startAgent(await installAgent());
  result.check = check;
  result.models = models;
}

async function verifyManagedPath() {
  const target = runtimeTarget(process.platform, process.arch);
  assert.ok(target, "This platform has a managed Antigravity.");
  const lock = parseAgentRuntimeLock(structuredClone(lockValue));
  const artifact = lock.antigravity.artifacts[target];
  const source = agentSource(process.execPath, lock.antigravity.version);
  artifact.files = { [`bin/${artifact.executable}`]: createHash("sha256").update(source).digest("hex") };
  const updateStarted = Promise.withResolvers<void>();
  const manager = new ProviderRuntimeManager({
    root: join(sandbox, "provider-runtimes"),
    lock,
    isProviderOn: (provider) => provider === "antigravity",
    availableDiskBytes: async () => Number.MAX_SAFE_INTEGER,
    fetchImpl: async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === antigravityReleaseUrl("99.0.0", target)) {
        updateStarted.resolve();
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("Stopped.", "AbortError")));
        });
      }
      if (!url.endsWith("/antigravity-cli/releases/latest")) throw new TypeError("fetch failed");
      const asset = { name: antigravityAssetName(target), size: 1024, digest: `sha256:${"0".repeat(64)}` };
      return Response.json({ tag_name: "99.0.0", assets: [asset] });
    },
  });
  try {
    const installed = manager.executablePath("antigravity");
    assert.ok(installed);
    await mkdir(dirname(installed), { recursive: true });
    await writeFile(installed, source, { mode: 0o755 });
    await runCauseEffect(manager.initialize());
    assert.equal(manager.getStatus().providers.antigravity.phase, "ready", "Precondition: the new version is ready.");

    const resolveCommand = resolveCustomAgentCommand((command) => manager.installedExecutableFor(command));
    const removedVersion = join(dirname(dirname(dirname(installed))), "0.0.1");
    const removed = join(removedVersion, "bin", basename(installed));
    const { check, listed } = await startAgent({ command: removed, args: [], env: [] }, resolveCommand);
    assert.equal(check.version, lock.antigravity.version, "Check agent starts the installed version.");
    assert.equal(listed?.command, removed, "The saved command does not change.");
    assert.equal(listed?.resolvedCommand, installed, "The list finds the installed version.");

    const find = (command: string) => runCauseEffect(resolveCommand(command));
    const fromHome = `~/${relative(sandbox, removed)}`;
    assert.equal(
      await runCauseEffect(resolveCommand(fromHome, { home: sandbox })),
      installed,
      "A path from the home folder also works.",
    );
    for (const name of ["agy_acp_server.par", "agy_acp_server.exe", "other"])
      assert.equal(await find(join(removedVersion, "bin", name)), null, `Another program (${name}) stays missing.`);
    assert.equal(await find(join(sandbox, "0.0.1", "bin", basename(installed))), null, "Another folder stays missing.");

    manager.startUpdateChecks();
    await runCauseEffect(manager.checkForUpdates());
    await runCauseEffect(manager.download("antigravity"));
    await updateStarted.promise;
    const updating = manager.getStatus().providers.antigravity.phase;
    assert.equal(updating, "downloading", "Precondition: an update downloads.");
    assert.equal(await find(removed), installed, "The installed version also runs while an update downloads.");
    result.managedPath = { version: check.version, updating };
  } finally {
    await runCauseEffect(manager.stop());
  }
}

try {
  await verifyLoginPath();
  await verifyManagedPath();
  result.passed = true;
} catch (failure) {
  result.error = redactText(failure instanceof Error ? failure.message : String(failure)).replaceAll(
    sandbox,
    "[private-root]",
  );
} finally {
  await rm(sandbox, { recursive: true, force: true });
}
const directory = resolve(import.meta.dirname, "../.openbot-build/custom-acp-agent-login-path-e2e");
await mkdir(directory, { recursive: true });
const json = JSON.stringify(result, null, 2).concat("\n");
await writeFile(join(directory, "report.json"), json);
process.stdout.write(json);
process.exit(result.passed ? 0 : 1);
