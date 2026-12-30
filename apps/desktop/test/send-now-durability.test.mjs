import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { register } from "node:module";
import { dirname, join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

const here = dirname(fileURLToPath(import.meta.url));
register(pathToFileURL(join(here, "helpers/ts-import-hooks.mjs")));

const { createAgentHostBridge, TRUSTED_STEERING_DELIVERY, STEERING_OUTCOME_UNKNOWN } = await import(
  "../electron/main/agent-host-bridge.ts"
);
const { IPC } = await import("@pi-desktop/shared");

function fakeHost() {
  const queue = new Map();
  const messages = new Set();
  let position = 0;
  let priority = 0;
  return {
    queue,
    messages,
    async call(method, params = {}) {
      switch (method) {
        case "session.get":
          return {
            session: {
              id: params.id, title: "Fixture", mode: "agent", permissionMode: "ask",
              projectId: "project", createdAt: "2026-12-30T00:00:00Z", updatedAt: "2026-12-30T00:00:00Z",
            },
          };
        case "session.queueList":
          return { entries: [...queue.values()] };
        case "session.queuePush": {
          position += 1;
          const entry = {
            id: params.id, sessionId: params.sessionId, principal: params.principal,
            inputHash: params.inputHash, content: params.content, permissionMode: params.permissionMode,
            position, steerAttempted: false, createdAt: new Date().toISOString(),
            ...(params.sessionMessageId ? { sessionMessageId: params.sessionMessageId } : {}),
            ...(params.userMessageId ? { userMessageId: params.userMessageId } : {}),
            ...(params.attachments ? { attachments: params.attachments } : {}),
          };
          queue.set(entry.id, entry);
          return { entry };
        }
        case "session.queueRemove":
          return { removed: queue.delete(params.id) };
        case "session.queuePrioritize": {
          const entry = queue.get(params.id);
          if (!entry) throw new Error("queue entry not found");
          if (entry.priority !== undefined) {
            throw Object.assign(new Error("ALREADY_PRIORITIZED"), { errorCode: "CONFLICT" });
          }
          priority += 1;
          entry.priority = priority;
          entry.userMessageId ??= entry.id;
          entry.steerAttempted ??= false;
          entry.steeringMessageId ??= randomUUID();
          return { entry: { ...entry } };
        }
        case "session.queueSteerAttempt": {
          const entry = queue.get(params.id);
          if (entry) entry.steerAttempted = params.attempted ?? undefined;
          return { updated: Boolean(entry) };
        }
        case "session.queueReorder":
          return { moved: false };
        case "session.containsMessage":
          return { contains: messages.has(params.messageId) };
        case "permissions.pending":
          return { requests: [] };
        default:
          throw new Error(`Unexpected host call: ${method}`);
      }
    },
  };
}

function bridgeFor(host, options = {}) {
  const prompts = [];
  const steers = [];
  const bridge = createAgentHostBridge({
    channels: IPC.invoke,
    getHost: () => host,
    isSessionBusy: () => false,
    hasPendingTranscriptMessage: options.hasPendingTranscriptMessage,
    log() {},
    async invoke(channel, [request]) {
      if (channel === IPC.invoke.agentPrompt) {
        prompts.push(request);
        return { accepted: true, turnId: "rt-1" };
      }
      if (channel === IPC.invoke.agentSteer) {
        steers.push(request);
        if (options.steerError) throw options.steerError;
        return { accepted: true, turnId: "rt-1" };
      }
      throw new Error(`Unexpected IPC: ${channel}`);
    },
  });
  return { bridge, prompts, steers };
}

const steeringMessage = (id, content = "send now") => ({
  id, role: "user", content, status: "complete",
  createdAt: "2026-12-30T00:00:00Z", steering: true,
});

async function queueSendNow(host, fixture, content = "send now") {
  await fixture.bridge.queue.push({ sessionId: "s1", content: "active" });
  const queued = await fixture.bridge.queue.push({ sessionId: "s1", content });
  await fixture.bridge.queue.prioritize(queued.id);
  const record = host.queue.get(queued.id);
  assert.ok(record?.steeringMessageId, "promotion must mint a steering message id");
  return { queued, record };
}

test("Send now stays queued until its transcript append is persisted, then leaves once", async () => {
  const host = fakeHost();
  const fixture = bridgeFor(host);
  await fixture.bridge.agentHost.start();
  const { queued, record } = await queueSendNow(host, fixture);

  const steer = fixture.steers.at(-1);
  assert.equal(steer[TRUSTED_STEERING_DELIVERY], record.steeringMessageId);
  assert.equal(record.steerAttempted, true);
  assert.equal(fixture.bridge.queue.list("s1").length, 1, "accepted steering must stay queued until persisted");

  const message = steeringMessage(record.steeringMessageId);
  fixture.bridge.ingest({ sessionId: "s1", turnId: "rt-1", ts: 1, event: { type: "message_start", message } });
  fixture.bridge.ingest({ sessionId: "s1", turnId: "rt-1", ts: 2, event: { type: "message_end", message } });
  assert.equal(fixture.bridge.queue.list("s1").length, 1, "transcript stream events alone do not release the row");

  fixture.bridge.ingest({
    sessionId: "s1", turnId: "rt-1", ts: 3,
    event: { type: "user_message_persisted", optimisticMessageId: message.id, message },
  });
  await nextTurn();
  assert.equal(host.queue.has(queued.id), false, "confirmed delivery removes the durable row");
  assert.equal(fixture.bridge.queue.list("s1").length, 0);
});

test("two accepted corrections release independently when the second receipt arrives first", async () => {
  const host = fakeHost();
  const fixture = bridgeFor(host);
  await fixture.bridge.agentHost.start();
  const { queued } = await queueSendNow(host, fixture, "first");
  const second = await fixture.bridge.queue.push({ sessionId: "s1", content: "second" });
  await fixture.bridge.queue.prioritize(second.id);
  assert.deepEqual(fixture.steers.map(({ content, expectedTurnId }) => [content, expectedTurnId]), [
    ["first", "rt-1"], ["second", "rt-1"],
  ]);
  assert.equal(host.queue.size, 2);
  for (const row of [second, queued]) {
    const entry = host.queue.get(row.id);
    const message = steeringMessage(entry.steeringMessageId, entry.content);
    fixture.bridge.ingest({ sessionId: "s1", turnId: "rt-1", ts: 1, event: { type: "message_start", message } });
    fixture.bridge.ingest({ sessionId: "s1", turnId: "rt-1", ts: 2, event: { type: "message_end", message } });
    fixture.bridge.ingest({
      sessionId: "s1", turnId: "rt-1", ts: 3,
      event: { type: "user_message_persisted", optimisticMessageId: message.id, message },
    });
    await nextTurn();
    assert.equal(host.queue.has(row.id), false);
    if (row.id === second.id) assert.equal(host.queue.has(queued.id), true);
  }
  assert.equal(fixture.steers.length, 2);
  assert.equal(host.queue.size, 0);
});

test("a conflicting transcript id stays removable after the Desktop reconnects", async () => {
  const host = fakeHost();
  const fixture = bridgeFor(host, {
    steerError: Object.assign(new Error("occupied"), { errorCode: "CONFLICT", [STEERING_OUTCOME_UNKNOWN]: true }),
  });
  await fixture.bridge.agentHost.start();
  const { queued, record } = await queueSendNow(host, fixture);
  host.messages.add(record.steeringMessageId);
  const restarted = bridgeFor(host);
  await restarted.bridge.agentHost.start();
  await restarted.bridge.attach("s1");
  assert.deepEqual(restarted.bridge.queue.list("s1").map((entry) => [entry.id, entry.deliveryUncertain]), [[queued.id, true]]);
  assert.equal(restarted.prompts.length, 0);
  await restarted.bridge.queue.remove(queued.id);
  assert.equal(host.queue.size, 0);
});

test("restart before persistence keeps the promoted row uncertain and reconciles once", async () => {
  const host = fakeHost();
  const first = bridgeFor(host);
  await first.bridge.agentHost.start();
  const { queued, record } = await queueSendNow(host, first);

  // Process restarts before the steering transcript append landed.
  const restarted = bridgeFor(host);
  await restarted.bridge.agentHost.start();
  assert.deepEqual(
    restarted.bridge.queue.list("s1").map((entry) => [entry.id, entry.deliveryUncertain]),
    [[queued.id, true]],
  );
  await restarted.bridge.attach("s1");
  assert.equal(restarted.bridge.agentHost.queue.isHeld("s1"), true, "uncertain delivery keeps the queue paused");
  assert.equal(restarted.prompts.length, 0, "restart must not replay the uncertain input");

  // User confirms the transcript row exists; attaching again reconciles exactly once.
  host.messages.add(record.steeringMessageId);
  await restarted.bridge.attach("s1");
  assert.equal(host.queue.has(queued.id), false);
  assert.equal(restarted.bridge.queue.list("s1").length, 0);
  assert.equal(restarted.bridge.agentHost.queue.isHeld("s1"), false);
  await restarted.bridge.attach("s1");
  assert.equal(restarted.prompts.length, 0, "reconciled delivery never runs a second turn");
});

test("restart after persistence removes the delivered row without duplicating a prompt", async () => {
  const host = fakeHost();
  const first = bridgeFor(host);
  await first.bridge.agentHost.start();
  const { queued, record } = await queueSendNow(host, first);
  host.messages.add(record.steeringMessageId);

  const restarted = bridgeFor(host);
  await restarted.bridge.agentHost.start();
  await restarted.bridge.attach("s1");
  assert.equal(host.queue.has(queued.id), false);
  assert.equal(restarted.bridge.queue.list("s1").length, 0);
  assert.equal(restarted.prompts.length, 0);
});

test("an unconfirmed pending append pauses attachment until it settles", async () => {
  const host = fakeHost();
  const first = bridgeFor(host);
  await first.bridge.agentHost.start();
  const { queued, record } = await queueSendNow(host, first);

  let pending = true;
  const restarted = bridgeFor(host, {
    hasPendingTranscriptMessage: async (_sessionId, messageId) => pending && messageId === record.steeringMessageId,
  });
  await restarted.bridge.agentHost.start();
  await assert.rejects(restarted.bridge.attach("s1"), (error) => error.errorCode === "AGENT_UNAVAILABLE");
  assert.equal(restarted.bridge.agentHost.queue.isHeld("s1"), true);
  assert.equal(await restarted.bridge.agentHost.queue.list("s1").length, 1);

  pending = false;
  host.messages.add(record.steeringMessageId);
  await restarted.bridge.retryPendingQueueAttachment("s1");
  assert.equal(host.queue.has(queued.id), false);
  assert.equal(restarted.bridge.queue.list("s1").length, 0);
  assert.equal(restarted.bridge.agentHost.queue.isHeld("s1"), false);
});

test("an uncertain promoted row stays removable and resumes the remaining queue", async () => {
  const host = fakeHost();
  const fixture = bridgeFor(host);
  await fixture.bridge.agentHost.start();
  const { queued, record } = await queueSendNow(host, fixture);
  await fixture.bridge.failPromotedDeliveryPersistence("s1", record.steeringMessageId);
  assert.deepEqual(fixture.bridge.queue.list("s1").map((entry) => entry.deliveryUncertain), [true]);

  await fixture.bridge.queue.remove(queued.id);
  assert.equal(host.queue.has(queued.id), false);
  assert.equal(fixture.bridge.queue.list("s1").length, 0);
  assert.equal(fixture.bridge.agentHost.queue.isHeld("s1"), false);
});
