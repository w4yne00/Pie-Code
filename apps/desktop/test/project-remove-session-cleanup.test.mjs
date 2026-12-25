import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
import ts from "typescript";
import { ErrorCodes } from "../../../packages/shared/src/errors.ts";
import { IPC } from "../../../packages/shared/src/protocol.ts";

const require = createRequire(import.meta.url);
const { outputText } = ts.transpileModule(
  readFileSync(new URL("../electron/main/ipc/workspace-ipc.ts", import.meta.url), "utf8"),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
);
const module = { exports: {} };
new Function("require", "exports", "module", "moduleUrl", outputText.replaceAll("import.meta.url", "moduleUrl"))((id) => {
  if (id.startsWith("node:")) return require(id);
  if (id === "@pi-desktop/shared") return { IPC, ErrorCodes };
  if (id === "./sidebar-preferences-ipc") return { registerSidebarPreferencesIpc() {} };
  return {};
}, module.exports, module, import.meta.url);

function registerProjectRemove({ result, onSessionRemoved, workspace = null }) {
  const handlers = new Map();
  const calls = [];
  module.exports.registerWorkspaceIpc({
    registrar: { handle: (channel, handler) => handlers.set(channel, handler), handleWithEvent() {} },
    getHost: () => ({ call: async (method, input) => {
      calls.push([method, input]);
      return result;
    } }),
    getSidecar: () => null,
    dataDir: "fixture-data",
    currentWorkspacePath: () => workspace,
    setCurrentWorkspacePath: (path) => { workspace = path; },
    onSessionRemoved,
  });
  return { remove: handlers.get(IPC.invoke.projectRemove), calls };
}

test("project removal IPC awaits cleanup for the exact returned session IDs", async () => {
  const sessions = [];
  const { remove, calls } = registerProjectRemove({
    result: { removed: true, sessionsRemoved: 2, removedSessionIds: ["s1", 7, "s2"] },
    onSessionRemoved: async (id) => {
      await Promise.resolve();
      sessions.push(id);
    },
  });
  assert.deepEqual(await remove({ path: "remote-project:fixture" }), { removed: true, sessionsRemoved: 2 });
  assert.deepEqual(calls, [["projects.remove", { path: "remote-project:fixture" }]]);
  assert.deepEqual(sessions, ["s1", "s2"]);
});

test("idempotent removal and an older Host response do not release any sessions", async () => {
  for (const result of [
    { removed: false, sessionsRemoved: 0, removedSessionIds: ["stale"] },
    { removed: true, sessionsRemoved: 1 },
  ]) {
    const { remove } = registerProjectRemove({
      result,
      onSessionRemoved: () => assert.fail("unexpected session cleanup"),
    });
    await remove({ path: "remote-project:fixture" });
  }
});

test("removal by alias clears the workspace identified by the Host", async () => {
  const { remove, calls } = registerProjectRemove({
    workspace: resolve("canonical"),
    result: { removed: true, removedPath: resolve("canonical"), sessionsRemoved: 0 },
  });
  assert.equal((await remove({ path: resolve("alias") })).removedPath, resolve("canonical"));
  assert.equal(calls[1]?.[0], "workspace.clear");
});

test("post-commit cleanup continues after one failed release", async () => {
  const seen = [];
  const { remove, calls } = registerProjectRemove({
    workspace: "/gone",
    result: { removed: true, removedPath: "/gone", sessionsRemoved: 2, removedSessionIds: ["one", "two"] },
    onSessionRemoved: async id => { seen.push(id); if (id === "one") throw new Error("failed release"); },
  });
  assert.equal((await remove({ path: "/gone" })).removed, true);
  assert.deepEqual(seen, ["one", "two"]);
  assert.equal(calls.at(-1)[0], "workspace.clear");
});
