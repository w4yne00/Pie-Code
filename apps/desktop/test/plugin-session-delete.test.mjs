import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import { IPC } from "../../../packages/shared/src/protocol.ts";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { createPluginSessionDelete } = await import("../electron/main/services/plugin-session-delete.ts");
const { createSessionCoordination } = await import("../electron/main/runtime/session-coordination.ts");
const { disposeDeletedSessionRuntime } = await import("../electron/main/session-cleanup.ts");

function fixture() {
  const calls = [];
  const coordination = createSessionCoordination({ activeTurns: new Map() });
  const sidecar = {
    clearProjectInstructionRoot: (id) => calls.push(["clear-project-root", id]),
    clearVendorAuthBindings: (id) => calls.push(["clear-vendor-auth", id]),
    call: async (method, input) => calls.push([method, input]),
  };
  let busy = false;
  const remove = createPluginSessionDelete({
    getHost: () => ({ call: async (method, input) => {
      calls.push([method, input]);
      if (busy) throw Object.assign(new Error("running session"), { code: "CONFLICT" });
      return { deleted: true };
    } }),
    acquireSessionOperation: coordination.acquireSessionOperation,
    closeSessionView: (id) => calls.push(["close-view", id]),
    onSessionDeleted: async (id) => {
      await disposeDeletedSessionRuntime(sidecar, id, { app: () => assert.fail("unexpected Sidecar error") });
      calls.push(["forget", id]);
    },
    sendToRenderer: (...args) => calls.push(args),
  });
  return { calls, remove, setBusy: () => { busy = true; }, acquire: coordination.acquireSessionOperation };
}

for (const mode of ["trash", "purge"]) {
  test(`plugin ${mode} disposes the runtime before releasing Agent Host state`, async () => {
    const { calls, remove } = fixture();
    const request = { sessionId: "s1", mode, scope: "own" };
    assert.deepEqual(await remove("plugin.one", request), { deleted: true });
    assert.deepEqual(calls, [
      ["plugin.session.delete", { ...request, pluginId: "plugin.one" }],
      ["close-view", "s1"],
      ["clear-project-root", "s1"],
      ["clear-vendor-auth", "s1"],
      ["agent.disposeSession", { sessionId: "s1" }],
      ["forget", "s1"],
      [IPC.event.sessionsChanged, { reason: "plugin.session.delete", pluginId: "plugin.one", sessionId: "s1" }],
    ]);
  });
}

test("plugin deletion waits for turn admission and keeps a refused session intact", async () => {
  const { calls, remove, acquire, setBusy } = fixture();
  const release = await acquire("s1");
  const pending = remove("plugin.one", { sessionId: "s1", mode: "trash" });
  await Promise.resolve();
  assert.deepEqual(calls, []);
  setBusy();
  release();
  await assert.rejects(pending, { code: "CONFLICT" });
  assert.deepEqual(calls.map(([method]) => method), ["plugin.session.delete"]);
  (await acquire("s1"))();
});
