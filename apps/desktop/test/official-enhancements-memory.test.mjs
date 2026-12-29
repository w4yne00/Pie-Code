import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const { createMemoryService } = require("../resources/plugins/pi.official-enhancements/memory/service.js");
const date = "2026-01-01T00:00:00.000Z";
const context = { projectKey: null };
const agent = { sessionId: "fixture", mode: "agent" };
const legacySettings = { enabled: true, userEnabled: true, projectEnabled: true, aiReadEnabled: true, aiWriteEnabled: false };

async function fixture(t, options) {
  const directory = await mkdtemp(join(tmpdir(), "pie-memory-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const open = () => createMemoryService({
    plugin: { getDataPath: async () => directory },
    session: { getActive: async () => ({ sessionId: agent.sessionId }) },
  }, options);
  return { directory, open, memory: open() };
}

test("upgrade preserves pending proposals and the rollback snapshot", async (t) => {
  const { directory, memory, open } = await fixture(t);
  const path = join(directory, "memory.v1.json");
  const proposal = { id: "pending", title: "Build", content: "Use pnpm", createdAt: date };
  const entries = Array.from({ length: 8 }, (_, index) => ({
    id: `existing-${index}`, scope: "user", owner: "local-user", title: "",
    content: `${index}`.repeat(500), source: "manual", revision: 1,
    createdAt: date, updatedAt: date, validUntil: null, supersededBy: null,
  }));
  const legacy = JSON.stringify({ schemaVersion: 3, settings: legacySettings, entries, proposals: [proposal] });
  await writeFile(path, legacy);
  const initial = await memory.state();
  assert.equal(initial.entries.length, 8);
  assert.deepEqual(initial.proposals, [proposal]);
  assert.deepEqual((await memory.execute({ action: "recall", query: "pnpm" }, agent)).memories, []);
  await memory.updateSettings({ aiWriteEnabled: true });
  assert.deepEqual((await open().state()).proposals, [proposal]);
  assert.equal(await readFile(path, "utf8"), legacy);

  const proposed = await memory.execute({ action: "save", scope: "user", title: "Format", content: "Use JSON" }, agent);
  assert.equal(proposed.proposed, true);
  assert.deepEqual((await memory.execute({ action: "recall", query: "JSON" }, agent)).memories, []);
  await assert.rejects(memory.acceptProposal({ id: "pending" }), { code: "MEMORY_CAPACITY" });
  assert.equal((await memory.state()).proposals.length, 2);
  await memory.remove({ context, scope: "user", id: "existing-0", expectedRevision: 1 });
  await memory.acceptProposal({ id: "pending" });
  await memory.rejectProposal({ id: proposed.proposal.id });
  const reloaded = await open().state();
  assert.equal(reloaded.entries.some((entry) => entry.content === "Use pnpm"), true);
  assert.deepEqual(reloaded.proposals, []);
});

test("an archived long record does not prevent lowering the live length limit", async (t) => {
  const { memory, open } = await fixture(t);
  const saved = await memory.save({ context, scope: "user", content: "a".repeat(200) });
  await memory.remove({ context, scope: "user", id: saved.entries[0].id, expectedRevision: 1 });
  await memory.updateSettings({ limits: { userContentChars: 100 } });
  assert.equal((await open().state()).limits.user.contentChars, 100);
});

test("same-title replacement fits without spending a compaction completion", async (t) => {
  let calls = 0;
  const { memory } = await fixture(t, {
    compress() {
      calls += 1;
      throw new Error("No compaction expected");
    },
  });
  await memory.updateSettings({ enabled: true, aiWriteEnabled: true, limits: { userEntries: 5 } });
  for (let index = 0; index < 4; index += 1) {
    await memory.save({ context, scope: "user", title: `Note ${index}`, content: `Fact ${index}` });
  }
  const result = await memory.save({ context, scope: "user", title: "Note 0", content: "Revised fact" });
  assert.equal(calls, 0);
  assert.equal(result.entries.length, 4);
  assert.equal(result.entries.find((entry) => entry.title === "Note 0").content, "Revised fact");
});

test("a compaction that drops a fact leaves the original file and recall unchanged", async (t) => {
  let includeAll = false;
  const { directory, memory, open } = await fixture(t, {
    compress({ entries }) {
      const originals = entries.map((entry) => entry.content);
      if (!includeAll) originals[0] = "Use pnpm";
      return [{ sources: [1, 2, 3, 4, 5], content: originals.join("\n\n") }];
    },
  });
  await memory.updateSettings({ enabled: true, aiWriteEnabled: true, limits: { userEntries: 5 } });
  for (const content of ["Use pnpm for builds and Yarn for publishing", "Read the release notes", "Run the tests", "Check the package", "Review the diff"]) {
    await memory.save({ context, scope: "user", content });
  }
  const file = join(directory, "memory.v2.json");
  const before = await readFile(file);
  const save = () => memory.save({ context, scope: "user", content: "Keep the source unchanged" });
  await assert.rejects(save(), { code: "MEMORY_COMPACTION_INVALID" });
  assert.deepEqual(await readFile(file), before);
  includeAll = true;
  assert.equal((await save()).compressed, true);
  const recalled = await open().execute({ action: "recall", query: "Yarn" }, agent);
  assert.match(recalled.memories[0].content, /Yarn for publishing/);
});

test("overview respects project ownership, scope switches, byte limits and pending approval", async (t) => {
  const { directory, memory } = await fixture(t);
  let projectPath = "/one";
  const service = createMemoryService({
    plugin: { getDataPath: async () => directory },
    session: { getActive: async () => ({ sessionId: agent.sessionId, projectPath }) },
    workspace: { get: async () => ({ path: projectPath }) },
  });
  await memory.updateSettings({ enabled: true, aiWriteEnabled: true });
  await service.execute({ action: "save", scope: "user", content: "Still pending" }, agent);
  const { context: bound } = await service.state();
  await service.save({ scope: "project", context: bound, content: "Project one only" });
  for (let i = 0; i < 8; i++) {
    await service.save({ scope: "user", context: bound, content: String(i) + "甲".repeat(190) });
  }
  const text = await service.overview(agent);
  assert.ok(Buffer.byteLength(text) <= 4096);
  assert.match(text, /Project one only/);
  assert.doesNotMatch(text, /Still pending/);
  await service.updateSettings({ userEnabled: false });
  assert.doesNotMatch(await service.overview(agent), /甲/);
  projectPath = "/two";
  assert.equal(await service.overview(agent), "");
  await assert.rejects(service.overview({ sessionId: "background" }), { code: "MEMORY_SESSION_CHANGED" });
});

test("write-disabled AI cannot stage, delete, propose or compact either memory level", async (t) => {
  const { directory } = await fixture(t);
  const fs = require("node:fs/promises");
  const mutations = [];
  // Observe real disk operations, including temporary files that could disappear
  // before a final byte comparison. Check the observer with an allowed write.
  for (const method of ["open", "rename", "unlink", "writeFile", "mkdir"]) {
    const original = fs[method];
    t.mock.method(fs, method, (...args) => {
      if (String(args[0]).startsWith(directory) && (method !== "open" || args[1] !== "r")) {
        mutations.push(method);
      }
      return original(...args);
    });
  }
  let compactions = 0;
  const memory = createMemoryService({
    plugin: { getDataPath: async () => directory },
    session: { getActive: async () => ({ sessionId: agent.sessionId, projectPath: "/one" }) },
    workspace: { get: async () => ({ path: "/one" }) },
  }, { compress() { compactions++; throw new Error("Unexpected compaction"); } });
  const { context: bound } = await memory.updateSettings({
    enabled: true, aiWriteEnabled: false, limits: { userEntries: 5, projectEntries: 5 },
  });
  const scopes = ["user", "project"];
  for (const scope of scopes) {
    for (let i = 0; i < 5; i++) await memory.save({ context: bound, scope, content: scope + i });
  }
  assert.ok(mutations.includes("open") && mutations.includes("rename"));
  mutations.length = 0;
  const path = join(directory, "memory.v2.json");
  const before = await readFile(path);
  const state = await memory.state();
  for (const scope of scopes) {
    const { id, revision: expectedRevision } = state.entries.find((entry) => entry.scope === scope);
    for (const args of [
      { action: "save", scope, content: "extra" },
      { action: "save", scope, content: "changed", id, expectedRevision },
      { action: "delete", scope, id, expectedRevision },
    ]) {
      await assert.rejects(memory.execute(args, agent), { code: "MEMORY_DISABLED" });
    }
    await assert.rejects(memory.save({ context: bound, scope, content: "overflow" }), { code: "MEMORY_CAPACITY" });
  }
  assert.equal(compactions, 0);
  assert.deepEqual(mutations, []);
  assert.deepEqual(await readFile(path), before);
  assert.deepEqual((await memory.state()).proposals, []);
});
