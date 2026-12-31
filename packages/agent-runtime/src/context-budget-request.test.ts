import { createServer } from "node:http";
import { expect, it } from "vitest";
import type { AgentEventEnvelope, UiMessage } from "@pi-desktop/shared";
import { DesktopAgentRuntime } from "./runtime.js";
import { genericModelConfig, modelConfigWithBinding } from "./model-capabilities.js";

it("uses per-model budgets for real requests to a local provider", async () => {
  const requests: Array<{ model: string; messages: unknown[]; max_tokens?: number; max_completion_tokens?: number }> = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body));
    const chunk = { choices: [{ index: 0, delta: { role: "assistant", content: "fixture reply" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 100, completion_tokens: 2, total_tokens: 102 } };
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No local fixture address");
  const baseUrl = `http://127.0.0.1:${address.port}/v1`;
  const runtimes: DesktopAgentRuntime[] = [];
  const events: AgentEventEnvelope[] = [];
  function runtime(modelId: string, requestBudget: number, compactionThreshold?: number, history?: UiMessage[]) {
    const modelConfig = modelConfigWithBinding(genericModelConfig(modelId, baseUrl), {
      contextWindow: 128_000, maxTokens: 8_192, thinkingLevels: [], requestBudget, compactionThreshold,
    });
    const instance = new DesktopAgentRuntime({
      sessionId: `fixture-${modelId}`, mode: "agent", thinkingLevel: "off", history,
      provider: { id: "intranet-fixture", name: "Fixture", baseUrl, modelId, apiKey: "", authKind: "none",
        apiStyle: "chat_completions", supportsReasoning: false, supportedThinkingLevels: ["off"], modelConfig },
      commandShell: { id: "bash", label: "Bash", dialect: "posix", available: true, isDefault: true },
      host: { call: async <T>() => undefined as T, onNotification: () => () => {} },
      onEvent: (event) => events.push(event),
    });
    runtimes.push(instance);
    return instance;
  }
  try {
    const allowed = runtime("large-model", 100_000);
    await allowed.prompt("A request that fits.");
    expect(requests).toHaveLength(1);
    expect(requests[0].model).toBe("large-model");
    expect(JSON.stringify(requests[0].messages)).toContain("A request that fits.");

    const restricted = runtime("small-model", 3_000);
    restricted.setCompactionSettings({ enabled: false, reserveTokens: 0, keepRecentTokens: 0 });
    await restricted.prompt("x".repeat(20_000));
    expect(requests).toHaveLength(1);
    expect(events.some(({ event }) => event.type === "error" && event.error.code === "CONTEXT_TOO_LARGE")).toBe(true);

    const history: UiMessage[] = [
      { id: "old-user", role: "user", content: "x".repeat(25_000), createdAt: "2026-01-01T00:00:00Z", status: "complete" },
      { id: "old-answer", role: "assistant", content: "Earlier answer", createdAt: "2026-01-01T00:00:01Z", status: "complete" },
    ];
    const compacting = runtime("threshold-model", 100_000, 5_000, history);
    await compacting.prompt("Continue the task.");
    expect(events.some(({ event }) => event.type === "compaction_start" && event.reason === "threshold")).toBe(true);
    expect(events.some(({ event }) => event.type === "compaction_end" && event.ok)).toBe(true);
    const compactedRequests = requests.filter((request) => request.model === "threshold-model");
    expect(compactedRequests.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(compactedRequests.at(-1)?.messages)).toContain("Continue the task.");

    const largeHistory: UiMessage[] = [
      { id: "long-user", role: "user", content: "x".repeat(45_000) + "history-tail-marker", createdAt: "2026-01-01T00:00:00Z", status: "complete" },
      { id: "long-answer", role: "assistant", content: "Earlier answer", createdAt: "2026-01-01T00:00:01Z", status: "complete" },
    ];
    const limitedSummary = runtime("summary-model", 12_000, 5_000, largeHistory);
    await limitedSummary.prompt("Continue after summarizing.");
    const summaryRequests = requests.filter((request) => request.model === "summary-model");
    expect(summaryRequests.length).toBeGreaterThanOrEqual(2);
    for (const request of summaryRequests) {
      // This ASCII fixture is conservatively counted at 3.5 characters per token.
      expect(Math.ceil(JSON.stringify(request.messages).length / 3.5)).toBeLessThan(12_000);
    }

    const smallSummary = runtime("small-summary-model", 6_000, 4_000, largeHistory);
    await smallSummary.prompt("Continue after summarizing.");
    const smallRequests = requests.filter((request) => request.model === "small-summary-model");
    expect(smallRequests.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(smallRequests.slice(0, -1))).toContain("history-tail-marker");
    expect(smallRequests[0].max_tokens ?? smallRequests[0].max_completion_tokens).toBeLessThanOrEqual(1_317);
    for (const request of smallRequests) {
      expect(Math.ceil(JSON.stringify(request.messages).length / 3.5)).toBeLessThan(6_000);
    }
  } finally {
    for (const item of runtimes) await item.dispose();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
