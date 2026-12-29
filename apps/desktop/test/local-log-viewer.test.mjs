import assert from "node:assert/strict";
import { execFileSync, fork } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, realpathSync, readFileSync, renameSync, statSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const adapter = fileURLToPath(new URL("../../../scripts/adapt-local-log-viewer.mjs", import.meta.url));
const archive = process.env.PIE_LOG_VIEWER_ARCHIVE;

function scratch(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pie-local-viewer-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function adapt(input, output) {
  execFileSync(process.execPath, [adapter, input, output], { stdio: "pipe" });
}

test("reject an unpinned archive before creating output", (t) => {
  const root = scratch(t);
  const dest = join(root, "viewer");
  assert.throws(() => adapt(import.meta.filename, dest), /SHA-256 mismatch/);
  assert.equal(existsSync(dest), false);
});

test("pinned local viewer uses one-file grants through PluginRuntime", {
  skip: !archive && "set PIE_LOG_VIEWER_ARCHIVE to the offline 0.2.1 archive",
}, async (t) => {
  const root = scratch(t);
  const dest = join(root, "viewer");
  adapt(archive, dest);
  const previous = process.env.PI_DESKTOP_DATA_DIR;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_DESKTOP_DATA_DIR;
    else process.env.PI_DESKTOP_DATA_DIR = previous;
  });
  const manifest = JSON.parse(readFileSync(join(dest, "manifest.json")));
  const id = "pi.log-viewer";
  assert.equal(manifest.id, id);
  assert.equal(manifest.version, "0.2.1");
  assert.equal(manifest.enabledByDefault, false);
  writeFileSync(join(dest, "marker"), "private");
  assert.throws(() => adapt(archive, dest), /EEXIST/);
  assert.equal(readFileSync(join(dest, "marker"), "utf8"), "private");
  const renderer = readFileSync(join(dest, "renderer/app.js"), "utf8");
  assert.doesNotMatch(readFileSync(join(dest, "renderer/index.html"), "utf8"), /type="file"|选择日志文件/);
  assert.match(renderer, /fs\.registerDropped/);
  assert.doesNotMatch(renderer, /fs\.requestDirectory|engine\.listDir/);
  execFileSync(process.execPath, ["--check", join(dest, "renderer/app.js")]);

  process.env.PI_DESKTOP_DATA_DIR = join(root, "data");
  register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
  const { PluginRuntime } = await import("../electron/main/plugin-runtime.ts");
  const hostEntry = fileURLToPath(new URL("../electron/main/plugin-host-process.mjs", import.meta.url));
  const audits = [];
  let panel;
  const runtime = new PluginRuntime({
    hostEntry,
    openPanel: async (request) => { panel = request; },
    audit: (entry) => audits.push(entry),
    spawnProcess({ entry }) {
      const child = fork(entry, [], {
        env: { HOME: root, USERPROFILE: root },
        serialization: "advanced",
        execArgv: ["--permission", "--allow-fs-read=" + dest, "--allow-fs-read=" + entry],
        stdio: ["ignore", "ignore", "inherit", "ipc"],
      });
      return {
        postMessage: (message) => { if (child.connected) child.send(message); },
        onMessage: (handler) => child.on("message", handler),
        onExit: (handler) => child.on("exit", handler),
        kill: () => child.kill(),
      };
    },
  });
  t.after(async () => { if (runtime.listLoaded().length) await runtime.unload(id); });
  await runtime.loadFromPath(dest, manifest.permissions);
  await runtime.getCommands().find((c) => c.id === "log-viewer.open").run();
  assert.equal(panel.pluginId, id);
  const invoke = (op, args) => runtime.invokePanelBridge(id, "engine." + op, args);
  const path = join(root, "授权.log");
  const other = join(root, "未选择.log");
  writeFileSync(other, "private");
  const n = 200000;
  writeFileSync(path, Array.from({ length: n }, (_, i) =>
    "2026-12-29 " + ((i+1)%10000 ? "INFO 正常运行，请等待" : "ERROR 请求超时") + " 服务日志 " + (i+1) + "\n").join(""));
  await assert.rejects(runtime.invokePanelBridge(id, "fs.registerDropped", { path }), /not dropped/);
  const { grantId } = await runtime.invokePanelBridge(id, "fs.registerDropped", { path }, { droppedPath: path });
  await assert.rejects(invoke("listDir", { path: root }), /denied/i);
  await assert.rejects(invoke("openFile", { path }), /denied/i);
  await assert.rejects(invoke("openDropped", { path: other, grantId }), /grant|denied/i);
  const { fileId } = await invoke("openDropped", { path, grantId });
  const filter = { query: "请求超时" };
  const hits = [];
  let fromLine = 1;
  for (let i = 0; i < 100; i++) {
    const page = await invoke("page", { fileId, filter, fromLine, count: 3 });
    hits.push(...page.lines.map((line) => line.no));
    if (page.eof) break;
    assert.ok(page.scanEndLine > fromLine);
    fromLine = page.scanEndLine;
  }
  assert.deepEqual(hits, Array.from({ length: 20 }, (_, i) => (i+1)*10000));
  await invoke("setFollow", { fileId, follow: true });
  for (let i = 0; i < 20; i++) {
    if ((await invoke("poll", { fileId, sinceLine: n })).indexDone) break;
  }
  appendFileSync(path, "ERROR 请求超时 新增\n");
  const poll = await invoke("poll", { fileId, sinceLine: n });
  assert.equal(poll.events[0].type, "append");
  assert.equal((await invoke("page", { fileId, filter, fromLine: n+1 })).lines[0].text, "ERROR 请求超时 新增");
  for (const api of ["fs.stat", "fs.readRange"]) assert.ok(audits.some((a) => a.api === api && a.ok));
  const { jobId } = await invoke("searchStart", { fileId, query: filter.query });
  let status;
  for (let i = 0; i < 200; i++) {
    status = await invoke("searchStatus", { jobId });
    if (status.status !== "running") break;
    await delay(25);
  }
  assert.equal(status.status, "done");
  assert.equal(status.matchCount, 21);
  assert.equal((await invoke("searchMatches", { jobId })).matches.length, 21);
  const size = statSync(path).size;
  for (const length of [size, size + 100]) {
    renameSync(path, path + length);
    const first = "换档 " + length + "\n";
    writeFileSync(path, first + ("a".repeat(99) + "\n").repeat(Math.floor((length - Buffer.byteLength(first)) / 100)));
    appendFileSync(path, " ".repeat(length - statSync(path).size));
    const rotated = await invoke("poll", { fileId, sinceLine: n+1 });
    assert.equal(rotated.rotated, true);
    assert.equal((await invoke("page", { fileId, fromLine: 1, count: 1 })).lines[0].text, first.trim());
  }
  runtime.listLoaded()[0].permissions.delete("fs.read");
  for (const op of ["page", "poll"]) await assert.rejects(invoke(op, { fileId }), /permission|denied/i);
  for (const op of ["searchStatus", "searchMatches"]) await assert.rejects(invoke(op, { jobId }), /permission|denied/i);
  await runtime.unload(id);
  await runtime.loadFromPath(dest, manifest.permissions);
  assert.deepEqual((await invoke("restoreState", {})).tabs, []);
  await assert.rejects(invoke("openDropped", { path, grantId }), /grant|denied/i);
});

test("isolated Rust Host discovers the local viewer disabled and respects an installed copy", {
  skip: !archive && "requires the private archive, built shared package and Host",
}, async (t) => {
  const { Host, resolveHostBinary } = await import("../../../scripts/e2e/host.mjs");
  const { writeFixturePlugin, verifyPluginPrivateData } = await import("../../../scripts/e2e/kylin-upgrade-plugin.mjs");

  const root = scratch(t);
  const id = "pi.log-viewer";
  const local = join(root, "local");
  const source = join(root, "fixture");
  const project = join(root, "project");
  const settings = join(root, "existing/plugins/data", id, "settings.json");
  mkdirSync(local);
  mkdirSync(project);
  adapt(archive, join(local, "viewer"));
  await writeFixturePlugin(source, id, "Private fixture");
  const file = join(source, "manifest.json");
  const permissions = ["ui.panel", "clipboard.write"];
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file)), permissions }));
  let saved;
  for (const phase of ["clean", "install", "disabled", "enabled"]) {
    const host = new Host(resolveHostBinary(), join(root, phase === "clean" ? "clean" : "existing"), {
      env: {
        HOME: root, USERPROFILE: root, XDG_CONFIG_HOME: root,
        PI_DESKTOP_AGENTS_DIR: join(root, ".agents"),
        PI_DESKTOP_DISABLE_PLUGIN_MARKET: "1",
        PI_DESKTOP_BUILTIN_PLUGINS_DIR: phase === "install" ? join(root, "empty") : local,
      },
    });
    const record = async () => (await host.call("plugins.list")).plugins.find((p) => p.id === id);
    try {
      await host.start();
      const row = await record();
      if (phase === "clean") {
        assert.equal(row.source, "builtin");
        assert.equal(row.version, "0.2.1");
        assert.equal(row.enabled, false);
      } else if (phase === "install") {
        assert.equal(row, undefined);
        await host.call("plugins.installFromPath", { path: source, enable: true, grantedPermissions: permissions });
        await host.call("plugins.setScope", { id, mode: "projects", projects: [project] });
        await host.call("plugins.revokePermissions", { id, permissions: ["clipboard.write"] });
        await host.call("plugins.disable", { id });
        saved = await record();
        mkdirSync(dirname(settings), { recursive: true });
        writeFileSync(settings, JSON.stringify({ baselineMarker: "keep" }));
      } else {
        assert.equal(row.bundled, true);
        for (const key of ["source", "path", "version"]) assert.equal(row[key], saved[key]);
        assert.equal(row.enabled, phase === "enabled");
        assert.deepEqual(row.scope, { mode: "projects", projects: [project] });
        assert.deepEqual(row.permissions, ["ui.panel"]);
        await verifyPluginPrivateData(settings, "keep");
        if (phase === "disabled") await host.call("plugins.enable", { id });
      }
      host.child.stdin.end();
      assert.equal((await host.exitPromise).code, 0);
    } finally {
      await host.stop();
    }
  }
});
