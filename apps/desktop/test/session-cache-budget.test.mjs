import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { createSessionRuntime } = await import("../src/stores/runtime/session-runtime.ts");
const { createSessionSlice } = await import("../src/stores/slices/session-slice.ts");
const { createSessionCoordination } = await import("../src/stores/runtime/session-coordination.ts");
const { withoutRecordKey } = await import("../src/stores/helpers/store-helpers.ts");
const { api } = await import("../src/lib/api.ts");
const { durableCoversLiveSessionMessages, mergeLiveSessionMessages } =
  await import("../src/lib/session-transcript.ts");

const createdAt = "2026-10-01T00:00:00Z";
const row = (id, content = id) => ({ id, role: "assistant", status: "complete", createdAt, content });
const history = { messageStart: 10, hasMoreBefore: true };
const large = "x".repeat(3 * 1024 * 1024);
const huge = large.repeat(3);
const settle = () => new Promise((resolve) => setImmediate(resolve));

function fixture(patch = {}) {
  let state = {
    activeSessionId: "front",
    messages: [],
    sessions: [],
    sessionHistory: {},
    retainedTranscripts: {},
    retainedSessionIds: [],
    runningSessions: {},
    ...patch,
  };
  const runtime = createSessionRuntime({
    get: () => state,
    set(update) {
      const previous = state;
      state = { ...state, ...(typeof update === "function" ? update(state) : update) };
      runtime.syncTranscriptProjection(state, previous);
    },
  });
  const update = (next) => {
    const previous = state;
    state = { ...state, ...next };
    runtime.syncTranscriptProjection(state, previous);
  };
  return { runtime, update, stateRef: () => state };
}

test("large recoverable windows evict the oldest idle transcript and its paging metadata below 20 entries", () => {
  const { runtime } = fixture();
  runtime.cacheSessionTranscript("a", [row("a", large)], history);
  runtime.cacheSessionTranscript("b", [row("b", large)], history);
  runtime.cacheSessionTranscript("c", [{ ...row("c"), toolResult: { nested: [large] } }], history);
  assert.deepEqual([...runtime.sessionTranscriptCache.keys()], ["b", "c"]);
  assert.deepEqual([...runtime.sessionHistoryCache.keys()], ["b", "c"]);
  runtime.cacheSessionTranscript("oversized", [row("oversized", huge)], history);
  assert.deepEqual([...runtime.sessionTranscriptCache.keys()], ["b", "c"]);
});

test("switching through heavy sessions releases idle pages but keeps the three retained panes immediately readable", async (t) => {
  const sessions = Array.from("abcdef", (id) => ({ id, createdAt, mode: "agent", messageCount: 100 }));
  let state = {
    sessions,
    runningSessions: {},
    pendingPlans: {},
    planningStates: {},
    sessionMeta: {},
    retainedSessionIds: [],
    retainedTranscripts: {},
    sessionHistory: {},
    messages: [],
    recentModels: [],
    settings: {},
    providers: [],
    navIndex: -1,
    navStack: [],
    workPanelContexts: {},
    workPanelTabs: [],
    workPanelOpen: false,
    activeWorkPanelTabId: null,
    workPanelFileRequest: null,
    fileManagerTabReceipts: {},
    fileManagerProjects: new Set(),
    pluginViews: [],
    deletingSessionIds: new Set(),
    acknowledgeSessionOutcome: async () => {},
    restorePendingPlan() {},
    restorePendingInteractive() {},
    showToast() {},
  };
  const access = {
    get: () => state,
    set(patch) {
      const previous = state;
      state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
      runtime.syncTranscriptProjection(state, previous);
    },
  };
  const runtime = createSessionRuntime(access);
  const actions = createSessionSlice({
    ...access,
    runtime,
    ...createSessionCoordination({ ...access, runtime, withoutRecordKey }),
  });
  t.mock.method(api, "getSession", async (id) => ({
    session: {
      id,
      createdAt,
      messages: Array.from({ length: 100 }, (_, index) => row(`${id}${index}`, "x".repeat(32 * 1024))),
    },
  }));
  for (const { id } of sessions) await actions.selectSession(id);
  assert.deepEqual(state.retainedSessionIds, ["f", "e", "d"]);
  assert.deepEqual([...runtime.sessionTranscriptCache.keys()], ["b", "c", "d", "e", "f"]);
  const warm = actions.selectSession("d");
  assert.equal(state.messages.at(-1).id, "d99");
  await warm;
  await actions.selectSession("a");
  assert.equal(state.messages.at(-1).id, "a99");
});

test("a pending selection, submitted prompt, or running stream pins its transcript without weighing hot payloads", () => {
  const { runtime, update } = fixture({ runningSessions: { stream: true } });
  const selection = runtime.beginSessionSelection("target", 1);
  runtime.submittedComposerDrafts.set("pending", {});
  for (const id of ["front", "target", "pending", "stream"]) {
    const message = {
      ...row(id),
      get toolResult() {
        assert.fail("walked an owned payload");
      },
    };
    runtime.cacheSessionTranscript(id, [message], history);
  }
  for (let index = 0; index < 21; index += 1) {
    runtime.cacheSessionTranscript(String(index), [row(String(index))], history);
  }
  assert.equal(runtime.sessionTranscriptCache.size, 20);
  for (const id of ["front", "target", "pending", "stream"]) {
    assert.ok(runtime.sessionTranscriptCache.has(id));
  }
  runtime.cacheSessionTranscript("target", [row("target", huge)]);
  runtime.clearSessionSelection(selection);
  assert.ok(!runtime.sessionTranscriptCache.has("target"));
  runtime.cacheSessionTranscript("stream", [row("stream", huge)]);
  update({ runningSessions: {} });
  assert.ok(!runtime.sessionTranscriptCache.has("stream"));
});

test("overlapping reads do not lose their edit guard to eviction and then admit a stale result", async (t) => {
  const { runtime } = fixture();
  const gates = [Promise.withResolvers(), Promise.withResolvers(), Promise.withResolvers()];
  let reads = 0;
  t.mock.method(api, "getSession", () => gates[reads++].promise);
  const readsInFlight = [
    runtime.loadSessionDetail("edit"),
    runtime.loadFullSessionMessages("edit"),
    runtime.loadFullSessionMessages("edit"),
  ];
  runtime.cacheSessionTranscript("edit", [row("new", huge)], history);
  for (const [index, pending] of readsInFlight.entries()) {
    assert.equal(runtime.sessionTranscriptCache.get("edit")[0].id, "new");
    gates[index].resolve({ session: { id: "edit", messages: [row("old")] } });
    await pending;
  }
  assert.ok(!runtime.sessionTranscriptCache.has("edit"));
  assert.ok(!runtime.sessionHistoryCache.has("edit"));
});

test("byte pressure below the count cap checks idle turns and retries incomplete or failed reads after a cooldown", async (t) => {
  const { runtime } = fixture({ sessions: [{ id: "live", createdAt }] });
  const messages = [row("prompt"), row("reply", huge)];
  const now = t.mock.method(Date, "now", () => 0);
  const warning = t.mock.method(console, "warn", () => {});
  let attempts = 0;
  t.mock.method(api, "getSession", async (id, options) => {
    attempts += 1;
    assert.deepEqual(options, { messageLimit: 100, contentLimit: 1 });
    if (attempts === 2) throw new Error("temporary host outage");
    return { session: { id, createdAt, messages: attempts === 1 ? [row("prompt")] : messages } };
  });
  runtime.liveSessionTranscripts.add("live");
  runtime.cacheSessionTranscript("live", messages, history);
  await settle();
  for (const elapsed of [29_999, 30_000, 59_999, 60_000]) {
    assert.equal(runtime.sessionTranscriptCache.get("live"), messages);
    now.mock.mockImplementation(() => elapsed);
    runtime.cacheSessionTranscript("next", [row("next")]);
    await settle();
    assert.equal(attempts, 1 + Math.floor(elapsed / 30_000));
  }
  assert.ok(!runtime.sessionTranscriptCache.has("live"));
  assert.ok(!runtime.sessionHistoryCache.has("live"));
  assert.ok(!runtime.liveSessionTranscripts.has("live"));
  assert.equal(warning.mock.callCount(), 1);
  assert.match(warning.mock.calls[0].arguments[0], /idle transcript persistence/);
});

test("durability checks run serially, stop at budget, and cannot evict a reopened session", async (t) => {
  const sessions = Array.from("abcd", (id) => ({ id, createdAt }));
  const { runtime, update } = fixture({ sessions });
  const gate = Promise.withResolvers();
  const reads = [];
  t.mock.method(api, "getSession", async (id) => {
    reads.push(id);
    if (id === "a") await gate.promise;
    return { session: { id, createdAt, messages: [row(id)] } };
  });
  for (const { id } of sessions) {
    runtime.liveSessionTranscripts.add(id);
    runtime.cacheSessionTranscript(id, [row(id, large)], history);
  }
  assert.deepEqual(reads, ["a"]);
  update({ selectingSessionId: "a" });
  gate.resolve();
  await settle();
  assert.deepEqual(reads, ["a", "b"]);
  assert.deepEqual([...runtime.sessionTranscriptCache.keys()], ["a", "c", "d"]);
});

test("unverifiable snapshots stay resident without reading a non-local source or trusting just the tail", async (t) => {
  const sessions = [
    { id: "native-pi:native", createdAt },
    { id: "remote:r", createdAt },
    { id: "busy", createdAt },
    { id: "long", createdAt },
  ];
  const { runtime } = fixture({ sessions });
  const reads = t.mock.method(api, "getSession", async () => ({ session: null }));
  for (const { id } of sessions) {
    runtime.liveSessionTranscripts.add(id);
    const messages = [row(id, huge)];
    if (id === "busy") messages[0].toolStatus = "running";
    if (id === "long") messages.push(...Array.from({ length: 1000 }, (_, index) => row(String(index))));
    runtime.cacheSessionTranscript(id, messages, history);
  }
  await settle();
  assert.equal(reads.mock.callCount(), 0);
  assert.deepEqual([...runtime.sessionTranscriptCache.keys()], sessions.map((session) => session.id));
});

test("a Host reply for an older snapshot cannot release a replacement while its id still matches", async (t) => {
  const { runtime } = fixture({ sessions: [{ id: "live", createdAt }] });
  const gate = Promise.withResolvers();
  let reads = 0;
  t.mock.method(api, "getSession", async (id) => {
    reads += 1;
    if (reads === 1) return gate.promise;
    return { session: { id, createdAt, messages: [{ ...row("reply"), status: "streaming" }] } };
  });
  runtime.liveSessionTranscripts.add("live");
  runtime.cacheSessionTranscript("live", [row("reply", huge)], history);
  const replacement = [row("reply", `${huge}new`)];
  runtime.cacheSessionTranscript("live", replacement, history);
  gate.resolve({ session: { id: "live", createdAt, messages: [row("reply")] } });
  await settle();
  assert.equal(runtime.sessionTranscriptCache.get("live"), replacement);
  assert.equal(runtime.sessionHistoryCache.get("live"), history);
});

test("an idle snapshot with a rejected Task is reclaimable once the failure is durable", async (t) => {
  const id = "rejected";
  const { runtime } = fixture({ sessions: [{ id, createdAt }] });
  const error = "Unknown subagent";
  const task = {
    ...row("rejected-task", error),
    role: "tool",
    toolName: "Task",
    toolCallId: "call",
    toolStatus: "error",
    toolResult: { content: [{ type: "text", text: error }], details: { error } },
  };
  t.mock.method(api, "getSession", async () => ({
    session: { id, createdAt, messages: [row("reply"), structuredClone(task)] },
  }));
  runtime.liveSessionTranscripts.add(id);
  runtime.cacheSessionTranscript(id, [row("reply", huge), task], history);
  await settle();
  assert.equal(runtime.sessionTranscriptCache.has(id), false);
  assert.equal(runtime.sessionHistoryCache.has(id), false);
});

for (const status of ["completed", "failed", "aborted"]) {
  test(`same-id Task stays live until the durable ${status} result matches, then reloads intact`, async (t) => {
    const id = "live";
    const { runtime, update } = fixture({ sessions: [{ id, createdAt }] });
    const task = (stage, result) => ({
      ...row("same-task", result),
      role: "tool",
      toolName: "Task",
      toolCallId: "call",
      toolStatus: "success",
      toolResult: { details: { delegationId: "delegate", status: stage, result } },
    });
    const final = task(status, "final result, including its complete body");
    const messages = [row("reply", huge), final];
    let disk = task("running", "final result, partial body");
    const now = t.mock.method(Date, "now", () => 0);
    const reads = t.mock.method(api, "getSession", async (_id, options) => ({
      session: {
        id,
        createdAt,
        messages: [
          row("reply"),
          options?.contentLimit === 1
            ? { ...disk, content: disk.content.slice(0, 1), toolResult: { _truncated: true } }
            : disk,
        ],
      },
    }));
    runtime.liveSessionTranscripts.add(id);
    runtime.cacheSessionTranscript(id, messages, history);
    await settle();
    assert.equal(runtime.sessionTranscriptCache.get(id)?.at(-1), final);
    assert.equal(durableCoversLiveSessionMessages([disk], [final]), false);
    assert.equal(mergeLiveSessionMessages([disk], [final])[0], final);

    for (const [index, ambiguous] of [
      { ...final, toolResult: { _truncated: true } },
      { ...task(status, "final result, different body"), content: final.content },
      { ...final, toolResult: undefined },
    ].entries()) {
      disk = ambiguous;
      now.mock.mockImplementation(() => (index + 1) * 30_000);
      runtime.cacheSessionTranscript("pressure", [row("pressure")]);
      await settle();
      assert.equal(runtime.sessionTranscriptCache.get(id)?.at(-1), final);
    }

    disk = {
      ...final,
      toolResult: { details: { result: final.content, status, delegationId: "delegate" } },
    };
    assert.equal(durableCoversLiveSessionMessages([disk], [final]), true);
    now.mock.mockImplementation(() => 120_000);
    runtime.cacheSessionTranscript("pressure", [row("pressure")]);
    await settle();
    assert.ok(!runtime.sessionTranscriptCache.has(id));
    assert.ok(!runtime.sessionHistoryCache.has(id));
    assert.ok(!runtime.liveSessionTranscripts.has(id));
    update({ activeSessionId: id });
    await runtime.loadSessionDetail(id);
    assert.equal(reads.mock.callCount(), 6);
    assert.deepEqual(runtime.sessionTranscriptCache.get(id).at(-1), final);
  });
}
