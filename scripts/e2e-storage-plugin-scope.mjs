/** Offline copy, real Host registry and a Node child behind the plugin tool dispatcher. */
import assert from "node:assert/strict";
import { execFileSync, fork } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Host, resolveHostBinary } from "./e2e/host.mjs";
import { isActiveInProject } from "../packages/shared/src/activation.ts";

const root = await mkdtemp(join(await realpath(tmpdir()), "activation-"));
process.env.PI_DESKTOP_DATA_DIR = join(root, "runtime");
const main = resolve("apps/desktop/electron/main");
register(pathToFileURL(resolve("apps/desktop/test/helpers/ts-import-hooks.mjs")));
const { PluginRuntime } = await import(pathToFileURL(join(main, "plugin-runtime.ts")));
const { createHostRuntime } = await import(pathToFileURL(join(main, "runtime/host.ts")));
const binary = resolveHostBinary();
const parent = join(root, "old");
const source = join(parent, "data");
const dest = join(root, "new/data");
const sessions = new Map();
const sibling = join(parent, "sibling");
const external = join(root, "external");
const excluded = join(root, "external-other");
const id = "migration-probe";
const permissions = ["agent.tool.register", "fs.read", "fs.write"];
const plugin = `module.exports = {
  onLoad: async () => pi.agent.registerTool({
    name: "probe", description: "Read or write fixture", risk: "high", schema: { type: "object" },
    execute: async ({ write }) => write ? pi.fs.writeText("sample.txt", "changed") : pi.fs.readText("sample.txt"),
  }),
};`;

async function profile(data, action) {
  const host = new Host(binary, data, { env: { HOME: root, PI_CODING_AGENT_DIR: join(root, "agent") } });
  try {
    await host.start();
    await action(host);
  } finally {
    try {
      host.child.stdin.end();
      assert.equal((await host.exitPromise).code, 0);
    } finally {
      await host.stop();
    }
  }
}

function spawnProcess({ entry }) {
  const child = fork(entry, [], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  return {
    postMessage: message => { if (child.connected) child.send(message); },
    onMessage: handler => child.on("message", handler),
    onExit: handler => child.on("exit", handler),
    kill: () => child.kill(),
  };
}

// Replace only the notification transport and turn lifecycle. The real dispatcher
// checks project membership before invoking the child and its filesystem broker.
async function exercise(host, data, phase, writable = false) {
  const record = (await host.call("plugins.list")).plugins.find(p => p.id === id);
  assert.equal(record.enabled, true);
  let workspace;
  const plugins = new PluginRuntime({
    hostEntry: join(main, "plugin-host-process.mjs"), spawnProcess, getWorkspacePath: () => workspace,
  });
  let notify;
  let answer;
  const bridge = {
    onNotification(handler) { notify = handler; },
    onExit() {},
    async call(method, payload) {
      assert.equal(method, "plugins.resolveExecution");
      answer(payload);
    },
  };
  const sessionProjects = new Map();
  createHostRuntime({
    runtimeState: { host: bridge }, sessionProjects, plugins,
    pluginActiveInProject: (key, path) => key === id && isActiveInProject(record, path),
    isTurnDispatchable: () => true, logger: { app() {} },
  }).wireHost(bridge);
  try {
    await plugins.loadFromPath(record.path, record.permissions);
    const toolName = plugins.getTools()[0].fullName;
    for (const [path, expected] of [[external, "external"], [sibling, "sibling"], [excluded, null], [join(data, "project"), "inside"]]) {
      const sessionId = sessions.get(expected ?? "excluded");
      const { session } = await host.call("session.get", { id: sessionId });
      assert.equal(session.projectPath, path);
      workspace = session.projectPath;
      sessionProjects.set(sessionId, workspace);
      const invoke = write => new Promise((resolveCall, reject) => {
        const timer = setTimeout(() => reject(new Error("plugin response timeout")), 10000);
        answer = reply => { clearTimeout(timer); resolveCall(reply); };
        notify("plugins.execute", { sessionId, turnId: "turn", executionId: "probe", mode: "agent", toolName, args: { write } });
      });
      const read = await invoke(false);
      const write = await invoke(true);
      console.log(phase, expected ?? "excluded", read.errorCode ?? read.content, write.errorCode ?? write.ok);
      if (expected) {
        assert.equal(read.content, expected);
        if (writable) {
          assert.equal(write.ok, true);
          assert.equal(await readFile(join(path, "sample.txt"), "utf8"), "changed");
          await writeFile(join(path, "sample.txt"), expected);
        } else assert.equal(write.errorCode, "PERMISSION_DENIED");
      } else {
        assert.equal(read.errorCode, "TOOL_NOT_FOUND");
        assert.equal(write.errorCode, "TOOL_NOT_FOUND");
      }
      assert.equal(await readFile(join(path, "sample.txt"), "utf8"), expected ?? "excluded");
    }
  } finally {
    await plugins.unload(id);
  }
}

try {
  const pkg = join(root, "fixture");
  await mkdir(pkg);
  await writeFile(join(pkg, "manifest.json"), JSON.stringify({
    schemaVersion: 1, id, version: "1.0.0", name: id, main: "main.js", permissions,
    fs: { read: { scope: ["sample.txt"] }, write: { scope: ["sample.txt"] } },
  }));
  await writeFile(join(pkg, "main.js"), plugin);
  await profile(source, async host => {
    for (const [path, content] of [[join(source, "project"), "inside"], [external, "external"], [sibling, "sibling"], [excluded, "excluded"]]) {
      await mkdir(path, { recursive: true });
      await writeFile(join(path, "sample.txt"), content);
      const { session } = await host.call("session.create", { projectPath: path, title: content });
      sessions.set(content, session.id);
    }
    await host.call("plugins.installFromPath", { path: pkg, enable: true, grantedPermissions: permissions });
    await host.call("plugins.setScope", { id, mode: "projects", projects: [parent, external] });
    await exercise(host, source, "control", true);
    await host.call("plugins.revokePermissions", { id, permissions: ["fs.write"] });
    await exercise(host, source, "revoked");
  });
  await profile(source, host => exercise(host, source, "restart"));
  const backup = join(root, "backup");
  await cp(source, backup, { recursive: true });
  await rename(source, join(root, "offline-original"));
  await cp(backup, source, { recursive: true });
  await profile(source, host => exercise(host, source, "restored"));
  await cp(source, dest, { recursive: true });
  execFileSync(binary, ["--relocate-data", source, dest]);
  await profile(dest, host => exercise(host, dest, "moved"));
  await profile(dest, host => exercise(host, dest, "reopened"));
  // Keep a second cold copy in global mode, as selected by ScopeControl.
  const remembered = join(root, "remembered/data");
  await profile(source, async host => {
    await host.call("plugins.setScope", { id, mode: "global", projects: [parent, external] });
  });
  await cp(source, remembered, { recursive: true });
  execFileSync(binary, ["--relocate-data", source, remembered]);
  await profile(remembered, async host => {
    const saved = (await host.call("plugins.list")).plugins.find(item => item.id === id);
    assert.equal(saved.scope.mode, "global");
    assert.equal(saved.enabled, true);
    await host.call("plugins.setScope", { id, mode: "projects", projects: saved.scope.projects });
    await exercise(host, remembered, "selected-again");
  });
  await profile(remembered, host => exercise(host, remembered, "selected-reopened"));
} finally {
  await rm(root, { recursive: true, force: true });
}
