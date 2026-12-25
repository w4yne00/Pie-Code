import assert from "node:assert/strict";
import { once } from "node:events";
import fs, { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { register, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { createWorkPanelSlice, switchWorkPanelSession } = await import("../src/stores/slices/work-panel-slice.ts");
const { fileWorkPanelTab, fileManagerPluginTab, toolWorkPanelTab } = await import("../src/lib/work-panel-tabs.ts");
const { planSubmission } = await import("../src/lib/plan-history.ts");
const { api } = await import("../src/lib/api.ts");
const { createBackendRouter } = await import("../electron/main/remote/backend-router.ts");
const { createRemoteBackend } = await import("../electron/main/remote/remote-backend.ts");
const { readWorkspaceFile } = await import("../../../packages/host-runtime/src/workspace-files.ts");

const remote = { id: "remote:fixture:s1", source: "remote", capabilities: { canReadWorkspace: true, canUseLocalTools: false } };
const path = ".pi/plan/archive.md";

function panel(session = remote, activeSessionId = remote.id, pending = false) {
  let state = {
    fileManagerTabReceipts: {}, sessions: [session], activeSessionId, workPanelOpen: false, workPanelContexts: {},
    workPanelTabs: [], activeWorkPanelTabId: null, remoteFileRequest: null, workPanelFileRequest: null,
  };
  const get = () => state;
  const set = (update) => { state = { ...state, ...(typeof update === "function" ? update(state) : update) }; };
  return { get, ...createWorkPanelSlice({ get, set, isSessionSelectionPending: () => pending }) };
}

test("only an active authorized remote file open can request a preview", () => {
  for (const h of [panel({ ...remote, capabilities: {} }), panel({ id: "local" }),
    panel(remote, "local"), panel(remote, remote.id, true)]) {
    h.openWorkPanelTabForSession(remote.id, fileWorkPanelTab(path));
    assert.equal(h.get().remoteFileRequest, null);
    assert.equal(h.get().workPanelOpen, false);
  }
  const h = panel();
  h.openWorkPanelTabForSession(remote.id, toolWorkPanelTab("review"));
  assert.equal(h.get().workPanelOpen, false);
  h.openWorkPanelTabForSession(remote.id, fileManagerPluginTab(path));
  assert.equal(h.get().remoteFileRequest?.path, path);
  const away = { ...h.get(), ...switchWorkPanelSession(h.get(), "local"), activeSessionId: "local" };
  assert.equal(away.remoteFileRequest, null);
  assert.equal(switchWorkPanelSession(away, remote.id).remoteFileRequest, null);
  h.collapseWorkPanel();
  assert.equal(h.get().remoteFileRequest, null);
});

test("an archived plan opens through its remote backend and stays inside the Host root", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "plan-preview-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const host = join(root, "host");
  for (const place of ["host", "local"]) {
    await mkdir(join(root, place, ".pi/plan"), { recursive: true });
    await writeFile(join(root, place, path), place);
  }
  await symlink(join(root, "local"), join(host, "outside"));
  const reads = t.mock.method(fs, "readFile");
  syncBuiltinESMExports();
  t.after(() => { reads.mock.restore(); syncBuiltinESMExports(); });
  const server = createServer(async (req, res) => {
    try {
      const ref = new URL(req.url, "http://localhost").searchParams.get("path");
      res.end(JSON.stringify(await readWorkspaceFile(host, ref)));
    } catch {
      res.writeHead(403).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const router = createBackendRouter();
  router.registerBackend(remote.id, createRemoteBackend({
    hostKey: "fixture", hostLabel: "Loopback",
    client: { async request(method, params) {
      assert.equal(method, "workspace/read");
      assert.equal(params.sessionId, "s1");
      const response = await fetch(`http://127.0.0.1:${server.address().port}/?path=${encodeURIComponent(params.path)}`);
      if (!response.ok) throw new Error("outside Host root");
      return response.json();
    } },
  }));
  const previous = globalThis.window;
  t.after(() => { globalThis.window = previous; });
  globalThis.window = { piDesktop: { async invoke(channel, ...args) {
    const result = await router.route(channel, args);
    assert.equal(result.remote, true, "never dispatch to local filesystem");
    return { ok: true, data: result.value };
  } } };
  for (const ref of ["../local/" + path, "outside/" + path]) {
    await assert.rejects(api.remoteWorkspaceRead(remote.id, ref), /outside Host root/);
  }
  const proposal = planSubmission({ role: "tool", toolName: "SubmitPlan", planHistory: {
    proposal: { sessionId: remote.id, status: "approved", artifact: { relativePath: path } },
  } });
  const h = panel();
  h.openWorkPanelTabForSession(proposal.sessionId, fileWorkPanelTab(proposal.artifact.relativePath));
  assert.equal(h.get().workPanelOpen, true);
  assert.deepEqual(h.get().workPanelTabs, []);
  assert.equal(h.get().workPanelFileRequest, null);
  const request = h.get().remoteFileRequest;
  assert.equal((await api.remoteWorkspaceRead(request.sessionId, request.path)).content, "host");
  router.unregisterBackend(remote.id);
  await assert.rejects(api.remoteWorkspaceRead(remote.id, path), { errorCode: "AGENT_UNAVAILABLE" });
  const planReads = reads.mock.calls.map(({ arguments: [file] }) => file)
    .filter((file) => typeof file === "string" && file.endsWith(path));
  assert.deepEqual(planReads, [await realpath(join(host, path))]);
});
