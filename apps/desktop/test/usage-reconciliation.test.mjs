import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const {
  assistantTurnResponseDuration,
  assistantTurnResponseOutputIsEstimated,
  assistantTurnResponseOutputTokens,
  assistantTurnUsage,
  buildTranscriptEntries,
} = await import("../src/lib/assistant-turns.ts");
const { getAssistantTurnSummary } = await import("../src/lib/transcript-summary.ts");
const { latestTurnContextInspector } = await import("../src/lib/latest-turn-context.ts");
const {
  addUsage,
  summarizeMessageUsage,
  summarizeModelCalls,
} = await import("@pi-desktop/shared");
const {
  calculateTokenRate,
  settleStoppedAssistantMetrics,
} = await import("../src/lib/context-usage.ts");
const { loadEarlierSessionTiming } = await import("../src/lib/session-timing.ts");

const providerModels = {
  provider: [
    {
      modelId: "catalog-model",
      displayName: "Catalog model",
      providerId: "provider",
      contextWindow: 256_000,
      capabilities: ["text"],
      source: "discovered",
    },
  ],
};
const providers = [{ id: "provider", contextWindow: 64_000, models: [] }];

const placeholder = "[reasoning not retained for this turn]";
const fixedCost = { input: 0.001, output: 0.002, cacheRead: 0.0001, cacheWrite: 0.0002, total: 0.0033 };
const fixedUsage = (operationId, reason, durationMs, options = {}) => ({
  operationId,
  usageOrigin: "pi",
  providerId: "provider",
  modelId: "catalog-model",
  aggregation: "operation",
  inputTokens: 100,
  outputTokens: 40,
  cacheReadTokens: 20,
  cacheWriteTokens: 5,
  reasoningTokens: 10,
  totalTokens: 165,
  costStatus: "estimated",
  cost: fixedCost,
  modelCall: { durationMs, firstTokenMs: Math.round(durationMs / 4), stopReason: reason },
  ...options,
});

function message(id, role, content, extra = {}) {
  return {
    id,
    role,
    content,
    createdAt: "2026-10-01T00:00:00.000Z",
    providerId: "provider",
    modelId: "catalog-model",
    ...extra,
  };
}

test("fixed-metering transcript fixture reconciles request, turn and session scopes", async () => {
  const normalUsage = fixedUsage("op-normal", "stop", 600);
  const reasoningUsage = fixedUsage("op-reasoning", "toolUse", 400);
  // Filtered replay placeholders keep their provider report even though no row renders.
  const filteredUsage = fixedUsage("op-filtered", "toolUse", 500, {
    cacheReadTokens: undefined,
    reasoningTokens: undefined,
    aggregation: "operation",
  });
  const interrupted = settleStoppedAssistantMetrics(
    message("interrupted", "assistant", "partial answer", {
      status: "aborted",
      createdAt: "2026-10-01T00:00:10.000Z",
    }),
    Date.parse("2026-10-01T00:00:10.300Z"),
  );

  const messages = [
    message("u1", "user", "Investigate"),
    message("normal", "assistant", "Done", {
      status: "complete",
      responseDurationMs: 600,
      providerWaitMs: 200,
      modelStreamDurationMs: 400,
      usage: normalUsage,
    }),
    message("tool-1", "tool", "ok", { toolName: "Read", toolCallId: "c1" }),
    message("reasoning", "assistant", "", {
      thinking: "Plan the edit",
      status: "complete",
      responseDurationMs: 400,
      usage: reasoningUsage,
    }),
    message("tool-2", "tool", "ok", { toolName: "Edit", toolCallId: "c2" }),
    message("filtered", "assistant", "", {
      thinking: placeholder,
      status: "complete",
      responseDurationMs: 500,
      usage: filteredUsage,
    }),
    message("missing", "assistant", "Provider returned no metering", {
      status: "complete",
    }),
    interrupted,
  ];

  const { entries, visible } = buildTranscriptEntries(messages);
  assert.deepEqual(visible.map((row) => row.id), [
    "u1",
    "normal",
    "tool-1",
    "reasoning",
    "tool-2",
    "missing",
    "interrupted",
  ]);
  const turn = entries.find((entry) => entry.kind === "assistant-turn");
  assert.ok(turn);
  // The filtered placeholder reply is aggregated without adding a rendered row.
  assert.equal(JSON.stringify(turn.parts).includes("filtered"), false);

  const summary = getAssistantTurnSummary(turn);
  const request = latestTurnContextInspector(messages, providerModels, providers);
  assert.ok(request);

  // Request scope: newest settled usage-bearing message (the filtered reply),
  // skipping the wait and the later usage-less rows.
  assert.equal(request.usage.operationId, "op-filtered");
  assert.equal(request.usage.totalTokens, 165);
  assert.equal(request.turnUsage.totalTokens, 495);
  assert.equal(request.usage.cacheReadTokens, undefined);
  assert.equal(request.usage.reasoningTokens, undefined);

  // Turn scope matches the capsule aggregate: normal + reasoning-only + filtered.
  assert.equal(summary.usage?.totalTokens, 495);
  assert.equal(summary.usage?.outputTokens, 120);
  assert.equal(summary.usage?.operations?.length, 3);
  assert.deepEqual(
    summary.usage?.operations?.map((operation) => operation.operationId),
    ["op-normal", "op-reasoning", "op-filtered"],
  );
  // Missing provider fields are not backfilled as zero.
  assert.equal(summary.usage?.reasoningTokens, undefined);
  assert.equal(assistantTurnUsage(turn)?.totalTokens, 495);
  // Timing and output include the stopped reply's estimate and mark it as such.
  assert.equal(summary.responseDurationMs, 600 + 400 + 500 + 300);
  assert.equal(summary.responseOutputTokens, 124);
  assert.equal(summary.responseOutputEstimated, true);
  assert.equal(assistantTurnResponseOutputIsEstimated(turn), true);
  assert.equal(assistantTurnResponseDuration(turn), 1_800);
  assert.equal(assistantTurnResponseOutputTokens(turn), 124);
  const throughput = calculateTokenRate(
    summary.responseOutputTokens,
    summary.responseDurationMs,
    summary.responseOutputEstimated ? undefined : summary.usage,
  );
  assert.equal(throughput, Math.round(summary.responseOutputTokens / 1.8));

  const calls = summarizeModelCalls(summary.usage);
  assert.equal(calls?.count, 3);
  assert.equal(calls?.durationMs, 1_500);
  assert.equal(calls?.complete, false);
  assert.deepEqual(Object.fromEntries(calls?.reasons ?? []), { stop: 1, toolUse: 2 });

  // Session scope reuses the paged history read and counts replayed operations once.
  const older = fixedUsage("op-older", "stop", 200, {
    inputTokens: 10,
    outputTokens: 5,
    cacheReadTokens: undefined,
    cacheWriteTokens: undefined,
    reasoningTokens: undefined,
    totalTokens: 15,
  });
  const pages = new Map([
    [2, {
      messages: [
        { role: "assistant", status: "complete", usage: older },
        { role: "assistant", status: "complete", usage: normalUsage },
      ],
      messageStart: 1,
      hasMoreBefore: true,
    }],
    [1, {
      messages: [
        { role: "assistant", status: "complete", usage: normalUsage },
        { role: "assistant", status: "complete", usage: reasoningUsage },
      ],
      messageStart: 0,
      hasMoreBefore: false,
    }],
  ]);
  const earlier = await loadEarlierSessionTiming(2, async (options) => pages.get(options.messageBefore) ?? null);
  assert.equal(earlier.usage?.operations?.length, 3);
  assert.equal(earlier.usage?.totalTokens, 15 + 165 + 165);
  const session = summarizeMessageUsage(messages, earlier.usage);
  assert.equal(session?.totalTokens, 495 + 15);
  assert.deepEqual(
    session?.operations?.map((operation) => operation.operationId),
    ["op-older", "op-normal", "op-reasoning", "op-filtered"],
  );
  // Restart/replay: repeating the same snapshot and a duplicate operation is stable.
  assert.deepEqual(summarizeMessageUsage(messages, session), session);
  const replayed = addUsage(session, normalUsage);
  assert.equal(replayed?.totalTokens, 510);
  assert.deepEqual(replayed?.operations, session?.operations);
});

test("a metered retry counts once in turn and session scopes across reload", async () => {
  const failed = fixedUsage("failed", "error", 600, { inputTokens: 10, outputTokens: 5, totalTokens: 15 });
  const final = fixedUsage("final", "stop", 600, { inputTokens: 15, outputTokens: 5, totalTokens: 20 });
  const user = message("user", "user", "Say ready.");
  const response = message("reply", "assistant", "Ready.", {
    status: "complete", usage: final, retryUsage: failed, responseDurationMs: 600,
  });
  const messages = [user, response];
  const render = latestTurnContextInspector(messages, providerModels, providers);
  assert.equal(render.usage.totalTokens, 20);
  assert.equal(render.turnUsage.totalTokens, 35);
  assert.deepEqual(Object.fromEntries(summarizeModelCalls(render.turnUsage).reasons), { error: 1, stop: 1 });

  const persisted = JSON.parse(JSON.stringify(messages));
  const history = await loadEarlierSessionTiming(2, async () => ({ messages: persisted, messageStart: 0 }));
  const session = summarizeMessageUsage(messages, history.usage, history.hasUnmeteredReplies);
  assert.equal(session.totalTokens, 35);
  assert.equal(summarizeModelCalls(session).count, 2);
});

test("unmetered replies use legacy throughput and mark older history incomplete", async () => {
  const metered = message("metered", "assistant", "One", {
    status: "complete", usage: fixedUsage("metered", "stop", 600), responseDurationMs: 600,
  });
  const unmetered = message("unmetered", "assistant", "Two", { status: "complete", responseDurationMs: 600 });
  const turn = buildTranscriptEntries([metered, unmetered]).entries[0];
  const summary = getAssistantTurnSummary(turn);
  assert.equal(summarizeModelCalls(summary.usage).complete, false);
  assert.equal(calculateTokenRate(summary.responseOutputTokens, summary.responseDurationMs, summary.usage), 33);

  const history = await loadEarlierSessionTiming(1, async () => ({ messages: [unmetered], messageStart: 0 }));
  assert.equal(history.usage, undefined);
  const session = summarizeMessageUsage([metered], history.usage, history.hasUnmeteredReplies);
  assert.equal(summarizeModelCalls(session).complete, false);
});
