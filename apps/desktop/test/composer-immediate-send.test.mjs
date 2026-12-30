import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createServer } from "vite";
import { IPC } from "@pi-desktop/shared";

test("consecutive sends and Send now reach the Host without an added wait", async () => {
  const server = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  const previousWindow = globalThis.window;
  try {
    const { createQueueSlice } = await server.ssrLoadModule("/src/stores/slices/queue-slice.ts");
    const sessionId = "session-a";
    const prompts = [];
    const queued = [];
    const prioritized = [];
    const entries = [];
    let queueId = 0;
    globalThis.window = { piDesktop: { invoke: async (channel, ...args) => {
      if (channel === IPC.invoke.agentPrompt) {
        const request = args[0];
        prompts.push(request.content);
        return { ok: true, data: { accepted: true, turnId: `turn-${prompts.length}` } };
      }
      if (channel === IPC.invoke.sessionDeriveTitle) return { ok: true, data: { updated: true } };
      if (channel === IPC.invoke.agentQueuePush) {
        const request = args[0];
        queued.push(request.content);
        queueId += 1;
        const entry = {
          id: `queued-${queueId}`, sessionId: request.sessionId, content: request.content,
          position: entries.length + 1, createdAt: "2026-12-30T00:00:00Z",
        };
        entries.push(entry);
        return { ok: true, data: entry };
      }
      if (channel === IPC.invoke.agentQueueList) {
        return { ok: true, data: { entries: [...entries] } };
      }
      if (channel === IPC.invoke.agentQueuePrioritize) {
        prioritized.push(args[0].turnId);
        const entry = entries.find((candidate) => candidate.id === args[0].turnId);
        if (entry) entry.priority = 1;
        return { ok: true, data: { ok: true } };
      }
      throw new Error(`Unexpected IPC: ${channel}`);
    } } };
    let state = {
      page: "chat",
      activeSessionId: sessionId,
      deletingSessionIds: new Set(),
      sessions: [{ id: sessionId, title: "New task", source: "desktop" }],
      messages: [],
      pendingPlans: {},
      runningSessions: {},
      latestTurnResults: {},
      sessionOutcomes: {},
      queuedPrompts: {},
      showToast: assert.fail,
      rememberModel() {},
      refreshSessions: async () => {},
    };
    const slice = createQueueSlice({
      get: () => state,
      set: (patch) => { state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) }; },
      runtime: {
        submittedComposerDrafts: new Map(),
        sessionModeSelections: new Map(),
        sessionTranscriptCache: new Map(),
        insertOptimisticUserMessage() {},
        retractOptimisticUserMessage() {},
      },
      promptAttachmentsFromDraft: () => [],
      withoutRecordKey: (record, key) => {
        const next = { ...record };
        delete next[key];
        return next;
      },
      viewingSessionIdForPrompt: () => sessionId,
      messageErrorFromUnknown: (error) => ({ code: "FAILED", message: String(error) }),
      assistantErrorMessage: () => ({ role: "assistant", content: "failed" }),
      materializeDraftSession: async () => null,
    });
    Object.assign(state, slice);

    // The first prompt reaches the Host synchronously; no timer or wait window precedes it.
    const first = slice.sendPrompt("first prompt");
    assert.deepEqual(prompts, ["first prompt"], "ordinary send must dispatch immediately");
    assert.equal(await first, true);
    assert.equal(state.runningSessions[sessionId], true);

    // Consecutive sends while running queue in FIFO order without waiting.
    const second = slice.sendPrompt("second prompt");
    assert.deepEqual(queued, ["second prompt"], "follow-ups must not wait before queue admission");
    assert.equal(await second, true);
    const third = slice.sendPrompt("third prompt");
    assert.deepEqual(queued, ["second prompt", "third prompt"], "the next send must queue immediately");
    assert.equal(await third, true);
    assert.deepEqual(
      state.queuedPrompts[sessionId].map((entry) => entry.content),
      ["second prompt", "third prompt"],
    );

    // Send now promotes the first waiting row immediately.
    const firstQueued = state.queuedPrompts[sessionId][0];
    const promoting = slice.sendQueuedNow(firstQueued.id);
    assert.deepEqual(prioritized, [firstQueued.id], "Send now must request promotion without waiting");
    await promoting;
    assert.equal(
      typeof state.queuedPrompts[sessionId].find((entry) => entry.id === firstQueued.id)?.priority,
      "number",
      "the promoted row must carry its priority",
    );
    assert.deepEqual(
      state.queuedPrompts[sessionId].map((entry) => entry.content),
      ["second prompt", "third prompt"],
    );
  } finally {
    globalThis.window = previousWindow;
    await server.close();
  }
});
