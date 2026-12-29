import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));

const id = "pi.official-enhancements";
const pluginDir = fileURLToPath(new URL(`../resources/plugins/${id}/`, import.meta.url));
const hostEntry = fileURLToPath(new URL("../electron/main/plugin-host-process.mjs", import.meta.url));

function spawnProcess({ entry }) {
  const child = fork(entry, [], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
  return {
    postMessage: (message) => { if (child.connected) child.send(message); },
    onMessage: (handler) => child.on("message", handler),
    onExit: (handler) => child.on("exit", (code) => handler(code ?? 0)),
    kill: () => child.kill(),
  };
}

test("bundled Enhancements makes no model request until each capability is enabled", { timeout: 20_000 }, async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "pi-enhancements-"));
  const previousData = process.env.PI_DESKTOP_DATA_DIR;
  process.env.PI_DESKTOP_DATA_DIR = dataDir;
  const { PluginRuntime } = await import("../electron/main/plugin-runtime.ts");
  const manifest = JSON.parse(await readFile(join(pluginDir, "manifest.json"), "utf8"));
  const { promise: titleWritten, resolve: receiveTitle } = Promise.withResolvers();
  const offered = Promise.withResolvers();
  const completions = [];
  const contextReads = [];
  const transcriptReads = [];
  const suggestions = [];
  const runtime = new PluginRuntime({
    hostEntry,
    spawnProcess,
    getActiveSession: () => ({ sessionId: "session-1", modelKey: "fixture/model" }),
    isPluginActiveInProject: (pluginId) => pluginId === id,
    getComposerSuggestionTarget: async () => "session-1-target",
    suggestComposerCandidates: async (_, offer) => {
      offered.resolve(offer);
      return { shown: true };
    },
    suggestComposer: async (offer) => { suggestions.push(offer); return { shown: true }; },
    listModels: async () => [{ key: "fixture/model", isDefault: true }],
    complete: async (request) => {
      completions.push(request);
      if (request.system?.includes("distinct single-line strings")) return { text: '["Run tests","Check logs"]' };
      if (request.system?.includes("Compact one level")) {
        const payload = JSON.parse(request.messages[0].content);
        assert.equal(payload.entries.length, 5);
        assert.equal(payload.pendingWrite.content, "Keep this text verbatim.");
        return { text: JSON.stringify({ memories: [{
          sources: [1, 2, 3, 4, 5],
          content: payload.entries.map((entry) => entry.content).join("\n\n"),
        }] }) };
      }
      return { text: completions.length === 1 ? "New generated title" : "Improved draft" };
    },
    session: {
      getAutoTitleContext: async (_id, { sessionId }) => {
        contextReads.push(sessionId);
        return sessionId === "session-1"
          ? { expectedTitle: "First draft", userPrompt: "Review this draft", assistantReply: "Reviewed the draft" }
          : null;
      },
      setAutoTitle: async (pluginId, request) => {
        receiveTitle({ pluginId, ...request });
        return { updated: true };
      },
      listMessages: async (...args) => { transcriptReads.push(args); return { items: [{ role: "assistant", content: "Draft ready" }] }; },
    },
  });
  t.after(async () => {
    try { await runtime.unload(id); }
    finally {
      if (previousData === undefined) delete process.env.PI_DESKTOP_DATA_DIR;
      else process.env.PI_DESKTOP_DATA_DIR = previousData;
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  assert.equal(manifest.id, id);
  assert.equal(manifest.enabledByDefault, true);
  const load = (grants = manifest.permissions) => runtime.loadFromPath(pluginDir, grants);
  const invoke = (channel, payload) => runtime.invokePanelBridge(id, channel, payload);
  const turn = (sessionId, turnId) => runtime.broadcastEvent("session:turnEnded", [{ sessionId, turnId, reason: "completed" }]);
  const transform = () => runtime.runComposerTransform({ pluginId: id, id: "enhance", text: "Review draft" });
  // Start with the recorded 0.14.1 grants. An upgrade must not infer consent.
  await load(manifest.permissions.filter((permission) => permission !== "agent.modelContext"));
  const { settings } = await invoke("enhancements.panelState");
  assert.equal(settings.titlesEnabled, false);
  assert.equal(settings.predictionsEnabled, false);
  assert.equal(settings.promptEnhancementEnabled, false);
  const memoryState = await invoke("memory.state");
  assert.equal(memoryState.ok, true, JSON.stringify(memoryState));
  assert.equal(memoryState.settings.enabled, false);
  await assert.rejects(readFile(join(dataDir, "plugins", "data", id, "memory-policy.json"), "utf8"), { code: "ENOENT" });
  const findMemory = () => runtime.getTools().find((tool) => tool.pluginId === id && tool.name === "memory");
  assert.equal(findMemory(), undefined);
  await assert.rejects(transform(), { code: "ENHANCEMENT_DISABLED" });
  assert.equal((await invoke("enhancements.testModel")).code, "ENHANCEMENT_DISABLED");
  turn("session-1", "turn-1");
  assert.deepEqual(completions, []);
  assert.deepEqual(contextReads, []);

  const titlesSaved = await invoke("enhancements.saveSettings", { titlesEnabled: true });
  assert.equal(titlesSaved.ok, true, JSON.stringify(titlesSaved));
  turn("session-1", "turn-2");
  assert.deepEqual(await titleWritten, {
    pluginId: id, sessionId: "session-1", expectedTitle: "First draft", title: "New generated title",
  });
  assert.match(completions[0].messages[0].content, /Review this draft[\s\S]*Reviewed the draft/);
  assert.equal(completions[0].includeSessionContext, false);
  assert.equal(completions.length, 1);
  assert.deepEqual(transcriptReads, []);
  assert.deepEqual(suggestions, []);

  // Save explicit choices through the actual panel bridge and reload the process.
  const saved = await invoke("enhancements.saveSettings", { titlesEnabled: false, promptEnhancementEnabled: true });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  await runtime.unload(id);
  await load();
  const reloaded = (await invoke("enhancements.panelState")).settings;
  assert.equal(reloaded.titlesEnabled, false);
  assert.equal(reloaded.predictionsEnabled, false);
  assert.equal(reloaded.promptEnhancementEnabled, true);
  turn("session-1", "turn-3");
  assert.equal(await transform(), "Improved draft");
  assert.deepEqual(contextReads, ["session-1"]);
  assert.equal(completions.length, 2);

  await invoke("memory.settings", { partial: { enabled: true, aiWriteEnabled: true } });
  const memory = findMemory();
  assert.ok(memory);
  const ctx = { sessionId: "session-1", mode: "agent" };
  const proposed = await memory.execute({ action: "save", scope: "user", content: "Use pnpm" }, ctx);
  assert.equal(proposed.proposed, true);
  assert.deepEqual((await memory.execute({ action: "recall", query: "pnpm" }, ctx)).memories, []);
  const accepted = await invoke("memory.acceptProposal", { id: proposed.proposal.id });
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  const deletion = { action: "delete", scope: "user", id: accepted.entries[0].id, expectedRevision: 1 };
  for (const mode of ["plan", "goal"]) {
    const result = await memory.execute({ action: "recall", query: "pnpm" }, { ...ctx, mode });
    assert.equal(result.memories[0].content, "Use pnpm");
    await assert.rejects(memory.execute(deletion, { ...ctx, mode }), { code: "PERMISSION_DENIED" });
  }
  await memory.execute(deletion, ctx);
  assert.equal((await invoke("memory.state")).entries.length, 0);
  await invoke("memory.settings", { partial: { enabled: false } });
  assert.equal(findMemory(), undefined);
  await assert.rejects(memory.execute({ action: "recall" }, { sessionId: "session-1" }));

  await invoke("memory.settings", { partial: { enabled: true, limits: { userEntries: 5 } } });
  const saveFact = (content) => invoke("memory.save", { context: { projectKey: null }, scope: "user", content });
  const facts = [1, 2, 3, 4, 5].map((number) => `Use pnpm in project ${number}`);
  for (const fact of facts) assert.equal((await saveFact(fact)).ok, true);
  assert.equal((await saveFact("Keep this text verbatim.")).compressed, true);
  assert.equal(completions.length, 3);
  await invoke("memory.settings", { partial: { aiWriteEnabled: false } });
  await invoke("enhancements.saveSettings", { predictionsEnabled: true, suggestionCount: 2 });
  await runtime.unload(id);
  await load();
  turn("session-1", "turn-4");
  assert.deepEqual((await offered.promise).candidates, ["Run tests", "Check logs"]);
  assert.deepEqual(completions.map((request) => request.modelKey), Array(4).fill("fixture/model"));
  const providers = () => runtime.modelContextProviders(() => true);
  const [provider] = providers();
  assert.ok(provider, "granted plugin supplies a per-turn memory overview");
  const read = (modelKey) => provider.read({ sessionId: "session-1", turnId: "next", modelKey }, new AbortController().signal);
  const file = join(dataDir, "plugins", "data", id, "memory.v2.json");
  const before = await readFile(file);
  assert.equal(await read("public/model"), undefined);
  assert.equal(await read(undefined), undefined);
  assert.match(await read("fixture/model"), /Keep this text verbatim/);
  await assert.rejects(findMemory().execute({ action: "save", scope: "user", content: "Unapproved" }, ctx));
  assert.deepEqual(await readFile(file), before);
  await invoke("memory.settings", { partial: { aiReadEnabled: false } });
  assert.equal(await read("fixture/model"), undefined);
  await runtime.unload(id);
  await load(manifest.permissions.filter((permission) => permission !== "agent.modelContext"));
  await invoke("memory.settings", { partial: { aiReadEnabled: true } });
  assert.deepEqual(providers(), []);
  assert.equal(manifest.version, "0.15.0");
  assert.deepEqual((await invoke("memory.state")).entries.map((entry) => entry.content).sort(),
    ["Keep this text verbatim.", facts.join("\n\n")]);
});
