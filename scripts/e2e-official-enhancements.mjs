// Run from a built worktree with the Pie 0.14.1 baseline available locally.
import assert from "node:assert/strict";
import { execFileSync, fork } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { Host, resolveHostBinary } from "./e2e/host.mjs";
import { startStubModel } from "../apps/desktop/test/e2e/plugin-ui-slots/stub-model.mjs";

register(new URL("../apps/desktop/test/helpers/ts-import-hooks.mjs", import.meta.url));
const { PluginRuntime } = await import("../apps/desktop/electron/main/plugin-runtime.ts");
const { createPluginCompletion } = await import("../apps/desktop/electron/main/plugin-agent-complete.ts");
const { createPluginModelContext } = await import("../apps/desktop/electron/main/runtime/plugin-model-context.ts");
const { withPluginModelContext } = await import("../packages/agent-runtime/src/plugin-model-context.ts");
const { completeOneShot } = await import("../packages/agent-runtime/dist/one-shot-complete.js");
const id = "pi.official-enhancements";
const bundle = "apps/desktop/resources/plugins";
const base = "91de8ee309fd13025dd473051ea2ebbc69d948f0";

async function extractPreviousBundle(root) {
  const tree = base + ":" + bundle + "/" + id;
  const git = (...args) => execFileSync("git", args, { maxBuffer: 8 * 1024 * 1024 });
  for (const name of git("ls-tree", "-r", "--name-only", tree).toString().trim().split("\n")) {
    const path = join(root, id, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, git("show", base + ":" + bundle + "/" + id + "/" + name));
  }
}

function spawnProcess({ entry }) {
  const child = fork(entry, [], { execArgv: [], stdio: ["ignore", "inherit", "inherit", "ipc"] });
  return {
    postMessage: (message) => { if (child.connected) child.send(message); },
    onMessage: (handler) => child.on("message", handler),
    onExit: (handler) => child.on("exit", (code) => handler(code ?? 0)),
    kill: () => child.kill(),
  };
}

for (const version of ["0.14.1", "0.15.0", "0.15.1"]) {
  test("retain installed Official Enhancements " + version + " across upgrade and restart", async (t) => {
    const root = await mkdtemp(join(tmpdir(), "pie-installed-"));
    const data = join(root, "data");
    const previous = join(root, "previous");
    const pkg = join(root, "package");
    const installed = join(data, "plugins/installed", id);
    const originalData = process.env.PI_DESKTOP_DATA_DIR;
    process.env.PI_DESKTOP_DATA_DIR = data;
    t.after(async () => {
      if (originalData === undefined) delete process.env.PI_DESKTOP_DATA_DIR;
      else process.env.PI_DESKTOP_DATA_DIR = originalData;
      if (!process.env.E2E_KEEP_ARTIFACTS) await rm(root, { recursive: true, force: true });
    });

    await extractPreviousBundle(previous);
    await cp(join(version === "0.14.1" ? previous : bundle, id), pkg, { recursive: true });
    const manifestPath = join(pkg, "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    // Only the newer fixture uses a synthetic version of the reviewed package.
    if (version === "0.15.1") await writeFile(manifestPath, JSON.stringify({ ...manifest, version }));
    else assert.equal(manifest.version, version);
    const revoked = ["session.autoTitle"];
    if (version !== "0.14.1") revoked.push("agent.modelContext");
    const settings = { titlePrompt: "installed " + version, titleModelKey: "b/model", titlesEnabled: true };
    const memory = { enabled: true, aiWriteEnabled: false, compactionModelKey: "a/model" };
    const retained = manifest.permissions.filter((permission) => !revoked.includes(permission)).sort();

    for (const stage of ["install", "upgrade", "restart"]) {
      const first = stage === "install";
      const host = new Host(resolveHostBinary(), data, { env: {
        HOME: root, PI_DESKTOP_DISABLE_PLUGIN_MARKET: "1",
        PI_DESKTOP_BUILTIN_PLUGINS_DIR: first ? previous : resolve(bundle),
      } });
      const runtime = new PluginRuntime({
        hostEntry: resolve("apps/desktop/electron/main/plugin-host-process.mjs"),
        spawnProcess(options) {
          assert.equal(options.pluginPath, installed);
          return spawnProcess(options);
        },
        isPluginActiveInProject: () => true,
        getActiveSession: () => null,
        listModels: async () => [],
      });
      const invoke = (channel, payload) => runtime.invokePanelBridge(id, channel, payload);
      try {
        await host.start();
        if (first) {
          await host.call("plugins.installFromPath", { path: pkg, enable: true, grantedPermissions: manifest.permissions });
          await host.call("plugins.setScope", { id, mode: "projects", projects: [root] });
        }
        const row = (await host.call("plugins.list")).plugins.find((item) => item.id === id);
        t.diagnostic([stage, row.source, row.version, row.path, "alternate=" + row.alternateVersion].join(" "));
        assert.equal(row.source, "installed");
        assert.equal(row.path, installed);
        assert.equal(row.version, version);
        assert.equal(row.enabled, true);
        assert.deepEqual(row.scope, { mode: "projects", projects: [root] });
        assert.deepEqual([...row.permissions].sort(), first ? [...manifest.permissions].sort() : retained);
        if (!first) assert.equal(row.alternateVersion, "0.15.0");
        const loaded = await runtime.loadFromPath(row.path, row.permissions);
        assert.equal(loaded.version, version);
        if (first) {
          assert.ok((await invoke("enhancements.saveSettings", settings)).ok);
          await invoke("memory.settings", { partial: memory });
          await host.call("plugins.revokePermissions", { id, permissions: revoked });
        } else {
          assert.deepEqual(runtime.modelContextProviders(() => true), []);
          const restored = (await invoke("enhancements.panelState")).settings;
          const state = (await invoke("memory.state")).settings;
          for (const [key, value] of Object.entries(settings)) assert.equal(restored[key], value);
          for (const [key, value] of Object.entries(memory)) assert.equal(state[key], value);
          t.diagnostic(stage + " settings restored, still denied " + revoked.join(", "));
        }
      } finally {
        await runtime.unload(id);
        await host.stop();
      }
    }
  });
}

test("upgrade the bundled plugin and trace outgoing model requests", { timeout: 125_000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pie-enhancements-"));
  const data = join(root, "data");
  const previous = join(root, "previous");
  process.env.PI_DESKTOP_DATA_DIR = data;
  const received = [];
  const providers = new Map();
  const servers = [];
  let host;
  let runtime;
  t.after(async () => {
    await runtime?.unload(id);
    await host?.stop();
    for (const server of servers) await server.close();
    await rm(root, { recursive: true, force: true });
  });
  await extractPreviousBundle(previous);
  for (const name of ["a", "b"]) {
    const server = await startStubModel(({ messages, model }) => {
      const system = messages.find((m) => m.role === "system")?.content ?? "";
      const user = messages.find((m) => m.role === "user")?.content;
      const content = JSON.stringify(user);
      const marker = content.includes("private-marker");
      const overview = content.includes("plugin-context") && marker;
      const action = system.includes("Compact one level") ? "compact"
        : system.includes("distinct single-line") ? "suggest"
        : system.includes("title-fixture") ? "title"
        : system.includes("rewrite-fixture") ? "rewrite"
        : system.includes("single word") ? "probe" : "turn";
      received.push({ name, action, overview, marker, model });
      t.diagnostic(action + " 127.0.0.1:" + server.port + " model=" + model + " overview=" + overview + " marker=" + marker);
      if (action === "compact") {
        const { entries } = JSON.parse(user);
        return { text: JSON.stringify({ memories: [{
          sources: entries.map((e) => e.source), content: entries.map((e) => e.content).join("\n\n"),
        }] }) };
      }
      return { text: { title: "Generated title", suggest: '["Follow up","Review"]', rewrite: "Rewritten" }[action] ?? "ok" };
    });
    servers.push(server);
    providers.set(name, {
      id: name, name, modelId: "model", apiStyle: "chat_completions", authKind: "none", apiKey: "",
      baseUrl: "http://127.0.0.1:" + server.port + "/v1", supportsReasoning: false, supportedThinkingLevels: ["off"],
    });
  }
  const complete = createPluginCompletion({
    getHost: () => ({ call: async () => ({}) }),
    resolveAgentRuntimeLaunch: async (_, __, ___, { providerId, modelId, intranetOnly }) => {
      assert.equal(intranetOnly, true);
      return { providerId, modelId, sidecarParams: { provider: providers.get(providerId), thinkingLevel: "off" } };
    },
  });
  const sessionId = "session";
  const title = Promise.withResolvers();
  const suggestions = Promise.withResolvers();
  runtime = new PluginRuntime({
    spawnProcess, hostEntry: resolve("apps/desktop/electron/main/plugin-host-process.mjs"),
    isPluginActiveInProject: () => true,
    getActiveSession: () => ({ sessionId, modelKey: "a/model" }),
    listModels: async () => [...providers.keys()].map((key) => ({ key: key + "/model" })),
    complete,
    session: {
      getAutoTitleContext: async () => ({ expectedTitle: "Draft", userPrompt: "Hello", assistantReply: "Hi" }),
      setAutoTitle: async (_, request) => { title.resolve(request.title); return { updated: true }; },
      listMessages: async () => ({ items: [{ role: "assistant", content: "Ready" }] }),
    },
    getComposerSuggestionTarget: async () => "target",
    suggestComposerCandidates: async (_, offer) => { suggestions.resolve(offer.candidates); return { shown: true }; },
  });
  const restart = async (directory, version) => {
    await host?.stop();
    host = new Host(resolveHostBinary(), data, { env: {
      HOME: root, PI_DESKTOP_BUILTIN_PLUGINS_DIR: directory, PI_DESKTOP_DISABLE_PLUGIN_MARKET: "1",
    } });
    await host.start();
    const plugin = (await host.call("plugins.list")).plugins.find((item) => item.id === id);
    assert.equal(plugin.version, version);
    assert.equal(plugin.source, "builtin");
    assert.equal(plugin.path, join(directory, id));
    await runtime.loadFromPath(plugin.path, plugin.permissions);
    return plugin;
  };
  const invoke = (channel, payload) => runtime.invokePanelBridge(id, channel, payload);
  const settings = {
    titlesEnabled: true, titlePrompt: "title-fixture", titleModelKey: "a/model",
    predictionsEnabled: true, suggestionCount: 2, predictionModelKey: "b/model",
    promptEnhancementEnabled: true, enhancementPrompt: "rewrite-fixture", enhancementModelKey: "b/model",
  };
  await restart(previous, "0.14.1");
  assert.ok((await invoke("enhancements.saveSettings", settings)).ok);
  await invoke("memory.settings", { partial: {
    enabled: true, aiWriteEnabled: false, compactionModelKey: "a/model", limits: { userEntries: 5 },
  } });
  const save = (content) => invoke("memory.save", { context: { projectKey: null }, scope: "user", content });
  assert.ok((await save("private-marker")).ok);
  await runtime.unload(id);
  await host.call("plugins.revokePermissions", { id, permissions: ["session.autoTitle"] });
  const upgraded = await restart(resolve(bundle), "0.15.0");
  assert.ok(!upgraded.permissions.includes("agent.modelContext"));
  assert.ok(!upgraded.permissions.includes("session.autoTitle"));
  assert.deepEqual(runtime.modelContextProviders(() => true), []);
  const restored = (await invoke("enhancements.panelState")).settings;
  for (const [key, value] of Object.entries(settings)) assert.equal(restored[key], value);
  assert.equal((await invoke("memory.state")).settings.aiWriteEnabled, false);
  const permission = async (method, permissions = ["agent.modelContext"]) => {
    await runtime.unload(id);
    const { plugin } = await host.call("plugins." + method + "Permissions", { id, permissions });
    await runtime.loadFromPath(plugin.path, plugin.permissions);
  };
  await permission("grant", ["agent.modelContext", "session.autoTitle"]);
  await runtime.unload(id);
  assert.ok((await restart(resolve(bundle), "0.15.0")).permissions.includes("agent.modelContext"));
  runtime.broadcastEvent("session:turnEnded", [{ sessionId, turnId: "first", reason: "completed" }]);
  assert.equal(await title.promise, "Generated title");
  assert.deepEqual(await suggestions.promise, ["Follow up", "Review"]);
  const transform = () => runtime.runComposerTransform({ pluginId: id, id: "enhance", text: "Draft" });
  assert.equal(await transform(), "Rewritten");
  assert.equal((await invoke("enhancements.testModel")).text, "ok");
  await invoke("memory.settings", { partial: { aiWriteEnabled: true } });
  for (let i = 0; i < 4; i++) assert.ok((await save("Fact " + i)).ok);
  await invoke("memory.settings", { partial: { compactionModelKey: "removed/model" } });
  assert.equal((await save("Another fact")).code, "MEMORY_COMPACTION_FAILED");
  assert.equal(received.length, 4);
  await invoke("memory.settings", { partial: { compactionModelKey: "a/model" } });
  assert.equal((await save("Another fact")).compressed, true);
  assert.deepEqual(received.map((r) => r.name + "/" + r.action).sort(),
    ["a/compact", "a/title", "b/probe", "b/rewrite", "b/suggest"]);
  assert.ok(received.every((r) => r.model === "model" && r.marker === (r.action === "compact") && !r.overview));

  const context = createPluginModelContext({
    isDispatchable: () => true, projectFor: () => null, inProject: () => true,
    projectId: async () => undefined, providers: (filter) => runtime.modelContextProviders(filter),
  });
  const send = async (turnId, name, expected) => {
    const entries = await context.read({ sessionId, turnId, modelKey: name + "/model" });
    const messages = withPluginModelContext([{ role: "user", content: "Continue", timestamp: 1 }], entries);
    await completeOneShot(providers.get(name), { messages }, "off", { intranetOnly: true });
    assert.deepEqual(received.at(-1), { name, action: "turn", overview: expected, marker: expected, model: "model" });
  };
  await send("switch", "a", true);
  await send("switch", "a", true);
  await send("switch", "b", false);
  await send("switch", "a", false);
  await send("revoke", "a", true);
  await permission("revoke");
  await send("revoke", "a", false);
  await permission("grant");
  await send("revoke", "a", false);
  await send("recall", "a", true);
  await invoke("memory.settings", { partial: { aiReadEnabled: false } });
  await send("recall", "a", false);

  const before = received.length;
  await invoke("enhancements.saveSettings", { enhancementModelKey: "removed/model" });
  await assert.rejects(transform(), { code: "ENHANCEMENT_NO_MODEL" });
  await invoke("enhancements.saveSettings", { enhancementModelKey: "b/model" });
  await servers.pop().close();
  const failure = await invoke("enhancements.testModel");
  assert.equal(failure.code, "ENHANCEMENT_NO_MODEL", JSON.stringify(failure));
  assert.match(failure.message, /intranet model|内网模型/);
  assert.equal(received.length, before);
  t.diagnostic("Missing pin and refused connection produced no fallback delivery. " + failure.message);
});
