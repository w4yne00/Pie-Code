import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { register, registerHooks } from "node:module";
import { readFileSync } from "node:fs";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { recoverRendererAfterGone, _resetCooldownForTest } = await import("../electron/main/renderer-recovery.ts");
const { attachRendererHealthPort } = await import("../electron/shared/renderer-health.ts");
const { createRendererStallMonitor, PROBE_INTERVAL_MS } = await import("../electron/main/renderer-stall-monitor.ts");

function fixture() {
  let now = 0;
  const probes = [];
  const prompts = [];
  const errors = [];
  const state = { foreground: true, current: true, resets: 0 };
  const monitor = createRendererStallMonitor({
    canRecover: () => state.current,
    isForeground: () => state.foreground,
    probe: id => probes.push(id),
    confirm: (reason, elapsedMs, signal) => {
      const answer = Promise.withResolvers();
      prompts.push({ reason, elapsedMs, signal, ...answer });
      return answer.promise;
    },
    recover: () => state.resets++,
    onError: stage => errors.push(stage),
  });
  const advance = (ms) => {
    for (let elapsed = 0; elapsed < ms; elapsed += PROBE_INTERVAL_MS) monitor.tick(now += PROBE_INTERVAL_MS);
  };
  const jump = ms => monitor.tick(now += ms);
  const reply = (phase, id = probes.at(-1)) => monitor.reply({ id, phase });
  advance(PROBE_INTERVAL_MS);
  return { state, probes, prompts, errors, monitor, advance, jump, reply };
}

test("a blocked renderer gets one outstanding probe and a safe native choice before recovery", async () => {
  const f = fixture();
  f.advance(8_000);
  assert.equal(f.prompts.length, 0);
  f.advance(2_000);
  const [prompt] = f.prompts;
  assert.equal(prompt.reason, "event-loop");
  assert.equal(prompt.elapsedMs, 10_000);
  f.advance(30_000);
  f.monitor.request();
  assert.equal(f.prompts.length, 1);
  assert.equal(f.probes.length, 1);
  assert.equal(f.state.resets, 0);
  f.state.foreground = false;
  f.monitor.blur();
  prompt.resolve(true);
  await prompt.promise;
  assert.equal(f.state.resets, 1);
  f.state.foreground = true;
  f.advance(90_000);
  assert.equal(f.prompts.length, 1, "no second recovery while waiting for renderer exit");
});

test("distinguishes missing animation frames and withdraws an obsolete dialog on recovery", async () => {
  const f = fixture();
  f.reply("alive");
  f.advance(10_000);
  const [prompt] = f.prompts;
  assert.equal(prompt.reason, "animation-frame");
  f.reply("frame", 0);
  f.reply("unknown");
  f.monitor.reply(null);
  assert.equal(prompt.signal.aborted, false);
  f.reply("frame");
  assert.ok(prompt.signal.aborted);
  prompt.resolve(true);
  await prompt.promise;
  assert.equal(f.state.resets, 0);
});

test("background time, an occluded document, suspend and brief stalls do not count", () => {
  const f = fixture();
  f.advance(8_000);
  f.monitor.blur();
  f.state.foreground = false;
  f.advance(60_000);
  f.state.foreground = true;
  f.advance(8_000);
  f.jump(300_000);
  f.advance(8_000);
  f.reply("hidden");
  f.advance(8_000);
  f.reply("frame");
  assert.equal(f.prompts.length, 0);
  f.advance(12_000);
  assert.equal(f.prompts.length, 1);
});

test("wait is non-destructive, rate limited, and does not disable manual tray recovery", async () => {
  const f = fixture();
  f.advance(10_000);
  f.prompts[0].resolve(false);
  await f.prompts[0].promise;
  f.advance(30_000);
  assert.equal(f.prompts.length, 1);
  assert.equal(f.state.resets, 0);
  f.monitor.request();
  const manual = f.prompts[1];
  assert.equal(manual.reason, "tray");
  f.reply("frame");
  manual.resolve(true);
  await manual.promise;
  assert.equal(f.state.resets, 1);
});

test("navigation, replacement, shutdown and dialog errors never terminate a new renderer", async () => {
  for (const action of ["dispose", "replace", "failure"]) {
    const f = fixture();
    f.advance(10_000);
    const [prompt] = f.prompts;
    if (action === "dispose") f.monitor.dispose();
    if (action === "replace") f.state.current = false;
    if (action === "failure") {
      prompt.reject(new Error("native dialog failed"));
      await prompt.promise.catch(() => {});
      assert.deepEqual(f.errors, ["confirm"]);
    } else {
      prompt.resolve(true);
      await prompt.promise;
      f.monitor.request();
      f.advance(90_000);
      assert.equal(f.prompts.length, 1);
    }
    assert.equal(f.state.resets, 0);
  }
});

test("preload answers only valid probes, reports occlusion and releases the port on navigation", () => {
  const page = new EventTarget();
  page.document = Object.assign(new EventTarget(), { hidden: false });
  let frame;
  page.requestAnimationFrame = callback => { frame = callback; return 1; };
  page.cancelAnimationFrame = () => { frame = undefined; };
  const replies = [];
  const port = { postMessage: data => replies.push(data), close: () => replies.push("closed") };
  attachRendererHealthPort(port, page);
  port.onmessage({ data: "bad" });
  port.onmessage({ data: 1 });
  frame();
  port.onmessage({ data: 2 });
  page.document.hidden = true;
  page.document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(frame, undefined);
  port.onmessage({ data: 3 });
  page.document.hidden = false;
  port.onmessage({ data: 4 });
  page.dispatchEvent(new Event("pagehide"));
  assert.equal(frame, undefined);
  assert.deepEqual(replies, [
    { id: 1, phase: "alive" }, { id: 1, phase: "frame" },
    { id: 2, phase: "alive" }, { id: 2, phase: "hidden" },
    { id: 3, phase: "hidden" }, { id: 4, phase: "alive" }, "closed",
  ]);
});

test("the preload keeps the health port off the page bridge", () => {
  const source = readFileSync(new URL("../electron/preload/index.ts", import.meta.url), "utf8");
  assert.match(source, /ipcRenderer\.on\(RENDERER_HEALTH_PORT/);
  assert.doesNotMatch(source, /rendererHealth/);
  assert.doesNotMatch(source, /exposeInMainWorld\([\s\S]*RENDERER_HEALTH_PORT/);
});

function emitter() {
  const listeners = new Map();
  return {
    on(event, callback) {
      const list = listeners.get(event) ?? [];
      list.push(callback);
      listeners.set(event, list);
      return this;
    },
    once(event, callback) {
      const wrapped = (...args) => {
        this.off(event, wrapped);
        callback(...args);
      };
      return this.on(event, wrapped);
    },
    off(event, callback) {
      listeners.set(event, (listeners.get(event) ?? []).filter((item) => item !== callback));
    },
    emit(event, ...args) {
      for (const callback of [...(listeners.get(event) ?? [])]) callback(...args);
    },
  };
}

test("confirmed window recovery reloads the renderer once and leaves the running turn alone", async () => {
  const electron = `data:text/javascript,${encodeURIComponent(`
    export class MessageChannelMain {
      constructor() {
        const ports = [0, 1].map(() => {
          const listeners = new Set();
          return {
            sent: [], closed: false,
            postMessage(data) { this.sent.push(data); },
            on(event, callback) { if (event === "message") listeners.add(callback); },
            start() {},
            close() { this.closed = true; },
            emit(data) { for (const callback of listeners) callback({ data }); },
          };
        });
        this.port1 = ports[0];
        this.port2 = ports[1];
      }
    }
    export const app = { getAppMetrics: () => [] };
    export const dialog = { showMessageBox: async () => ({ response: 0 }) };
  `)}`;
  registerHooks({ resolve(specifier, context, next) {
    return specifier === "electron" ? { url: electron, shortCircuit: true } : next(specifier, context);
  } });
  const { dialog } = await import("electron");
  const { createRendererStallRecovery } = await import("../electron/main/bootstrap/renderer-stall.ts");

  const prompts = [];
  let answer;
  dialog.showMessageBox = async (_window, options) => {
    prompts.push(options);
    return new Promise((resolve) => { answer = resolve; });
  };
  const host = {
    turns: new Map([["session-1", "turn-1"]]),
    permissions: [{ sessionId: "session-1", requestId: "perm-1", tool: "bash" }],
    bash: [{ id: "job-1", sessionId: "session-1", state: "running" }],
    toolExecutions: 1,
    draft: "UNSENT DRAFT SECRET",
  };
  const logs = [];
  const contents = emitter();
  let pid = 42;
  let reloads = 0;
  Object.assign(contents, {
    getOSProcessId: () => pid,
    isLoadingMainFrame: () => false,
    isCrashed: () => false,
    isDevToolsOpened: () => false,
    isDestroyed: () => false,
    mainFrame: { postMessage() {} },
    forcefullyCrashRenderer() { crashes += 1; },
    reload() { reloads += 1; },
  });
  let crashes = 0;
  const window = emitter();
  Object.assign(window, {
    webContents: contents,
    isFocused: () => true,
    isVisible: () => true,
    isMinimized: () => false,
    isEnabled: () => true,
    isDestroyed: () => false,
    restore() {}, show() {}, focus() {},
  });
  const recovery = createRendererStallRecovery({
    app: (category, level, message, fields) => logs.push({ category, level, message, ...fields }),
  }, () => "en", () => host.turns.keys());
  let restores = 0;
  const tray = recovery.trayItem("Reload interface", () => { restores += 1; });
  tray.click();
  assert.equal(restores, 1);

  mock.timers.enable({ apis: ["setInterval", "Date"] });
  try {
    recovery.install(window, () => true);
    contents.emit("did-finish-load");
    for (let i = 0; i < 8 && prompts.length === 0; i += 1) {
      mock.timers.tick(PROBE_INTERVAL_MS);
      await Promise.resolve();
    }
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].defaultId, 0);
    assert.equal(prompts[0].buttons[0], "Keep waiting");
    assert.equal(crashes, 0);
    answer({ response: 0 });
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    assert.equal(crashes, 0);
    assert.equal(host.toolExecutions, 1);

    tray.click();
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    assert.equal(prompts.length, 2);
    assert.equal(prompts[1].message, "Reload the interface?");
    answer({ response: 1 });
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    assert.equal(crashes, 1);

    _resetCooldownForTest();
    const reloaded = recoverRendererAfterGone(
      { reason: "killed", exitCode: 1 },
      {
        isCurrentWindow: true,
        quitting: false,
        windowCloseAccepted: false,
        windowDestroyed: false,
        webContentsDestroyed: false,
        reload: () => contents.reload(),
        log: () => {},
      },
    );
    assert.equal(reloaded, true);
    assert.equal(reloads, 1);
    assert.equal(host.turns.get("session-1"), "turn-1");
    assert.deepEqual(host.permissions, [{ sessionId: "session-1", requestId: "perm-1", tool: "bash" }]);
    assert.deepEqual(host.bash, [{ id: "job-1", sessionId: "session-1", state: "running" }]);
    assert.equal(host.toolExecutions, 1);
    assert.equal(host.turns.has("session-1"), true);
    const recorded = JSON.stringify(logs);
    assert.equal(recorded.includes(host.draft), false);
    assert.equal(recorded.includes("session-1"), false);
    assert.equal(logs.some((entry) => entry.event === "rendererStall" && entry.data.runningTurns === 1), true);
    assert.equal(logs.some((entry) => entry.event === "rendererStallRecovery"), true);
  } finally {
    contents.emit("render-process-gone");
    mock.timers.reset();
  }
});
