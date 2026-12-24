import { describe, expect, it, vi } from "vitest";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import { accountModelStream } from "./request-usage.js";
import { usageFromPi } from "./agent-messages.js";
import {
  addUsage,
  summarizeMessageUsage,
  summarizeModelCalls,
  type MessageUsage,
  type UiMessage,
} from "@pi-desktop/shared";

const FIXED_USAGE = {
  input: 100,
  output: 40,
  cacheRead: 20,
  cacheWrite: 5,
  reasoning: 10,
  totalTokens: 165,
  cost: { input: 0.001, output: 0.002, cacheRead: 0.0001, cacheWrite: 0.0002, total: 0.0033 },
};

const NATIVE_COST = { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.2 };

function fixedMessage(stopReason: AssistantMessage["stopReason"] = "stop"): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: "openai-completions",
    provider: "openai",
    model: "fixed-metering",
    usage: {
      ...FIXED_USAGE,
      cost: { ...FIXED_USAGE.cost },
    },
    stopReason,
    timestamp: 1,
  };
}

async function runFixture(
  kind: "normal" | "reasoning-only" | "interrupted" | "missing" | "missing-metering",
  start: number,
): Promise<{ reports: MessageUsage[]; usage: MessageUsage | undefined; result: AssistantMessage }> {
  let clock = start;
  const clockSpy = vi.spyOn(performance, "now").mockImplementation(() => clock);
  const reports: MessageUsage[] = [];
  try {
    const message = fixedMessage(
      kind === "reasoning-only" ? "toolUse" : kind === "interrupted" ? "aborted" : "stop",
    );
    const inner = createAssistantMessageEventStream();
    let stream: ReturnType<typeof accountModelStream>;
    stream = accountModelStream(
      { id: message.model, provider: message.provider },
      () => inner,
      { nativeCost: NATIVE_COST, onUsage: (usage) => reports.push(usage) },
    );
    const iterator = stream[Symbol.asyncIterator]();
    inner.push({ type: "start", partial: message });
    await iterator.next();
    if (kind === "normal") {
      clock = start + 80;
      inner.push({ type: "text_delta", contentIndex: 0, delta: "hello", partial: message });
      await iterator.next();
      clock = start + 300;
      inner.push({ type: "done", reason: "stop", message });
      inner.end();
      await iterator.next();
    } else if (kind === "reasoning-only") {
      clock = start + 75;
      inner.push({ type: "thinking_delta", contentIndex: 0, delta: "thinking", partial: message });
      await iterator.next();
      clock = start + 400;
      inner.push({ type: "done", reason: "toolUse", message });
      inner.end();
      await iterator.next();
    } else if (kind === "interrupted") {
      clock = start + 50;
      inner.push({ type: "text_delta", contentIndex: 0, delta: "partial", partial: message });
      await iterator.next();
      clock = start + 120;
      inner.push({ type: "error", reason: "aborted", error: message });
      inner.end();
      await iterator.next();
    } else if (kind === "missing") {
      Reflect.deleteProperty(message, "usage");
      clock = start + 100;
      inner.push({ type: "done", reason: "stop", message });
      inner.end();
      await iterator.next();
    } else {
      message.usage = {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      };
      clock = start + 100;
      inner.push({ type: "done", reason: "stop", message });
      inner.end();
      await iterator.next();
    }
    const result = await stream.result();
    return { reports, usage: usageFromPi(result.usage), result };
  } finally {
    clockSpy.mockRestore();
  }
}

const asMessage = (usage: MessageUsage | undefined, status: UiMessage["status"] = "complete"): UiMessage => ({
  id: `message-${usage?.operationId ?? "missing"}`,
  role: "assistant",
  content: "",
  createdAt: "2026-10-01T00:00:00.000Z",
  status,
  ...(usage ? { usage } : {}),
});

describe("fixed-metering provider fixtures", () => {
  it("reconciles request, turn and session scopes with provider totals and measurements", async () => {
    const normal = await runFixture("normal", 1_000);
    const reasoning = await runFixture("reasoning-only", 2_000);
    const interrupted = await runFixture("interrupted", 3_000);

    expect(normal.reports).toHaveLength(1);
    expect(normal.reports[0]).toMatchObject({
      inputTokens: 100,
      outputTokens: 40,
      cacheReadTokens: 20,
      cacheWriteTokens: 5,
      reasoningTokens: 10,
      totalTokens: 165,
      costStatus: "estimated",
      cost: FIXED_USAGE.cost,
      modelCall: { durationMs: 300, firstTokenMs: 80, stopReason: "stop" },
    });
    expect(reasoning.reports[0]).toMatchObject({
      modelCall: { durationMs: 400, firstTokenMs: 75, stopReason: "toolUse" },
      totalTokens: 165,
    });
    expect(interrupted.reports[0]).toMatchObject({
      modelCall: { durationMs: 120, firstTokenMs: 50, stopReason: "aborted" },
      totalTokens: 165,
    });

    // Request scope: the newest settled usage-bearing message.
    const request = interrupted.reports[0];
    expect(request?.totalTokens).toBe(165);

    // Turn scope: all settled top-level replies, streaming and nested excluded.
    const turnMessages = [
      asMessage(normal.reports[0]),
      asMessage(reasoning.reports[0], "complete"),
      asMessage(undefined),
      asMessage(interrupted.reports[0], "aborted"),
      asMessage({ ...normal.reports[0], operationId: "streaming" }, "streaming"),
      { ...asMessage({ ...normal.reports[0], operationId: "nested" }), nestedParentToolCallId: "task-1" },
    ];
    const turn = summarizeMessageUsage(turnMessages);
    expect(turn?.totalTokens).toBe(495);
    expect(turn?.outputTokens).toBe(120);
    expect(turn?.operations?.map((operation) => operation.operationId)).toHaveLength(3);
    const calls = summarizeModelCalls(turn!);
    expect(calls?.count).toBe(3);
    expect(calls?.complete).toBe(true);
    expect(calls?.durationMs).toBe(820);
    expect(calls?.latency).toMatchObject({ count: 3, earliest: 50, latest: 80 });
    expect(Object.fromEntries(calls?.reasons ?? [])).toEqual({ stop: 1, toolUse: 1, aborted: 1 });

    // Session scope: an earlier page overlaps the current page; replayed
    // operations count once and a second replay leaves every scope stable.
    const older = { ...normal.reports[0]!, operationId: "older-request", outputTokens: 5, inputTokens: 10, totalTokens: 15 };
    const earlierPage = summarizeMessageUsage([asMessage(older), asMessage(normal.reports[0])]);
    const session = summarizeMessageUsage(turnMessages, earlierPage);
    expect(session?.totalTokens).toBe(510);
    expect(session?.operations?.map((operation) => operation.operationId)).toHaveLength(4);
    expect(summarizeMessageUsage(turnMessages, session)).toMatchObject({
      totalTokens: 510,
      outputTokens: 125,
    });
    expect(addUsage(session, session)).toEqual(session);
  });

  it("keeps missing usage unrecorded and missing fields unbackfilled", async () => {
    const missing = await runFixture("missing", 4_000);
    const missingMetering = await runFixture("missing-metering", 5_000);
    expect(missing.reports).toHaveLength(0);
    expect(missing.usage).toBeUndefined();
    expect(missingMetering.reports).toHaveLength(0);
    expect(missingMetering.usage).toBeUndefined();

    const sparse: MessageUsage = {
      operationId: "sparse",
      usageOrigin: "pi",
      aggregation: "operation",
      inputTokens: 12,
      outputTokens: 3,
      totalTokens: 15,
      costStatus: "unknown",
    };
    const withReasoning: MessageUsage = {
      operationId: "reasoned",
      usageOrigin: "pi",
      aggregation: "operation",
      inputTokens: 12,
      outputTokens: 3,
      reasoningTokens: 0,
      totalTokens: 15,
      costStatus: "unknown",
    };
    const combined = summarizeMessageUsage([
      asMessage(sparse),
      asMessage(withReasoning),
    ]);
    expect(combined?.inputTokens).toBe(24);
    expect(combined?.outputTokens).toBe(6);
    expect(combined?.cacheReadTokens).toBeUndefined();
    expect(combined?.reasoningTokens).toBeUndefined();
  });

  it("keeps provider-reported and estimated pricing distinct through the scopes", async () => {
    let clock = 6_000;
    const clockSpy = vi.spyOn(performance, "now").mockImplementation(() => clock);
    try {
      const received: MessageUsage[] = [];
      const message = fixedMessage();
      message.usage.cost = { ...FIXED_USAGE.cost, totalFromProvider: true };
      const inner = createAssistantMessageEventStream();
      const stream = accountModelStream(
        { id: message.model, provider: message.provider },
        () => inner,
        { costStatus: "estimated", nativeCost: { input: NaN, output: NaN, cacheRead: NaN, cacheWrite: NaN }, onUsage: (usage) => received.push(usage) },
      );
      const iterator = stream[Symbol.asyncIterator]();
      inner.push({ type: "start", partial: message });
      await iterator.next();
      clock = 6_100;
      inner.push({ type: "text_delta", contentIndex: 0, delta: "bill", partial: message });
      await iterator.next();
      clock = 6_350;
      inner.push({ type: "done", reason: "stop", message });
      inner.end();
      await iterator.next();
      await stream.result();

      expect(received[0]).toMatchObject({
        costStatus: "reported",
        cost: { total: 0.0033 },
        modelCall: { durationMs: 350, firstTokenMs: 100, stopReason: "stop" },
      });
      const session = summarizeMessageUsage([asMessage(received[0])]);
      expect(session?.costStatus).toBe("reported");
      expect(summarizeModelCalls(session!)?.average).toBeCloseTo((40 * 1000) / 350, 5);
    } finally {
      clockSpy.mockRestore();
    }
  });
});
