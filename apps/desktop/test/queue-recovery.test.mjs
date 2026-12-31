import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

const here = dirname(fileURLToPath(import.meta.url));
register(pathToFileURL(join(here, "helpers/ts-import-hooks.mjs")));

const { createEventPersistence } = await import("../electron/main/runtime/event-persistence.ts");
const { PersistenceOutbox } = await import("../electron/main/persistence-outbox.ts");

function steeringEvent(messageId, content = "send now") {
  return {
    sessionId: "s1",
    turnId: "turn-1",
    ts: Date.now(),
    event: {
      type: "message_end",
      message: {
        id: messageId,
        role: "user",
        content,
        status: "complete",
        createdAt: "2026-12-30T00:00:00.000Z",
        steering: true,
      },
    },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function harness({ onFail } = {}) {
  const events = [];
  const writes = [];
  const writeStarted = deferred();
  const host = {
    isAvailable: () => true,
    async call(method, params) {
      if (method === "session.appendMessage") {
        const write = deferred();
        writes.push({ ...write, params });
        writeStarted.resolve();
        return write.promise;
      }
      throw new Error(`Unexpected host call: ${method}`);
    },
  };
  const runtimeState = {
    host,
    hostRestartFatal: false,
    agentHostBridge: {
      failPromotedDeliveryPersistence: async (sessionId, messageId) => {
        onFail?.(sessionId, messageId);
      },
    },
  };
  return { host, runtimeState, events, writes, writeStarted: writeStarted.promise };
}

async function createPersistence({ dir, onFail, onPersisted } = {}) {
  const f = harness({ onFail });
  const outbox = new PersistenceOutbox(dir, () => {});
  const persistence = createEventPersistence({
    runtimeState: f.runtimeState,
    steeringReplies: new Set(),
    completionNoticeTurns: new Set(),
    activeTurns: new Map([["s1", "turn-1"]]),
    activeToolCalls: new Map(),
    activeToolCallKey: (sessionId, toolCallId) => `${sessionId}:${toolCallId}`,
    approvedExecutionIdsBySession: new Map(),
    approvedExecutionTurns: new Map(),
    pendingExecutionFinishes: new Map(),
    planSubmissionTurnIds: new Set(),
    planSubmissionTurnKey: (sessionId, turnId) => `${sessionId}:${turnId}`,
    inflightCheckpointer: {
      observe() {},
      flush: async () => {},
      settleIf() {},
      settle() {},
      flushAll: async () => {},
      dispose() {},
    },
    persistenceOutbox: outbox,
    addActiveTurnUsage() {},
    logger: { app() {} },
    finishTurn: async () => {},
    isStaleTerminalEvent: () => false,
    transcriptRewrite: {
      deferTranscriptEvent: () => false,
      isStaleTranscriptEvent: () => false,
    },
    finishApprovedExecution: async () => {},
    emitAgentEvent: (event) => {
      f.events.push(event);
      if (event.event.type === "user_message_persisted") onPersisted?.(event);
    },
  });
  return { ...f, outbox, persistence };
}

test("a steering append emits user_message_persisted only after its transcript write lands", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-queue-recovery-"));
  try {
    const steeringId = "550e8400-e29b-41d4-a716-446655440010";
    const persisted = deferred();
    const f = await createPersistence({ dir, onPersisted: persisted.resolve });
    f.persistence.persistAgentEvent(steeringEvent(steeringId));
    await f.writeStarted;
    assert.equal(f.writes.length, 1);
    assert.equal(f.writes[0].params.message.id, steeringId);
    assert.equal(await f.outbox.hasPendingMessage("s1", steeringId), true);
    assert.equal(f.events.some((event) => event.event.type === "user_message_persisted"), false);

    f.writes[0].resolve({ ok: true, insertedUserMessageId: steeringId });
    await persisted.promise;
    const ack = f.events.find((event) => event.event.type === "user_message_persisted");
    assert.ok(ack, "persistence must confirm the steering delivery");
    assert.equal(ack.event.optimisticMessageId, steeringId);
    assert.equal(ack.event.message.id, steeringId);
    assert.equal(await f.outbox.hasPendingMessage("s1", steeringId), false);
    await f.persistence.flush();
    await f.outbox.flush(() => f.runtimeState.host);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a steering append whose receipt does not insert its message id fails the delivery", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-queue-recovery-remap-"));
  try {
    const steeringId = "550e8400-e29b-41d4-a716-446655440011";
    const failed = deferred();
    const failPersisted = [];
    const f = await createPersistence({
      dir,
      onFail: (sessionId, messageId) => {
        failPersisted.push([sessionId, messageId]);
        failed.resolve();
      },
    });
    f.persistence.persistAgentEvent(steeringEvent(steeringId));
    await f.writeStarted;
    assert.equal(f.writes.length, 1);
    f.writes[0].resolve({ ok: true, insertedUserMessageId: "remapped-id" });
    await failed.promise;
    assert.deepEqual(failPersisted, [["s1", steeringId]]);
    assert.equal(f.events.some((event) => event.event.type === "user_message_persisted"), false);
    await f.persistence.flush();
    await f.outbox.flush(() => f.runtimeState.host);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
