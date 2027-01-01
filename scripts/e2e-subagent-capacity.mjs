import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Host, resolveHostBinary } from "./e2e/host.mjs";
import { taskMessageSnapshot } from "../packages/agent-runtime/dist/delegation-message.js";
import { DesktopAgentRuntime } from "../packages/agent-runtime/dist/runtime.js";

// The model is a loopback fixture. The runtime and provider transport are real.
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
const timeout = async (promise, description) => {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out: ${description}`)), 15_000);
    })]);
  } finally {
    clearTimeout(timer);
  }
};
const gates = Object.fromEntries(["A", "B", "C"].map((id) => [id, deferred()]));
const started = Object.fromEntries(["A", "B", "C"].map((id) => [id, deferred()]));
let admitted = deferred();
const statuses = new Map();
const requests = [];
let active = 0;
let peak = 0;
let parentRequests = 0;
let recoveryParentRequests = 0;
let sequence = 0;
let recoveryId;
let recoveryResult;
const recoveryEvents = [];
function respond(res, calls, content = "Finished") {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const chunk = (delta, finishReason) => res.write(`data: ${JSON.stringify({
    id: `capacity-${++sequence}`, object: "chat.completion.chunk", created: 1,
    model: "fixture-model", choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`);
  chunk(calls ? { role: "assistant", tool_calls: calls.map((id, index) => ({
    index, id: `task_${id}`, type: "function", function: {
      name: "Task", arguments: JSON.stringify(id === "RECOVER"
        ? { agent: "explorer", task: "Continue the interrupted task.", resume: recoveryId }
        : { agent: "explorer", task: `work ${id}` }),
    },
  })) } : { role: "assistant", content }, null);
  chunk({}, calls ? "tool_calls" : "stop");
  res.end("data: [DONE]\n\n");
}
const server = createServer(async (req, res) => {
  let raw = "";
  for await (const part of req) raw += part;
  const body = JSON.parse(raw);
  const worker = body.messages.some((message) =>
    message.role === "system" && JSON.stringify(message.content).includes("CAPACITY_WORKER_FIXTURE"));
  if (!worker) {
    const recovering = JSON.stringify(body.messages).includes("Continue the interrupted task.");
    respond(res, recoveryId && recovering ? (recoveryParentRequests++ === 0 ? ["RECOVER"] : undefined)
      : (parentRequests++ === 0 ? ["A", "B", "C"] : undefined));
    return;
  }
  const user = body.messages.find((message) => message.role === "user");
  const id = ["A", "B", "C"].find((item) => JSON.stringify(user?.content).includes(`work ${item}`));
  if (!id) throw new Error("Unexpected worker request");
  requests.push({ id, model: body.model });
  active += 1;
  peak = Math.max(peak, active);
  started[id].resolve();
  await gates[id].promise;
  active -= 1;
  respond(res, undefined, `Result ${id}`);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const projectPath = await mkdtemp(join(tmpdir(), "pi-capacity-"));
const host = new Host(resolveHostBinary(), join(projectPath, "host"));
const options = {
  sessionId: "capacity-session", mode: "agent", thinkingLevel: "off", projectPath,
  provider: { id: "fixture", name: "Fixture", modelId: "fixture-model",
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: "", authKind: "none",
    apiStyle: "openai-chat", supportsReasoning: false, supportedThinkingLevels: ["off"] },
  commandShell: { id: "bash", label: "Bash", dialect: "posix", available: true, isDefault: true },
  subagents: [{ name: "explorer", description: "Fixture worker", prompt: "CAPACITY_WORKER_FIXTURE",
    tools: ["Read"], source: "user" }],
  host: { onNotification: () => () => {}, call: async () => ({}) },
  onEvent: ({ event, parentToolCallId }) => {
    if (!parentToolCallId && event.type === "tool_end" && event.toolCallId.startsWith("task_")) {
      statuses.set(event.toolCallId, event.result.details.status);
      if (statuses.size === 3) admitted.resolve();
    }
  },
};
const runtime = new DesktopAgentRuntime(options);
let recovered;
let interrupted;
try {
  const completion = runtime.prompt("Start three independent tasks.");
  await timeout(Promise.all([admitted.promise, started.A.promise, started.B.promise]), "two workers and queued task");
  assert.deepEqual([...statuses.values()].sort(), ["queued", "running", "running"]);
  assert.equal(requests.length, 2);
  gates.A.resolve();
  await timeout(started.C.promise, "queued worker admission");
  gates.B.resolve();
  gates.C.resolve();
  await timeout(completion, "parent completion");
  assert.equal(peak, 2);
  assert.deepEqual(requests.map(({ model }) => model), ["fixture-model", "fixture-model", "fixture-model"]);
  await runtime.dispose();
  // Persist the live Task rows before interruption. Disconnect the Host
  // before disposal so graceful cancellation cannot overwrite the crash state.
  await host.start();
  const { session } = await host.call("session.create", { title: "Queue recovery", mode: "agent", projectPath });
  const starts = new Map();
  const messages = [];
  for (const id of ["A", "B", "C"]) { gates[id] = deferred(); started[id] = deferred(); }
  admitted = deferred();
  statuses.clear();
  parentRequests = 0;
  interrupted = new DesktopAgentRuntime({ ...options, sessionId: session.id, onEvent: (envelope) => {
    options.onEvent(envelope);
    const { event, parentToolCallId, turnId, ts } = envelope;
    if (parentToolCallId) return;
    if (event.type === "tool_start" && event.toolName === "Task") {
      starts.set(event.toolCallId, { toolName: event.toolName, args: event.args, startedAt: ts });
    }
    if (event.type === "tool_end" && starts.has(event.toolCallId)) {
      const message = taskMessageSnapshot({
        ...starts.get(event.toolCallId), toolCallId: event.toolCallId,
        endedAt: ts, result: event.result, toolUsage: event.toolUsage,
      });
      messages.push({ sessionId: session.id, turnId, message });
    }
  } });
  const interruptedCompletion = interrupted.prompt("Start three more tasks.").catch(() => {});
  await timeout(Promise.all([admitted.promise, started.A.promise, started.B.promise]), "interrupted queue");
  assert.equal(requests.length, 5, "the third worker must still be queued");
  for (const row of messages) await host.call("session.appendMessage", row);
  await host.stop();
  await timeout(interrupted.dispose(), "interrupt runtime");
  for (const gate of Object.values(gates)) gate.resolve();
  await interruptedCompletion;
  await host.start();
  const { session: restored } = await host.call("session.get", { id: session.id });
  const tasks = restored.messages.filter((row) => row.toolName === "Task");
  assert.equal(tasks.length, 3);
  const queued = tasks.filter((row) => row.toolResult?.details?.status === "queued");
  assert.equal(queued.length, 1);
  assert.equal(queued[0].toolArgs.task, "work C");
  recoveryId = queued[0].toolResult.details.delegationId;
  assert.ok(recoveryId);
  parentRequests = 0;
  recovered = new DesktopAgentRuntime({ ...options, sessionId: session.id, history: restored.messages, onEvent: ({ event }) => {
    recoveryEvents.push(event);
    if (event.type === "tool_end" && event.toolCallId === "task_RECOVER") recoveryResult = event.result;
  } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests.length, 5, "recovery must not start work before an explicit request");
  await timeout(recovered.prompt("Continue the interrupted task."), "explicit recovery");
  assert.ok(recoveryResult?.details?.delegationId && ["running", "queued"].includes(recoveryResult.details.status),
    `explicit continuation must start: ${JSON.stringify(recoveryResult)}`);
  assert.equal(requests.length, 6, JSON.stringify({ recoveryResult, recoveryEvents }));
  assert.equal(requests[5].id, "C", "recovery preserves the queued task brief");
  assert.equal(requests[5].model, "fixture-model");
  console.log(JSON.stringify({ ok: true, peak, queued: 1, inheritedModel: "fixture-model", recovery: "host-restart-manual" }));
} finally {
  for (const gate of Object.values(gates)) gate.resolve();
  await runtime.dispose();
  await interrupted?.dispose();
  await recovered?.dispose();
  await host.stop();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(projectPath, { recursive: true, force: true });
}
