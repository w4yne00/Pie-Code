#!/usr/bin/env node
/** Production sidecar transport + isolated Host + local SSE provider.
 * An idle session's runtime is released, a running one is kept, and the
 * released session's next turn rebuilds from its transcript and sends the
 * provider the same request prefix a kept runtime would, so prompt caching
 * still applies. The Desktop event persistence and durable outbox run against
 * the isolated Host.
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AgentSidecar } from "../packages/host-runtime/dist/agent-sidecar.js";
import { DEEPSEEK_MODELS } from "../packages/agent-runtime/node_modules/@earendil-works/pi-ai/dist/providers/deepseek.models.js";
import { modelConfigFromPi } from "../packages/agent-runtime/dist/model-capabilities.js";
import { PROTOCOL_VERSION } from "../packages/shared/dist/protocol.js";
import { summarizeMessageUsage } from "../packages/shared/dist/model-statistics.js";
import { withScenario } from "./e2e/fixture.mjs";
import { resolveHostBinary } from "./e2e/host.mjs";
import { createSession } from "./e2e/session.mjs";

register(new URL("../apps/desktop/test/helpers/ts-import-hooks.mjs", import.meta.url));
const { createEventPersistence } = await import("../apps/desktop/electron/main/runtime/event-persistence.ts");
const { createSessionCoordination } = await import("../apps/desktop/electron/main/runtime/session-coordination.ts");
const { PersistenceOutbox } = await import("../apps/desktop/electron/main/persistence-outbox.ts");

const root = await mkdtemp(join(tmpdir(), "pie-idle-release-e2e-"));
const requests = [];
const replies = [];
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  requests.push(JSON.parse(body));
  const reply = replies.shift() ?? { text: "Done." };
  if (reply.hold) await reply.hold;
  if (reply.rateLimit) {
    res.writeHead(429, { "retry-after-ms": "1" });
    res.end("Rate limited");
    return;
  }
  const deltas = [
    { role: "assistant", reasoning_content: reply.reasoning ?? "Thinking it over." },
    reply.tool
      ? {
          tool_calls: [
            {
              index: 0,
              id: reply.tool.id,
              type: "function",
              function: { name: reply.tool.name, arguments: JSON.stringify(reply.tool.args) },
            },
          ],
        }
      : { content: reply.text },
  ];
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const delta of deltas) {
    res.write(`data: ${JSON.stringify({ id: "fixture", model: "fixture", choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
  }
  res.write(`data: ${JSON.stringify({
    id: "fixture",
    model: "fixture",
    choices: [{ index: 0, delta: {}, finish_reason: reply.failure ?? (reply.tool ? "tool_calls" : "stop") }],
    usage: reply.usage ?? { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  })}\n\n`);
  res.end("data: [DONE]\n\n");
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
const model = Object.values(DEEPSEEK_MODELS).find((candidate) => candidate.id === "deepseek-flash");
if (!model) throw new Error("Missing published Flash model");
const provider = {
  id: "fixture",
  name: "Flash fixture",
  modelId: model.id,
  baseUrl: model.baseUrl,
  modelConfig: modelConfigFromPi(model),
  apiKey: "fixture",
  authKind: "api_key",
  supportsReasoning: true,
  supportedThinkingLevels: ["high"],
};
const fetchHook = join(root, "fixture-fetch.mjs");
await writeFile(
  fetchHook,
  `const fetch = globalThis.fetch; globalThis.fetch = (url, init) => {
  if (String(url) !== "https://api.deepseek.com/chat/completions") throw new Error("Unexpected fixture endpoint");
  return fetch(${JSON.stringify(baseUrl)}, init);
};`,
);

try {
  await withScenario("E2E-sidecar-idle-release", async ({ host, workspace, dataDir }) => {
    await writeFile(join(workspace, "notes.txt"), "Release idle runtimes after thirty minutes.\n");
    let stderr = "";
    const turns = new Map();
    const persistenceErrors = [];
    const activeTurns = new Map();
    const coordination = createSessionCoordination({
      activeTurns, getMainWindow: () => null, getViewingSessionId: () => null,
    });
    const outbox = new PersistenceOutbox(dataDir, (...entry) => persistenceErrors.push(entry));
    const hostPort = { call: host.call.bind(host), isAvailable: () => true };
    const eventPersistence = createEventPersistence({
      runtimeState: { host: hostPort },
      activeTurns,
      steeringReplies: new Set(),
      completionNoticeTurns: new Set(),
      activeToolCalls: new Map(),
      activeToolCallKey: coordination.activeToolCallKey,
      approvedExecutionIdsBySession: new Map(),
      approvedExecutionTurns: new Map(),
      pendingExecutionFinishes: new Map(),
      planSubmissionTurnIds: new Set(),
      planSubmissionTurnKey: coordination.planSubmissionTurnKey,
      inflightCheckpointer: { observe() {}, flush: async () => {}, settleIf() {} },
      persistenceOutbox: outbox,
      addActiveTurnUsage: coordination.addActiveTurnUsage,
      logger: { app: (_scope, level, ...entry) => {
        if (level === "warn" || level === "error") persistenceErrors.push(entry);
      } },
      finishTurn: async () => {},
      isStaleTerminalEvent: coordination.isStaleTerminalEvent,
      transcriptRewrite: coordination,
      finishApprovedExecution: async () => {},
      emitAgentEvent() {},
    });
    const sidecar = new AgentSidecar({
      launch: {
        command: process.execPath,
        args: [fileURLToPath(new URL("../packages/agent-runtime/dist/sidecar.js", import.meta.url))],
        cwd: workspace,
        env: { ...process.env, NODE_OPTIONS: `--import=${fetchHook}`, PI_DESKTOP_IDLE_RUNTIME_PROBE: "1" },
      },
      onStderr: (chunk) => { stderr += chunk; },
    });
    sidecar.setHost({ call: host.call.bind(host), onNotification: () => () => {}, onExit: () => () => {} });
    sidecar.onNotification((method, envelope) => {
      if (method !== "agent.event") return;
      const { event, turnId, sessionId } = envelope;
      const turn = turns.get(turnId);
      if (event.type === "error") turn?.errors.push(event.error);
      eventPersistence.persistAgentEvent(envelope);
      if (event.type === "tool_end") turn?.toolResults.push(event);
      if (event.type === "agent_end") turn?.resolve();
    });
    const params = (sessionId) => ({
      sessionId,
      mode: "agent",
      provider,
      thinkingLevel: "high",
      projectPath: workspace,
      commandShell: { id: "bash", label: "Bash", dialect: "posix", available: true, isDefault: true },
    });
    const start = async (sessionId, id, content, execution) => {
      const { turnId } = await host.call("session.beginTurn", { sessionId });
      if (!execution) await host.call("session.appendMessage", {
        sessionId,
        turnId,
        message: { id, role: "user", content, createdAt: new Date().toISOString() },
      });
      activeTurns.set(sessionId, turnId);
      coordination.recordTurnStart(sessionId, turnId);
      const turn = { errors: [], toolResults: [], from: requests.length };
      let timer;
      turn.ended = new Promise((resolve, reject) => {
        turn.resolve = resolve;
        timer = setTimeout(
          () => reject(new Error(`Turn timed out: ${JSON.stringify(turn.errors)}\n${stderr}`)),
          20_000,
        );
      }).finally(() => clearTimeout(timer));
      turns.set(turnId, turn);
      if (execution) {
        await sidecar.call("agent.executeApprovedPlan", { ...params(sessionId), turnId, execution });
      } else {
        await sidecar.call("agent.prompt", { ...params(sessionId), turnId, userMessageId: id, content });
      }
      turn.finish = async () => {
        await turn.ended;
        await eventPersistence.flush();
        await outbox.flush(() => hostPort);
        assert.equal(outbox.size(), 0);
        assert.deepEqual(persistenceErrors, []);
        assert.deepEqual(turn.errors, [], JSON.stringify(turn.errors));
        assert.equal(turn.toolResults.filter((event) => event.isError).length, 0, JSON.stringify(turn.toolResults));
        const usage = coordination.activeTurnUsages.get(sessionId);
        await host.call("session.endTurn", {
          turnId,
          status: "completed",
          createNotification: false,
          ...(usage ? { usage } : {}),
        });
        activeTurns.delete(sessionId);
        coordination.activeTurnUsages.delete(sessionId);
        turns.delete(turnId);
        return requests.slice(turn.from);
      };
      return turn;
    };
    const prompt = async (sessionId, id, content) => (await start(sessionId, id, content)).finish();
    const runtimeCount = async () => (await sidecar.call("sidecar.health", {})).runtimes;
    const releaseIdle = async () => (await sidecar.call("agent.testReleaseIdleRuntimes", {})).released;
    const waitFor = async (predicate, label, timeoutMs = 10_000) => {
      const deadline = Date.now() + timeoutMs;
      while (!predicate()) {
        if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}\n${stderr}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    const readTurn = (callId) => [
      { tool: { id: callId, name: "Read", args: { path: "notes.txt" } }, reasoning: "Read the notes first." },
      { text: "The notes say to release idle runtimes.", reasoning: "Summarize them." },
    ];
    // Every request of a session extends the one before it byte for byte and
    // declares the same tools: what a provider prompt cache needs to hit.
    const assertCachePrefix = (label, earlier, later) => {
      assert.deepEqual(later.tools, earlier.tools, `${label}: tool declarations changed`);
      assert.deepEqual(
        later.messages.slice(0, earlier.messages.length),
        earlier.messages,
        `${label}: the request no longer extends the previous one`,
      );
    };

    const released = (await createSession(host, workspace, "Released runtime")).id;
    try {
      const kept = (await createSession(host, workspace, "Kept runtime")).id;
      replies.push(...readTurn("call-kept"));
      const keptFirst = await prompt(kept, "kept-1", "What do the notes say?");
      replies.push({ text: "Thirty minutes." });
      const keptSecond = await prompt(kept, "kept-2", "How long?");
      assertCachePrefix("kept runtime", keptFirst.at(-1), keptSecond[0]);
      assert.equal(await runtimeCount(), 1);

      replies.push({ rateLimit: true }, {
        failure: "network_error", text: "Partial",
        usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 },
      }, ...readTurn("call-released"));
      const releasedFirst = await prompt(released, "released-1", "What do the notes say?");
      assert.equal(releasedFirst.length, 4, "the tool turn follows unmetered and metered failures");
      let unblock;
      replies.push({ text: "Still working.", hold: new Promise((resolve) => { unblock = resolve; }) });
      const busy = await start(kept, "kept-3", "Anything else?");
      assert.deepEqual(
        (await releaseIdle()).sort(),
        [released],
        "the idle session is released and the one with a running turn is kept",
      );
      await waitFor(() => new RegExp(`\\[runtime\\] released idle ${released} after \\d+s`).test(stderr), "idle release log");
      assert.equal(await runtimeCount(), 1);
      unblock();
      await busy.finish();
      console.log("PASS: an idle runtime is released while a running one is kept");

      replies.push({ text: "Thirty minutes." });
      const releasedSecond = await prompt(released, "released-2", "How long?");
      assert.equal(await runtimeCount(), 2, "the released session rebuilt its runtime");
      assertCachePrefix("released runtime", releasedFirst.at(-1), releasedSecond[0]);
      assert.equal(
        releasedSecond[0].messages.length,
        keptSecond[0].messages.length,
        "the rebuilt runtime sends the same history a kept runtime does",
      );
      assert.match(JSON.stringify(releasedSecond[0].messages), /reasoning_content/);
      console.log("PASS: the released session's next turn extends its earlier request, so prompt caching still applies");

      const waiting = (await createSession(host, workspace, "Waiting for approval")).id;
      const beforeApproval = host.matchingNotifications("permissions.request").length;
      replies.push(
        {
          tool: {
            id: "call-waiting-approval",
            name: "Write",
            args: { path: "approved.txt", content: "Approved write.\n" },
          },
          reasoning: "The write needs approval.",
        },
        { text: "Wrote the approved file." },
      );
      const pending = await start(waiting, "waiting-1", "Write approved.txt.");
      await waitFor(
        () => host.matchingNotifications("permissions.request").length > beforeApproval,
        "tool approval request",
      );
      const approval = host.matchingNotifications("permissions.request")[beforeApproval];
      const releasedDuringApproval = await releaseIdle();
      assert.equal(
        releasedDuringApproval.includes(waiting),
        false,
        "a session waiting for tool approval must keep its runtime",
      );
      assert.equal(await runtimeCount(), 1);
      for (const mode of ["trash", "purge"]) {
        await assert.rejects(
          host.call("plugin.session.delete", { pluginId: "fixture", scope: "all", sessionId: waiting, mode }),
          { errorCode: "CONFLICT" },
        );
      }
      await host.call("permissions.resolve", {
        requestId: approval.params.requestId,
        decision: "allow-once",
      });
      await pending.finish();
      assert.equal(await readFile(join(workspace, "approved.txt"), "utf8"), "Approved write.\n");
      assert.ok((await releaseIdle()).includes(waiting));
      replies.push({ text: "The file is still present." });
      await prompt(waiting, "waiting-followup", "Confirm the earlier write.");
      const writeHistory = (await host.call("session.get", { id: waiting })).session.messages;
      assert.equal(writeHistory.filter((row) => row.role === "tool" && row.toolName === "Write").length, 1);
      assert.equal((await host.call("session.usageCost", { sessionId: waiting })).requestCount, 3);
      assert.equal(await readFile(join(workspace, "approved.txt"), "utf8"), "Approved write.\n");
      console.log("PASS: approval stays live and a resumed session records its write and usage once");

      const planned = (await createSession(host, workspace, "Approved plan")).id;
      replies.push({ text: "Finished the approved work." });
      const [planRequest] = await (await start(planned, undefined, undefined, {
        id: "execution-fixture", proposalId: "proposal-fixture", sessionId: planned,
        kind: "plan", plan: "# Keep the approved instructions", title: "Fixture plan",
        question: "Proceed?", artifact: { relativePath: ".pi/plan/fixture.md", sha256: "fixture", sizeBytes: 32 },
        targetPermissionMode: "auto", state: "running",
      })).finish();
      assert.equal((await releaseIdle()).includes(planned), false);
      replies.push({ text: "The plan was retained." });
      const [planFollowup] = await prompt(planned, "plan-followup", "Which plan did you run?");
      assertCachePrefix("approved plan", planRequest, planFollowup);
      console.log("PASS: an approved plan retains its hidden execution instructions");

      const compacted = (await createSession(host, workspace, "Compacted session")).id;
      const checkpoint = {
        id: "checkpoint", throughMessageId: "before-checkpoint", summary: "Persisted checkpoint fixture",
        tokensBefore: 40, createdAt: new Date().toISOString(),
      };
      await host.call("session.appendMessage", {
        sessionId: compacted,
        message: { id: checkpoint.throughMessageId, role: "user", content: "Summarized history", createdAt: checkpoint.createdAt },
      });
      await host.call("session.appendCompaction", { sessionId: compacted, compaction: checkpoint });
      replies.push({ text: "Read the checkpoint." });
      const [beforeRelease] = await prompt(compacted, "checkpoint-first", "Read the summary.");
      assert.match(JSON.stringify(beforeRelease.messages), /Persisted checkpoint fixture/);
      assert.ok((await releaseIdle()).includes(compacted));
      replies.push({ text: "Still using the checkpoint." });
      const [afterRelease] = await prompt(compacted, "checkpoint-next", "Keep going.");
      assertCachePrefix("compacted session", beforeRelease, afterRelease);
      console.log("PASS: the persisted compaction checkpoint survives eviction");

      const background = (await createSession(host, workspace, "Background Bash")).id;
      await host.call("session.configure", { id: background, mode: "agent", permissionMode: "auto" });
      replies.push(
        { tool: { id: "start-background", name: "Bash", args: { command: "sleep 300", runInBackground: true } } },
        { text: "Background Bash is running." },
      );
      await prompt(background, "bash-start", "Start background Bash.");
      const jobs = (await host.call("backgroundTasks.list")).tasks;
      const job = jobs.find((task) => task.sessionId === background);
      assert.ok(job, "the real Host started a background Bash job");
      assert.ok((await releaseIdle()).includes(background));
      assert.equal((await host.call("backgroundJobs.wait", { sessionId: background, id: job.id })).state, "running");
      const held = Promise.withResolvers();
      const expectedRequest = requests.length + 1;
      replies.push({ text: "Graceful Stop settles the active turn.", hold: held.promise });
      const interrupted = await start(background, "bash-graceful-stop", "Continue while the job runs.");
      await waitFor(() => requests.length >= expectedRequest, "provider request before Stop");
      try {
        assert.equal((await sidecar.call("agent.stop", { sessionId: background })).requested, true);
      } finally {
        held.resolve();
      }
      await interrupted.finish();
      assert.equal((await host.call("backgroundJobs.wait", { sessionId: background, id: job.id })).state, "running");
      replies.push(
        { tool: { id: "stop-background", name: "TaskStop", args: { job: { kind: "bash", id: job.id } } } },
        { text: "Background Bash stopped." },
      );
      await prompt(background, "bash-stop", "Stop the background Bash job.");
      assert.notEqual((await host.call("backgroundJobs.wait", { sessionId: background, id: job.id })).state, "running");
      console.log("PASS: background Bash survives eviction and the rebuilt runtime can stop it");
    } finally {
      await sidecar.dispose();
      await eventPersistence.flush();
    }

    await host.restart(PROTOCOL_VERSION);
    const stored = await host.call("session.get", { id: released, messageLimit: 200 });
    const rows = stored.session?.messages ?? [];
    assert.equal(new Set(rows.map((row) => row.id)).size, rows.length, "the rebuild duplicated transcript rows");
    assert.equal(rows.filter((row) => row.role === "user").length, 2);
    assert.equal(rows.filter((row) => row.role === "assistant").length, 3);
    assert.equal(rows.filter((row) => row.role === "tool").length, 1);
    const usage = await host.call("session.usageCost", { sessionId: released });
    assert.equal(usage.turnCount, 2);
    assert.equal(usage.requestCount, 4);
    const [retried, continued, reopened] = rows.filter((row) => row.role === "assistant");
    assert.deepEqual(
      [retried.retryUsage, retried.usage, continued.usage, reopened.usage].map(
        (report) => [report?.inputTokens, report?.outputTokens, report?.totalTokens],
      ),
      [[7, 2, 9], [10, 5, 15], [10, 5, 15], [10, 5, 15]],
      "the failed attempt survives separately from the successful requests",
    );
    const timeline = await host.call("plugin.usage.listTurns", { pluginId: "fixture", sessionId: released });
    assert.deepEqual(
      timeline.turns.map((turn) => [turn.inputTokens, turn.outputTokens]),
      [[27, 12], [10, 5]],
      "the tool continuation and reopened turn each retain their exact totals",
    );
    assert.deepEqual(
      timeline.turns.reduce(([input, output], turn) => [input + turn.inputTokens, output + turn.outputTokens], [0, 0]),
      [37, 17],
      "session totals include each metered request exactly once",
    );
    const sessionUsage = summarizeMessageUsage(rows);
    assert.deepEqual(
      [sessionUsage?.inputTokens, sessionUsage?.outputTokens, sessionUsage?.totalTokens],
      [37, 17, 54],
      "the production session summary matches the reopened timeline",
    );
    console.log("PASS: metered retry and continuation usage reconcile after Host restart");
  }, resolveHostBinary(), root, PROTOCOL_VERSION);
} finally {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(root, { recursive: true, force: true });
}
