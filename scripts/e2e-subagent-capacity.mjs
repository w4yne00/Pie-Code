import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
const admitted = deferred();
const statuses = new Map();
const requests = [];
let active = 0;
let peak = 0;
let parentRequests = 0;
let sequence = 0;
function respond(res, calls, content = "Finished") {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const chunk = (delta, finishReason) => res.write(`data: ${JSON.stringify({
    id: `capacity-${++sequence}`, object: "chat.completion.chunk", created: 1,
    model: "fixture-model", choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`);
  chunk(calls ? { role: "assistant", tool_calls: calls.map((id, index) => ({
    index, id: `task_${id}`, type: "function", function: {
      name: "Task", arguments: JSON.stringify({ agent: "explorer", task: `work ${id}` }),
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
    respond(res, parentRequests++ === 0 ? ["A", "B", "C"] : undefined);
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
const runtime = new DesktopAgentRuntime({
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
});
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
  console.log(JSON.stringify({ ok: true, peak, queued: 1, inheritedModel: "fixture-model" }));
} finally {
  for (const gate of Object.values(gates)) gate.resolve();
  await runtime.dispose();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(projectPath, { recursive: true, force: true });
}
