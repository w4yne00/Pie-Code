import { strict as assert } from "node:assert";
import { register } from "node:module";
import test from "node:test";
register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { api } = await import("../src/lib/api.ts");
const { IPC } = await import("@pi-desktop/shared");
const { createSessionHistory } = await import("../electron/main/services/session-history.ts");

test("missed deliveries notify the owning session and unsubscribe cleanly", t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else delete globalThis.window;
  });
  let notify;
  globalThis.window = { piDesktop: { on(channel, handler) {
    assert.equal(channel, IPC.event.sessionArtifactsMissed);
    notify = handler;
    return () => { notify = undefined; };
  } } };
  const events = [];
  const stop = api.onArtifactsMissed(event => events.push(event));
  const missed = { sessionId: "origin", paused: true, missed: ["report.pdf"] };
  notify({ ...missed, missed: [2] });
  notify(null);
  notify(missed);
  assert.deepEqual(events, [missed]);
  stop();
  assert.equal(notify, undefined);
});

function fixture(response, overrides = {}) {
  const prompts = [], writes = [];
  const host = { async call(method, input) {
    if (method === "session.getMetadata") return { session: { title: "Quarterly" } };
    assert.equal(input.sessionId, "s");
    if (method === "sessionArtifacts.usage") {
      return { count: 3, bytes: 4096, revision: 8, paused: false, missed: [], ...overrides };
    }
    assert.equal(method, "sessionArtifacts.clear");
    writes.push(input);
    return { cleared: true };
  } };
  const history = createSessionHistory({
    getHost: () => host, getLocale: () => "zh-CN",
    ask: async options => { prompts.push(options); return response; },
  });
  return { history, prompts, writes, host };
}

test("inspect session history and dismiss without touching previously delivered files", async () => {
  const { history, prompts, writes } = fixture(0, { paused: true, missed: ["budget.xlsx"], missedTurns: [2] });
  assert.deepEqual(await history.manage("s"), { cleared: false });
  assert.match(prompts[0].detail, /3 .*4 KiB/);
  assert.match(prompts[0].detail, /#2 · budget\.xlsx/);
  assert.match(prompts[0].detail, /暂停/);
  assert.equal(prompts[0].cancelId, 0);
  assert.equal(prompts[0].defaultId, 0);
  assert.deepEqual(writes, []);
});

test("manual cleanup applies only to the reviewed session revision", async () => {
  const { history, writes } = fixture(1);
  assert.deepEqual(await history.manage("s"), { cleared: true });
  assert.deepEqual(writes, [{ sessionId: "s", revision: 8 }]);
});

test("delete confirmation names the affected session and preserves a cancelled session", async () => {
  const { history, prompts, host } = fixture(0, { title: "Quarterly" });
  assert.equal(await history.confirmDelete(host, "s"), null);
  assert.match(prompts[0].message, /Quarterly/);
  assert.match(prompts[0].detail, /3 .*4 KiB/);
  const accepted = fixture(1);
  assert.equal(await accepted.history.confirmDelete(accepted.host, "s"), 8);
});

test("plugin purge warns about unmerged work even when no delivery was saved", async () => {
  for (const count of [0, 3]) {
    const { history, prompts, host } = fixture(0, { count, hasWorktree: true });
    assert.equal(await history.confirmDelete(host, "s", "Isolated"), null);
    assert.match(prompts[0].detail, /未合并/);
    assert.match(prompts[0].detail, /工作树/);
    assert.equal(prompts[0].buttons.length, 2);
    const accepted = fixture(1, { count, hasWorktree: true });
    assert.equal(await accepted.history.confirmDelete(accepted.host, "s", "Isolated"), 8);
  }
});

test("empty history requires no extra delete prompt and cannot be cleared", async () => {
  const { history, prompts, writes, host } = fixture(1, { count: 0, bytes: 0 });
  assert.equal(await history.confirmDelete(host, "s"), 8);
  assert.equal(prompts.length, 0);
  await history.manage("s");
  assert.equal(prompts[0].buttons.length, 1);
  assert.deepEqual(writes, []);
});
