#!/usr/bin/env node
/** Compare packaged builds using the same synthetic history and loopback stream. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { bindingForCustomModel, IPC } from "../packages/shared/dist/index.js";
import { Host } from "./e2e/host.mjs";
import { finishCleanup, launchPieCodeDesktop } from "./e2e/pie-code-desktop.mjs";
import { waitFor } from "./e2e/wait.mjs";

const [executable, label] = process.argv.slice(2);
assert(executable && label, "Usage: e2e-kylin-long-session-perf.mjs <app executable> <label>");
assert.equal(process.platform, "linux");
assert.equal(process.arch, "arm64");
const interfaces = JSON.parse(execFileSync("ip", ["-j", "link", "show", "up"], { encoding: "utf8" }));
assert.deepEqual(interfaces.flatMap(link => link.ifname ? [link.ifname] : []), ["lo"],
  "Run in a loopback-only network namespace");

const sessionCount = 12;
const messagesPerSession = 100;
const chunks = 96;
const chunkIntervalMs = 16;
const body = "Synthetic transcript cache payload. ".repeat(1024);
const model = "long-session-fixture";
const marker = "LONG-SESSION-STREAM-COMPLETE";
const createdAt = "2026-11-04T00:00:00Z";
let requests = 0;
const provider = createServer(async (req, res) => {
  if (req.url === "/v1/models") {
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ data: [{ id: model }] }));
  }
  if (req.url !== "/v1/chat/completions") return res.writeHead(404).end();
  for await (const _chunk of req) { /* Drain the synthetic prompt. */ }
  requests++;
  const frame = (delta, finishReason = null) => `data: ${JSON.stringify({
    id: "long-session", object: "chat.completion.chunk", created: 1, model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`;
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.write(frame({ role: "assistant" }));
  for (let index = 0; index < chunks; index++) {
    await delay(chunkIntervalMs);
    res.write(frame({ content: `Fixture line ${index}. ` }));
  }
  res.end(frame({ content: marker }) + frame({}, "stop") + "data: [DONE]\n\n");
});

function processRss(pid) {
  const rows = execFileSync("ps", ["-e", "-o", "pid=,ppid=,rss="], { encoding: "utf8" })
    .trim().split("\n").map(line => line.trim().split(/\s+/).map(Number));
  const descendants = new Set([pid]);
  for (let previous = 0; previous !== descendants.size;) {
    previous = descendants.size;
    for (const [child, parent] of rows) if (descendants.has(parent)) descendants.add(child);
  }
  return rows.filter(([child]) => descendants.has(child)).map(([pid, , rssKiB]) => ({ pid, rssKiB }));
}

const cpuTickRate = Number(execFileSync("getconf", ["CLK_TCK"], { encoding: "utf8" }).trim());
assert(cpuTickRate > 0);
async function measureIdleCpu(pid) {
  const sample = () => processRss(pid).flatMap(({ pid }) => {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      return [[pid, Number(fields[11]) + Number(fields[12])]];
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ESRCH") throw error;
      return [];
    }
  });
  const start = new Map(sample());
  const started = performance.now();
  await delay(2000);
  const ticks = sample().reduce((sum, [pid, total]) =>
    sum + (start.has(pid) ? total - start.get(pid) : 0), 0);
  return { elapsedMs: performance.now() - started, ticks, tickRate: cpuTickRate };
}

async function measureWheel(cdp, evaluate) {
  const layout = () => evaluate(`(() => {
    const el = document.querySelector('[data-session-pane][data-visible="true"] [data-scroll-owner="transcript"]');
    const box = el.getBoundingClientRect();
    const points = [[0.5, 0.3], [0.3, 0.5], [0.7, 0.65]].map(([a, b]) => ({
      x: Math.round(box.left + box.width * a), y: Math.round(box.top + box.height * b),
    }));
    const point = points.find(({ x, y }) => el.contains(document.elementFromPoint(x, y))) ?? points[0];
    const target = document.elementFromPoint(point.x, point.y);
    return { top: el.scrollTop, max: el.scrollHeight - el.clientHeight,
      ...point, width: box.width, height: box.height, target: target?.className,
      pointerInside: el.contains(target),
    };
  })()`);
  const before = await layout();
  const { x, y } = before;
  const deltaY = before.top > 4 ? -360 : 360;
  await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  const started = performance.now();
  for (let attempt = 0; attempt < 6; attempt++) {
    await cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY });
    await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    const after = await layout();
    if (Math.abs(after.top - before.top) > 1) {
      return { before, after, attempts: attempt + 1, observedMs: performance.now() - started };
    }
  }
  return { before, after: await layout(), error: "No transcript motion after six input events" };
}

const scratch = await mkdtemp(join(tmpdir(), "pie-long-session-"));
const dataDir = join(scratch, "data");
const binary = join(dirname(executable), "resources", "bin", "pi-desktop-host-core");
const env = {
  PATH: process.env.PATH, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY,
  HOME: scratch, PI_DESKTOP_DATA_DIR: dataDir, PI_CODING_AGENT_DIR: join(scratch, "agent"),
};
const host = new Host(binary, dataDir, { env, quiet: true });
const failures = [];
let desktop;
let measurements;
let memoryTimer;
let peakRssKiB = 0;
let memorySamples = 0;
try {
  await new Promise((resolve, reject) => provider.once("error", reject).listen(0, "127.0.0.1", resolve));
  await host.start();
  await host.call("settings.set", {
    language: "en", onboardingDismissed: true, autoGenerateTitle: false, closeBehavior: "quit",
  });
  const { provider: configured } = await host.call("providers.create", {
    name: model, vendorKey: "custom", type: "openai_compatible", protocol: "openai_compatible",
    authKind: "none", baseUrl: `http://127.0.0.1:${provider.address().port}/v1`,
    apiStyle: "chat_completions", defaultModelId: model, models: [bindingForCustomModel(model)],
  });
  const sessions = [];
  for (let index = 0; index <= sessionCount; index++) {
    const { session } = await host.call("session.create", {
      title: `Fixture ${index}`, mode: "agent", permissionMode: "ask", providerId: configured.id, modelId: model,
    });
    const tail = `FIXTURE-TAIL-${index}`;
    const messages = Array.from({ length: messagesPerSession }, (_, row) => ({
      id: `fixture-${index}-${row}`, role: row % 2 ? "assistant" : "user", createdAt, status: "complete",
      content: row === messagesPerSession - 1 ? tail : index !== 0 && row % 2 ? `${row}. ${body}` : `Message ${row}.`,
    }));
    await host.call("session.replaceMessages", { sessionId: session.id, messages });
    sessions.push({ id: session.id, tail });
  }
  await host.stop();
  desktop = await launchPieCodeDesktop({ executable, env, detached: true, args: ["--lang=en-US"] });
  memoryTimer = setInterval(() => {
    const rssKiB = processRss(desktop.child.pid).reduce((total, row) => total + row.rssKiB, 0);
    peakRssKiB = Math.max(peakRssKiB, rssKiB);
    memorySamples++;
  }, 250).unref();
  const { cdp, evaluate, invoke } = desktop;
  await waitFor(() => evaluate("!!document.querySelector('[data-sidebar-session-row]')"), 15_000, "session catalog");
  await waitFor(() => evaluate('typeof window.__PI_DESKTOP__?.skipStartupOverlays === "function"'),
    5000, "startup overlay automation ready");
  await evaluate("window.__PI_DESKTOP__.skipStartupOverlays()");
  await waitFor(() => evaluate("!document.querySelector('[aria-modal=true]')"), 5000, "startup overlays dismissed");
  await evaluate("document.querySelector('[data-action=\"recent-sessions-load-more\"]')?.click()");
  const reads = [];
  const rowSelector = index => `[data-sidebar-session-row="${sessions[index].id}"] .thread-item-main`;
  const select = async (index) => {
    const { id, tail } = sessions[index];
    const row = rowSelector(index);
    await waitFor(() => evaluate(`!!document.querySelector(${JSON.stringify(row)})`), 15_000, `sidebar session ${index}`);
    reads.push({ index, ...await evaluate(`new Promise((resolve, reject) => {
      const started = performance.now();
      let ms;
      document.querySelector(${JSON.stringify(row)}).click();
      const sample = () => {
        const pane = document.querySelector(${JSON.stringify(`[data-session-pane="${id}"][data-visible="true"]`)});
        const elapsed = performance.now() - started;
        const tailMounted = pane?.textContent.includes(${JSON.stringify(tail)}) ?? false;
        if (tailMounted) ms ??= elapsed;
        if (pane && ms !== undefined && !pane.querySelector('.transcript-settle-veil[data-phase="covering"]')) {
          resolve({ ms, revealMs: elapsed, tailMountedAtReveal: tailMounted });
          return;
        }
        if (elapsed > 8000) reject(new Error(ms === undefined
          ? "Session ${index}: tail marker did not mount"
          : "Session ${index}: selected pane did not finish revealing after the tail first mounted"));
        else requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    })`) });
  };
  const measureMemory = async () => {
    await cdp("HeapProfiler.collectGarbage", {});
    const rendererHeap = await cdp("Runtime.getHeapUsage", {});
    return { rendererHeap, rss: processRss(desktop.child.pid) };
  };
  await select(0);
  const initialMemory = await measureMemory();
  for (let index = 1; index <= 6; index++) {
    const row = JSON.stringify(rowSelector(index));
    await evaluate(`document.querySelector(${row}).dispatchEvent(new PointerEvent("pointerover", { bubbles: true }))`);
    await delay(450);
    await evaluate(`document.querySelector(${row}).dispatchEvent(new PointerEvent("pointerout", { bubbles: true }))`);
  }
  const hoverMemory = await measureMemory();
  for (let index = 1; index <= sessionCount; index++) await select(index);
  const switchedMemory = await measureMemory();
  for (const index of [11, 1, 9, 2, 10, 3, 12]) await select(index);
  await select(0);
  const settledMemory = await measureMemory();
  const sessionId = sessions[0].id;
  await evaluate(`(() => {
    const target = ${JSON.stringify(sessionId)};
    const bridge = window.piDesktop;
    const probe = window.longSessionPerf = { frames: [], changes: [], events: [], ended: null };
    const offEvent = bridge.on(bridge.channels.event.agentMessage, ({sessionId, event}) => {
      if (sessionId !== target) return;
      probe.events.push({ type: event.type, ms: performance.now() });
      if (event.type === "agent_end" || event.type === "error") probe.ended = performance.now();
    });
    const offChange = bridge.on(bridge.channels.event.sessionsChanged, event => probe.changes.push({
      ms: performance.now(), reason: event?.reason ?? null, namesCurrentSession: event?.sessionId === target,
    }));
    let previous;
    requestAnimationFrame(function sample(now) {
      if (previous !== undefined) probe.frames.push(now - previous);
      previous = now;
      if (probe.ended === null || now - probe.ended < 350) requestAnimationFrame(sample);
      else { offEvent(); offChange(); probe.settled = true; }
    });
  })()`);
  await invoke(IPC.invoke.agentPrompt, { sessionId, content: "Start the fixed loopback stream." });
  const stream = await waitFor(() => evaluate("window.longSessionPerf.settled && window.longSessionPerf"),
    20_000, "fixed stream and post-turn window");
  assert(stream.events.some(event => event.type === "message_update"), JSON.stringify(stream.events));
  assert.equal(stream.events.at(-1).type, "agent_end");
  assert.equal(requests, 1);
  await waitFor(async () => {
    const { session } = await invoke(IPC.invoke.sessionGet, sessionId);
    return session?.messages.at(-1)?.content?.endsWith(marker);
  }, 10_000, "durable loopback reply");
  const idleCpu = await measureIdleCpu(desktop.child.pid);
  const wheel = await measureWheel(cdp, evaluate).catch(error => ({ error: error.message }));
  measurements = {
    idleCpu, wheel, peakRssKiB, memorySamples,
    label, fixture: { sessionCount, messagesPerSession, bodyBytes: Buffer.byteLength(body), chunks, chunkIntervalMs },
    reads, initialMemory, hoverMemory, switchedMemory, settledMemory, stream,
  };
  await desktop.quit();
} catch (error) {
  failures.push(error);
} finally {
  clearInterval(memoryTimer);
  await finishCleanup(
    failures,
    () => desktop?.forceStop(),
    () => host.stop(),
    () => {
      provider.closeAllConnections();
      return new Promise(resolve => provider.close(resolve));
    },
    () => rm(scratch, { recursive: true, force: true, maxRetries: 3 }),
  );
}
console.log(JSON.stringify(measurements));
