// Run with node --expose-gc after building @pi-desktop/racp and its dependencies.
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHostSessionPort } from "../packages/host-runtime/dist/host-ports.js";
import { PROTOCOL_VERSION } from "../packages/shared/dist/protocol.js";
import { OWNER_TOKEN, harness } from "../packages/racp/dist/test-harness.js";
import { withScenario } from "./e2e/fixture.mjs";
import { resolveHostBinary } from "./e2e/host.mjs";
import { createSession } from "./e2e/session.mjs";

assert.ok(global.gc, "Run with node --expose-gc");
const root = await mkdtemp(join(tmpdir(), "pie-replay-preview-e2e-"));
try {
  await withScenario("E2E-replay-preview", async ({ host: storage, workspace }) => {
    const { host, connect } = await harness({ sessionPort: createHostSessionPort(() => storage) });
    const sessionId = (await createSession(storage, workspace, "Replay preview")).id;
    const initial = await connect(OWNER_TOKEN);
    const { snapshot } = await initial.client.request("session/attach", { sessionId });
    await initial.client.close();
    const resultSize = 2 * host.limits.maxFrameBytes;
    await storage.call("session.appendMessage", {
      sessionId,
      message: { id: "tool-0", role: "tool", content: "x".repeat(resultSize), createdAt: new Date().toISOString() },
    });

    function complete(index) {
      host.ingest({
        sessionId,
        turnId: "rt_1",
        ts: Date.now(),
        event: {
          type: "tool_end",
          toolCallId: "tool-" + index,
          result: "x".repeat(resultSize),
        },
      });
    }

    // Sample the retained log before reconnecting, without a subscriber or transport buffers.
    global.gc();
    const before = process.memoryUsage().heapUsed;
    for (let index = 0; index < 8; index++) complete(index);
    global.gc();
    const retained = process.memoryUsage().heapUsed - before;

    const { client, events } = await connect(OWNER_TOKEN);
    try {
      const { replayComplete } = await client.request("events/subscribe", {
        scope: "session",
        sessionId,
        after: snapshot.cursor,
      });
      assert.equal(replayComplete, true);
      await setImmediate();
      assert.equal(events.length, 8);
      for (const [index, event] of events.entries()) {
        assert.equal(event.sequence, index + 1);
        assert.equal(event.payload.itemId, "tool-" + index);
        assert.equal(event.payload.truncated, true);
        assert.equal(event.payload.preview.length, 2_000);
      }
      // Sliced previews pin at least 16 MiB here. Allow ample overhead for the eight small envelopes.
      assert.ok(retained < 4 * 1024 * 1024, `Replay retained ${retained} bytes after GC`);
      const { items } = await client.request("session/history", { sessionId });
      assert.equal(items.length, 1);
      assert.equal(items[0].id, "tool-0");
      assert.ok(items[0].content.content === "x".repeat(resultSize), "history kept the full original");
      console.log(`Replayed 8 truncated items, read the full persisted result, retained heap delta ${retained} bytes`);
    } finally {
      await client.close();
      host.dispose();
    }
  }, resolveHostBinary(), root, PROTOCOL_VERSION);
} finally {
  await rm(root, { recursive: true, force: true });
}
