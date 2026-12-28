import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveHostBinary } from "./e2e/host.mjs";
import { withScenario } from "./e2e/fixture.mjs";
import { beginTurn, configureSession, createSession, endTurn } from "./e2e/session.mjs";

const generator = fileURLToPath(new URL("./e2e/delivery-documents.py", import.meta.url));
const names = ["report.docx", "report.xlsx", "report.pdf"];
await withScenario("session-artifacts", async ({ host, workspace, scenarioRoot }) => {
  const a = await createSession(host, workspace, "First");
  const b = await createSession(host, workspace, "Second");
  for (const session of [a, b]) await configureSession(host, session, "agent", "auto");
  const usage = sessionId => host.call("sessionArtifacts.usage", { sessionId });
  const list = sessionId => host.call("sessionArtifacts.list", { sessionId });
  const preview = (sessionId, versionId) => host.call("sessionArtifacts.preview", { sessionId, versionId });
  const expected = new Map();
  const deliver = async (sessionId, label) => {
    const turnId = await beginTurn(host, sessionId);
    await host.call("session.appendMessage", { sessionId, turnId,
      message: { id: label, role: "user", content: "Deliver " + label, createdAt: new Date().toISOString() },
    });
    execFileSync("python3", [generator, label], { cwd: workspace });
    for (const path of names) {
      expected.set(label + path, await readFile(join(workspace, path)));
      const request = { sessionId, turnId, mode: "agent", toolName: "Read", toolCallId: label + path,
        args: { path, present: true } };
      const result = await host.call("tools.execute", request);
      assert.equal(result.ok, true, JSON.stringify(result));
    }
    await endTurn(host, turnId);
  };
  await deliver(a.id, "A1");
  const before = await usage(a.id);
  await deliver(b.id, "B1");
  await deliver(a.id, "A2");
  await deliver(b.id, "B2");
  await host.restart();

  const exports = new Map();
  for (const [sessionId, other, prefix] of [[a.id, b.id, "A"], [b.id, a.id, "B"]]) {
    const { items } = await list(sessionId);
    assert.equal(items.length, 6);
    const seen = new Set();
    for (const item of items) {
      const name = names.find(file => item.path.endsWith(file));
      assert.ok(name);
      const key = prefix + item.turnNumber + name;
      assert.ok(!seen.has(key) && expected.has(key), key);
      seen.add(key);
      const { versionId } = item;
      assert.equal((await preview(other, versionId)).unavailable, "notFound");
      assert.deepEqual(Buffer.from((await preview(sessionId, versionId)).base64, "base64"), expected.get(key));
      const destination = join(scenarioRoot, key);
      const copy = id => host.call("sessionArtifacts.saveCopy", { sessionId: id, versionId, destination });
      assert.equal((await copy(other)).unavailable, "notFound");
      assert.equal((await copy(sessionId)).saved, true);
      assert.equal((await copy(sessionId)).unavailable, "exists");
      exports.set(destination, expected.get(key));
    }
  }

  const clear = revision => host.call("sessionArtifacts.clear", { sessionId: a.id, revision });
  assert.equal((await clear(before.revision)).cleared, false);
  const current = await usage(a.id);
  assert.equal(current.count, 6);
  assert.ok(current.bytes > before.bytes);
  assert.equal((await clear(current.revision)).cleared, true);
  await host.restart();
  assert.equal((await usage(a.id)).count, 0);
  assert.deepEqual((await list(a.id)).items, []);
  const retained = (await list(b.id)).items;
  assert.equal(retained.length, 6);
  assert.ok((await preview(b.id, retained[0].versionId)).base64);
  for (const name of names) assert.deepEqual(await readFile(join(workspace, name)), expected.get("B2" + name));
  for (const [path, bytes] of exports) assert.deepEqual(await readFile(path), bytes);
}, resolveHostBinary(), await realpath(tmpdir()));
console.log("Verified 12 Word, Excel and PDF deliveries, restart, ownership, preview, export and cleanup.");
