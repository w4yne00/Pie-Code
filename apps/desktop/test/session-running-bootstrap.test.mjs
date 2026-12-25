import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { seedRunningSessionApi } from "./helpers/session-running-fixture.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const temp = await mkdtemp(join(tmpdir(), "pi-running-bootstrap-"));
const entry = join(temp, "store.cjs");
await build({
  stdin: {
    contents: `
      export { useAppStore } from "./src/stores/app-store";
      export { api } from "./src/lib/api";
      export { sidebarSessionStatus } from "./src/lib/sidebar-session-status";
      export { PROTOCOL_VERSION } from "@pi-desktop/shared";
    `,
    resolveDir: join(root, "apps/desktop"),
    loader: "ts",
  },
  outfile: entry,
  bundle: true,
  platform: "node",
  format: "cjs",
  jsx: "automatic",
  define: { "import.meta.env.DEV": "false" },
});
after(() => rm(temp, { recursive: true, force: true }));

const require = createRequire(import.meta.url);
function harness(runningSessionIds = ["running"]) {
  delete require.cache[entry];
  const { useAppStore, api, sidebarSessionStatus, PROTOCOL_VERSION } = require(entry);
  const snapshot = seedRunningSessionApi(api, PROTOCOL_VERSION, runningSessionIds);
  return { useAppStore, api, snapshot, sidebarSessionStatus };
}

// #1912: a new renderer missed agent_start while the host kept the turn alive.
test("reopening restores running badges and the selected session before another agent event", async () => {
  const h = harness();
  await h.useAppStore.getState().bootstrap();
  const state = h.useAppStore.getState();
  assert.equal(state.healthOk, true, state.error);
  assert.equal(state.runningSessions.running, true);
  assert.notEqual(state.runningSessions.idle, true);
  assert.equal(h.sidebarSessionStatus({
    running: state.runningSessions.running, selected: false, outcome: state.sessionOutcomes.running,
  }), "running");
  await state.selectSession("running");
  assert.equal(h.useAppStore.getState().isRunning, true);
});

test("a completion arriving during bootstrap wins over the earlier running snapshot", async () => {
  const h = harness();
  let release;
  let markStarted;
  const started = new Promise(resolve => { markStarted = resolve; });
  h.api.listSessions = () => new Promise((resolve) => { release = resolve; markStarted(); });
  const pending = h.useAppStore.getState().bootstrap();
  await started;
  const first = release;
  h.api.listSessions = async () => h.snapshot;
  h.useAppStore.getState().handleAgentEvent({
    sessionId: "running", ts: 1, event: { type: "agent_end" },
  });
  first(h.snapshot);
  await pending;
  assert.equal(h.useAppStore.getState().runningSessions.running, false);
});

test("a new live run is retained when the bootstrap snapshot did not contain it", async () => {
  const h = harness([]);
  let release;
  let markStarted;
  const started = new Promise(resolve => { markStarted = resolve; });
  h.api.listSessions = () => new Promise((resolve) => { release = resolve; markStarted(); });
  const pending = h.useAppStore.getState().bootstrap();
  await started;
  h.useAppStore.getState().handleAgentEvent({
    sessionId: "running", ts: 1, event: { type: "agent_start" },
  });
  release(h.snapshot);
  await pending;
  assert.equal(h.useAppStore.getState().runningSessions.running, true);
});

test("a session list without a running snapshot remains compatible", async () => {
  const h = harness(null);
  h.useAppStore.setState({ runningSessions: {} });
  await h.useAppStore.getState().bootstrap();
  assert.equal(h.useAppStore.getState().healthOk, true);
  assert.deepEqual(h.useAppStore.getState().runningSessions, {});
});

test("an older bootstrap snapshot cannot reintroduce a confirmed deletion", async () => {
  const h = harness();
  const started = Promise.withResolvers();
  const initialList = Promise.withResolvers();
  const surviving = h.snapshot.sessions.filter(({ id }) => id !== "idle");
  h.useAppStore.setState({ sessions: h.snapshot.sessions });
  h.api.pluginViewClose = async () => {};
  h.api.deleteSession = async () => {};
  h.api.listSessions = () => { started.resolve(); return initialList.promise; };

  const booting = h.useAppStore.getState().bootstrap();
  await started.promise;
  h.api.listSessions = async () => ({ sessions: surviving });
  await h.useAppStore.getState().deleteSessions(["idle"]);
  initialList.resolve(h.snapshot);
  await booting;

  const state = h.useAppStore.getState();
  assert.equal(state.healthOk, true, state.error);
  assert.deepEqual(state.sessions.map(({ id }) => id), ["running"]);
});

function runningStatus(overrides = {}) {
  return {
    sessionId: "running", isRunning: true, currentTurnId: "turn-1", pendingToolConfirmations: 0,
    modelSwitch: {
      turnId: "turn-1", version: 1, providerId: "local", modelId: "B", thinkingLevel: "off", state: "queued",
    },
    ...overrides,
  };
}

test("a new renderer restores a queued model without waiting for the next event or blocking startup", async () => {
  const h = harness();
  const reply = Promise.withResolvers();
  const reads = [];
  h.api.getStatus = (id) => { reads.push(id); return reply.promise; };
  await h.useAppStore.getState().bootstrap();
  assert.equal(h.useAppStore.getState().ready, true);
  assert.deepEqual(reads, ["running"]);
  reply.resolve({ status: runningStatus() });
  await h.useAppStore.getState().selectSession("running");
  const state = h.useAppStore.getState();
  assert.equal(state.activeSessionId, "running");
  assert.deepEqual(state.agentStatuses.running, runningStatus());
  assert.equal(state.isRunning, true);
});

test("a late status read cannot undo an application, completion, or replacement turn", async () => {
  for (const outcome of ["applied", "ended", "replaced"]) {
    const h = harness();
    const reply = Promise.withResolvers();
    h.api.getStatus = () => reply.promise;
    await h.useAppStore.getState().bootstrap();
    const send = (event, turnId = "turn-1") => h.useAppStore.getState().handleAgentEvent({
      sessionId: "running", ts: 10, turnId, event,
    });
    if (outcome === "applied") {
      const status = runningStatus();
      status.modelSwitch.state = "applied";
      send({ type: "status", status });
    } else {
      send({ type: "agent_end" });
      if (outcome === "replaced") send({ type: "agent_start" }, "turn-2");
    }
    reply.resolve({ status: runningStatus() });
    await new Promise(resolve => setImmediate(resolve));
    const state = h.useAppStore.getState();
    assert.equal(state.agentStatuses.running?.modelSwitch?.state, outcome === "applied" ? "applied" : undefined, outcome);
    assert.equal(state.runningSessions.running, outcome !== "ended", outcome);
  }
});

test("unavailable or unrelated runtime snapshots cannot attach a switch to a different turn", async () => {
  for (const status of [
    null, runningStatus({ sessionId: "other" }), runningStatus({ isRunning: false }),
    runningStatus({ currentTurnId: "turn-2" }),
  ]) {
    const h = harness();
    h.api.getStatus = async () => {
      if (!status) throw new Error("offline");
      return { status };
    };
    await h.useAppStore.getState().bootstrap();
    const state = h.useAppStore.getState();
    assert.equal(state.healthOk, true);
    assert.equal(state.runningSessions.running, true);
    assert.equal(state.agentStatuses.running?.modelSwitch, undefined);
  }
});

test("only the latest bootstrap can restore local Desktop turns", async () => {
  const h = harness(["running", "remote:s", "native-pi:s"]);
  h.snapshot.sessions.push(
    { ...h.snapshot.sessions[0], id: "remote:s", source: "remote" },
    { ...h.snapshot.sessions[0], id: "native-pi:s", source: "pi-native" },
  );
  const replies = [Promise.withResolvers(), Promise.withResolvers()];
  const reads = [];
  h.api.getStatus = async id => {
    reads.push(id);
    return replies[reads.length - 1].promise;
  };
  await h.useAppStore.getState().bootstrap();
  await h.useAppStore.getState().bootstrap();
  assert.deepEqual(reads, ["running", "running"]);
  replies[0].resolve({ status: runningStatus() });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.useAppStore.getState().agentStatuses.running, undefined);
  replies[1].resolve({ status: runningStatus({ currentTurnId: "turn-2", modelSwitch: undefined }) });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.useAppStore.getState().agentStatuses.running.currentTurnId, "turn-2");
});
