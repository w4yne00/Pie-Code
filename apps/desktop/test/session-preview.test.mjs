import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { createSessionSlice } = await import("../src/stores/slices/session-slice.ts");
const { createSessionCoordination } = await import("../src/stores/runtime/session-coordination.ts");
const { createSessionRuntime } = await import("../src/stores/runtime/session-runtime.ts");
const { createTranscriptReadingRuntime } = await import("../src/stores/runtime/transcript-reading-runtime.ts");
const { createProjectSlice } = await import("../src/stores/slices/project-slice.ts");
const { api } = await import("../src/lib/api.ts");
const { transcriptViewMessages } = await import("../src/lib/transcript-reading.ts");
const { forgetTranscriptReadingState, sessionReadingState } = await import("../src/lib/transcript-reading-position.ts");
const { withoutRecordKey } = await import("../src/stores/helpers/store-helpers.ts");

function emptyRecords() {
  return {
    runningSessions: {},
    pendingPlans: {},
    pendingAsks: {},
    pendingPermissions: {},
    askDrafts: {},
    planningStates: {},
    sessionMeta: {},
    sessionOutcomes: {},
    agentStatuses: {},
    queuedPrompts: {},
    latestTurnResults: {},
    planCheckpoints: {},
    sessionCompactions: {},
    retainedTranscripts: {},
    retainedSessionIds: [],
    sessionHistory: {},
    transcriptViews: {},
    workPanelContexts: {},
    workPanelTabs: [],
    workPanelOpen: false,
    activeWorkPanelTabId: null,
    workPanelFileRequest: null,
    fileManagerTabReceipts: {},
    fileManagerProjects: new Set(),
    pluginViews: [],
    navStack: [{ page: "chat" }],
    navIndex: 0,
    deletingSessionIds: new Set(),
    messages: [],
    settings: {},
    providers: [],
    recentModels: [],
  };
}

function previewStore() {
  let state = {
    ...emptyRecords(),
    activeSessionId: undefined,
    sessions: [{ id: "session", mode: "agent", messageCount: 500 }],
    acknowledgeSessionOutcome: async () => {},
    restorePendingPlan() {},
    restorePendingInteractive() {},
    showToast() {},
    refreshSessions: async () => {},
  };
  const access = {
    get: () => state,
    set: (patch) => {
      const previous = state;
      state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
      runtime.syncTranscriptProjection(state, previous);
    },
  };
  const runtime = createSessionRuntime(access);
  const slice = createSessionSlice({
    ...access,
    runtime,
    ...createSessionCoordination({ ...access, runtime, withoutRecordKey }),
  });
  return { runtime, slice, stateRef: () => state, access };
}

function page(id, length, width = 1) {
  const messages = Array.from({ length }, (_, index) => ({
    id: String(500 - length + index),
    role: "assistant",
    content: "x".repeat(width),
  }));
  return {
    session: {
      id,
      messages,
      messageStart: 500 - length,
      hasMoreBefore: true,
      messageCount: 500,
    },
  };
}

test("selection can paint a completed preview but still reads the normal page", async (t) => {
  const { runtime, slice, stateRef } = previewStore();
  const normal = Promise.withResolvers();
  const limits = [];
  t.mock.method(api, "getSession", async (id, options) => {
    limits.push(options.messageLimit);
    return limits.length === 1 ? page(id, options.messageLimit) : normal.promise;
  });
  await slice.prefetchSession("session");
  const selecting = slice.selectSession("session");
  assert.deepEqual(limits, [30, 100]);
  assert.equal(stateRef().messages.length, 30);
  assert.equal(stateRef().sessionHistory.session.messageStart, 470);
  normal.resolve(page("session", 100));
  await selecting;
  assert.equal(stateRef().messages.length, 100);
  assert.equal(runtime.sessionTranscriptCache.get("session").length, 100);
  assert.equal(stateRef().sessionHistory.session.messageStart, 400);
});

test("clicking a prefetched session restores its bookmark from the canonical page without an extra read", async (t) => {
  const id = "session";
  const bookmark = { pinned: false, messageId: "455", offset: 20, scrollTop: 600, windowSize: 60 };
  sessionReadingState(id).position = bookmark;
  t.after(() => forgetTranscriptReadingState(id));
  const { slice, stateRef, access } = previewStore();
  const normal = Promise.withResolvers();
  const centered = Promise.withResolvers();
  const limits = [];
  t.mock.method(api, "getSession", async (id, options) => {
    limits.push(options.messageLimit);
    if (options.messageAround) return centered.promise;
    return options.messageLimit === 30 ? page(id, 30) : normal.promise;
  });
  const reading = createTranscriptReadingRuntime(access, api.getSession).actions;
  const restore = () => reading.restoreTranscriptReading(id, bookmark, new AbortController().signal);
  await slice.prefetchSession(id);
  const selecting = slice.selectSession(id);
  const earlyRestore = stateRef().activeSessionId === id ? restore() : undefined;
  const normalPage = page(id, 100);
  normal.resolve(normalPage);
  await selecting;
  centered.resolve({
    session: {
      ...normalPage.session,
      messages: normalPage.session.messages.slice(25, 85),
      messageStart: 425,
      hasMoreAfter: true,
    },
  });
  assert.equal(await (earlyRestore ?? restore()), true);
  assert.deepEqual(limits, [30, 100]);
  const state = stateRef();
  assert.equal(transcriptViewMessages(state.messages, state.transcriptViews[id]).at(-1).id, "499");
});

test("selection bypasses an in-flight preview and a late preview cannot replace an edit", async (t) => {
  const { runtime, slice, stateRef } = previewStore();
  const preview = Promise.withResolvers();
  const limits = [];
  t.mock.method(api, "getSession", async (id, options) => {
    limits.push(options.messageLimit);
    return limits.length === 1 ? preview.promise : page(id, options.messageLimit);
  });
  const loading = slice.prefetchSession("session");
  const selecting = slice.selectSession("session");
  assert.deepEqual(limits, [30, 100]);
  await selecting;
  assert.equal(stateRef().messages.length, 100);
  const edit = [{ id: "499", role: "assistant", content: "edited" }];
  runtime.cacheSessionTranscript("session", edit);
  preview.resolve(page("session", 30));
  await loading;
  assert.equal(runtime.sessionTranscriptCache.get("session"), edit);
  assert.equal(runtime.sessionPreviews.take("session"), undefined);
});

test("previews keep visited history and bound both count and nested payload size", async (t) => {
  const { runtime, slice } = previewStore();
  const visited = page("visited", 100).session.messages;
  runtime.cacheSessionTranscript("visited", visited);
  t.mock.method(api, "getSession", async (id, options) => {
    const detail = page(id, options.messageLimit);
    if (id.startsWith("heavy")) detail.session.messages[0].toolResult = { text: "a".repeat(600_000) };
    return detail;
  });
  for (let index = 0; index < 20; index += 1) await slice.prefetchSession(String(index));
  assert.equal(runtime.sessionTranscriptCache.get("visited"), visited);
  assert.equal(runtime.sessionPreviews.take("15"), undefined);
  for (let index = 16; index < 20; index += 1) {
    assert.equal(runtime.sessionPreviews.take(String(index)).messages.length, 30);
  }
  await slice.prefetchSession("heavy1");
  await slice.prefetchSession("heavy2");
  assert.equal(runtime.sessionPreviews.take("heavy1"), undefined);
  assert.equal(runtime.sessionPreviews.take("heavy2").messages.length, 30);
});

test("duplicate previews share a slot, extra reads are skipped, and a deleted reply stays gone", async (t) => {
  const { runtime, slice, stateRef, access } = previewStore();
  const projects = createProjectSlice({
    ...access,
    runtime,
    withoutRecordKey,
    persistCurrentSidebar() {},
  });
  t.mock.method(api, "deleteSession", async () => {});
  t.mock.method(api, "pluginViewClose", async () => {});
  const gates = [];
  t.mock.method(api, "getSession", (id) => {
    const gate = Promise.withResolvers();
    gates.push({ id, ...gate });
    return gate.promise;
  });
  stateRef().sessions.push({ id: "a", mode: "agent" });
  const loading = ["a", "a", "b", "c"].map((id) => slice.prefetchSession(id));
  assert.deepEqual(gates.map((gate) => gate.id), ["a", "b"]);
  await projects.deleteSessions(["a"]);
  gates[0].resolve(page("a", 30));
  gates[1].resolve(page("b", 0));
  await Promise.all(loading);
  assert.equal(runtime.sessionPreviews.take("a"), undefined);
  assert.equal(runtime.sessionPreviews.take("b"), undefined);
  const retry = slice.prefetchSession("b");
  gates[2].resolve(page("b", 30));
  await retry;
  assert.equal(runtime.sessionPreviews.take("b").messages.length, 30);
});
