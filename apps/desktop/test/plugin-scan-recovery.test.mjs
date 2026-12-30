import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { PluginRuntime } = await import("../electron/main/plugin-runtime.ts");
const id = "test.recovery";

function fixture(t, { resident = false, mcp = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "plugin-recovery-"));
  const a = join(dir, "a");
  const b = join(dir, "b");
  mkdirSync(a);
  mkdirSync(b);
  writeFileSync(join(b, "fresh.txt"), "");
  const permissions = ["fs.read"];
  const contributes = {};
  if (resident) {
    permissions.push("background.service");
    contributes.services = [{ id: "worker", label: "Worker" }];
  }
  if (mcp) {
    permissions.push("mcp.server.local");
    contributes.mcpServers = [{ id: "fixture", transport: "stdio", command: "node" }];
  }
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({
    schemaVersion: 1, id, name: id, version: "1.0.0", main: "main.js",
    contributes,
    permissions, fs: { read: { root: "workspace", scope: ["**"] } },
  }));
  writeFileSync(join(dir, "main.js"), "");
  const state = { root: a, mode: "ok", killed: 0, audits: [], exits: [] };
  const runtime = new PluginRuntime({
    getWorkspacePath: () => state.root,
    audit: entry => state.audits.push(entry),
    spawnProcess() {
      if (state.mode === "spawn-fail") throw new Error("/private/user/private-token");
      let receive;
      let log;
      const child = {
        onMessage(handler) { receive = handler; },
        onLog(handler) { log = handler; },
        onExit(handler) { state.exits.push(handler); },
        kill() {
          state.killed++;
          if (state.exitOnKill) state.exits.at(-1)(7);
        },
        postMessage(message) {
          if (message.method === "lifecycle.unload" && state.unloadStarted) {
            state.unloadStarted.resolve();
            return;
          }
          if (message.t === "init") state.inits = (state.inits ?? 0) + 1;
          if (message.method === "service.start" && state.mode === "starting") return;
          if (state.mode === "stuck") return;
          if (message.t === "ping") return receive({ t: "pong", id: message.id });
          if (message.t === "init" && state.mode === "exit-after-error") {
            receive({ t: "res", id: message.id, ok: false,
              error: { code: "PLUGIN_CRASHED", message: "private-token" } });
            state.exits[0](7);
            return;
          }
          if (message.t === "init" && state.mode === "fail") {
            log("error", "private-token");
            receive({ t: "log", level: "warn", message: "private-token" });
            return receive({ t: "res", id: message.id, ok: false,
              error: { code: "private-token", message: "/private/user/private-token" } });
          }
          receive({ t: "res", id: message.id, ok: true, value: "ready" });
        },
      };
      if (!state.spawnGate) return child;
      state.spawnGate.started.resolve();
      return state.spawnGate.release.promise.then(() => child);
    },
  });
  t.after(async () => {
    state.mode = "ok";
    await runtime.disposeAll();
    rmSync(dir, { recursive: true, force: true });
  });
  return { runtime, state, a, b, load: () => runtime.loadFromPath(dir, permissions) };
}

for (const channel of ["fs.list", "fs.glob"]) {
  test(channel + " lets workbench events run and discards a switched project's results", async t => {
    const { runtime, state, a, b, load } = fixture(t);
    for (let i = 0; i < 2048; i++) writeFileSync(join(a, i + ".txt"), "");
    await load();
    const scan = () => runtime.invokePanelBridge(id, channel, { path: "", pattern: "**/*" });
    const events = [];
    const completed = scan().then(entries => {
      events.push("results");
      return entries;
    });
    await nextTurn();
    events.push("input");
    await nextTurn();
    events.push("scroll");
    const entries = await completed;
    assert.equal(entries.length, channel === "fs.list" ? 1000 : 500);
    assert.deepEqual(events, ["input", "scroll", "results"]);
    const old = scan().then(() => "published", error => error.code);
    await nextTurn();
    state.root = b;
    const fresh = await scan();
    assert.deepEqual(fresh.map(item => item.path ?? item), ["fresh.txt"]);
    assert.equal(await old, "WORKSPACE_CHANGED");
    state.root = a;
    const pending = assert.rejects(scan(), { code: "PLUGIN_UNLOADED" });
    await runtime.unload(id);
    await pending;
  });
}

test("failed initialization drops untrusted diagnostics and permits retry", async t => {
  const { runtime, state, load } = fixture(t);
  state.mode = "fail";
  await assert.rejects(load(), error => error.code === "PLUGIN_LOAD_FAILED" &&
    !error.message.includes("private-token"));
  assert.equal(state.killed, 1);
  assert.equal(runtime.listLoaded().length, 0);
  assert.ok(state.audits.some(e => e.api === "plugin.load.error" && e.pluginId === id));
  assert.doesNotMatch(JSON.stringify(state.audits), /private-token/);
  state.mode = "ok";
  await load();
  assert.equal(await runtime.invokePanelBridge(id, "ready"), "ready");
});

test("a frozen host releases pending calls and a late exit cannot retire its replacement", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { runtime, state, load } = fixture(t);
  await load();
  t.mock.timers.tick(20000);
  t.mock.timers.tick(5000);
  assert.equal(state.killed, 0);
  state.mode = "stuck";
  const pending = assert.rejects(runtime.invokePanelBridge(id, "work", { key: "private-token" }),
    { code: "PLUGIN_CRASHED" });
  t.mock.timers.tick(20000);
  t.mock.timers.tick(5000);
  assert.equal(state.killed, 1);
  await pending;
  assert.equal(runtime.listLoaded().length, 0);
  assert.ok(state.audits.some(e => e.api === "plugin.stall" && e.pluginId === id));
  assert.doesNotMatch(JSON.stringify(state.audits), /private-token/);
  state.mode = "ok";
  await load();
  state.exits[0](1);
  assert.equal(await runtime.invokePanelBridge(id, "ready"), "ready");
  await runtime.unload(id);
  t.mock.timers.tick(60000);
  assert.equal(state.killed, 2);
});

test("a spawn failure reports its stage without the native path", async t => {
  const { state, load } = fixture(t);
  state.mode = "spawn-fail";
  await assert.rejects(load(), error => error.code === "PLUGIN_LOAD_FAILED" &&
    !error.message.includes("private-token"));
  assert.ok(state.audits.some(e => e.stage === "spawn" && e.pluginId === id));
  assert.doesNotMatch(JSON.stringify(state.audits), /private-token/);
  state.mode = "ok";
  await load();
});

test("a stuck init and unload are bounded and the plugin can be enabled again", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { runtime, state, load } = fixture(t);
  state.mode = "stuck";
  const failed = assert.rejects(load(), { code: "TIMEOUT" });
  await nextTurn();
  t.mock.timers.tick(15000);
  await nextTurn();
  t.mock.timers.tick(5000);
  await failed;
  assert.equal(state.killed, 1);
  assert.equal(runtime.listLoaded().length, 0);
  assert.ok(state.audits.some(e => e.stage === "init" && e.errorCode === "TIMEOUT"));
  state.mode = "ok";
  await load();
  assert.equal(await runtime.invokePanelBridge(id, "ready"), "ready");
});

test("a failed host cannot finish registering services after its exit", async t => {
  const { runtime, state, load } = fixture(t, { resident: true });
  state.mode = "starting";
  const loading = load();
  await nextTurn();
  assert.equal(runtime.getServiceStates()[0].state, "starting");
  state.exits[0](7);
  await assert.rejects(loading, { code: "PLUGIN_UNLOADED" });
  assert.equal(runtime.listLoaded().length, 0);
  assert.equal(state.audits.some(e => e.api === "plugin.load.success"), false);
});

test("a stalled resident service uses the existing restart policy", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { runtime, state, load } = fixture(t, { resident: true });
  await load();
  state.mode = "stuck";
  t.mock.timers.tick(20000);
  t.mock.timers.tick(5000);
  assert.equal(runtime.getServiceStates()[0].state, "failed");
  state.mode = "ok";
  t.mock.timers.tick(1000);
  await nextTurn();
  assert.equal(runtime.getServiceStates()[0].state, "running");
  assert.equal(runtime.getServiceStates()[0].restarts, 1);
  assert.equal(state.killed, 1);
});

test("disable during stall backoff cancels the pending restart", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { runtime, state, load } = fixture(t, { resident: true });
  await load();
  state.mode = "stuck";
  t.mock.timers.tick(20000);
  t.mock.timers.tick(5000);
  state.mode = "ok";
  await runtime.unload(id);
  t.mock.timers.tick(1000);
  await nextTurn();
  assert.equal(runtime.listLoaded().length, 0);
  assert.deepEqual(runtime.getServiceStates(), []);
});

test("disable while a restart is spawning retires the late host before init", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { runtime, state, load } = fixture(t, { resident: true });
  await load();
  state.mode = "stuck";
  t.mock.timers.tick(20000);
  t.mock.timers.tick(5000);
  state.mode = "ok";
  state.spawnGate = { started: Promise.withResolvers(), release: Promise.withResolvers() };
  t.mock.timers.tick(1000);
  await state.spawnGate.started.promise;
  await runtime.unload(id);
  state.spawnGate.release.resolve();
  await nextTurn();
  assert.equal(state.killed, 2);
  assert.equal(state.inits, 1);
  assert.deepEqual(runtime.listLoaded(), []);
  assert.deepEqual(runtime.getServiceStates(), []);
  assert.equal(state.audits.some(e => e.api === "plugin.service.restart" && e.ok), false);
});

test("host exit releases an MCP transport during its handshake", async t => {
  const { runtime, state, load } = fixture(t, { mcp: true });
  const transport = new EventEmitter();
  transport.stdin = new PassThrough();
  let stopped = false;
  transport.kill = () => { stopped = true; };
  runtime.setServices({ mcp: { spawnImpl: () => transport } });
  const loading = load();
  await nextTurn();
  assert.ok(transport.stdin.readableLength > 0);
  state.exits[0](7);
  assert.equal(stopped, true);
  await assert.rejects(loading, { code: "PLUGIN_UNLOADED" });
  assert.equal(runtime.getTools().length, 0);
});

test("an init error racing an exit cannot pass off child text as a crash diagnosis", async t => {
  const { state, load } = fixture(t);
  state.mode = "exit-after-error";
  await assert.rejects(load(), error => error.code === "PLUGIN_LOAD_FAILED" &&
    !error.message.includes("private-token"));
  assertInitAndCrash(state);
});

function assertInitAndCrash(state) {
  const failures = state.audits.filter(e => e.api === "plugin.load.error");
  assert.deepEqual(failures.map(e => [e.pluginId, e.stage, e.errorCode]),
    [[id, "init", "PLUGIN_LOAD_FAILED"]]);
  const crashes = state.audits.filter(e => e.api === "plugin.crash");
  assert.deepEqual(crashes.map(e => [e.pluginId, e.errorCode, e.exitCode]),
    [[id, "PLUGIN_CRASHED", 7]]);
  assert.doesNotMatch(JSON.stringify(state.audits), /private-token|\/private\/user/);
}

test("exit during failed init cleanup preserves both diagnoses before kill", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { runtime, state, load } = fixture(t);
  state.mode = "fail";
  state.unloadStarted = Promise.withResolvers();
  const failed = assert.rejects(load(), error => error.code === "PLUGIN_LOAD_FAILED" &&
    !error.message.includes("private-token"));
  await state.unloadStarted.promise;
  assert.equal(state.killed, 0);
  state.exits[0](7);
  await nextTurn();
  assertInitAndCrash(state);
  await failed;
  assert.equal(state.killed, 0);
  assert.deepEqual(runtime.listLoaded(), []);
  state.exits[0](7);
  assertInitAndCrash(state);
});

test("a normal unload does not report a crash when the host exits during its hook", async t => {
  const { runtime, state, load } = fixture(t);
  await load();
  state.unloadStarted = Promise.withResolvers();
  const unloading = runtime.unload(id);
  await state.unloadStarted.promise;
  state.exits[0](0);
  await unloading;
  assert.equal(state.audits.some(e => e.api === "plugin.crash" || e.api === "plugin.load.error"), false);
  assert.equal(state.killed, 0);
});

test("a kill callback during failed init cleanup is not a spontaneous exit", async t => {
  const { state, load } = fixture(t);
  state.mode = "fail";
  state.exitOnKill = true;
  await assert.rejects(load(), { code: "PLUGIN_LOAD_FAILED" });
  assert.equal(state.killed, 1);
  assert.equal(state.audits.filter(e => e.api === "plugin.load.error").length, 1);
  assert.equal(state.audits.some(e => e.api === "plugin.crash"), false);
});
