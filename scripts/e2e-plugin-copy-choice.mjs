// Offline overlay and restart against a real host process and disposable profile.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { register } from "node:module";
import { fileURLToPath } from "node:url";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Host, resolveHostBinary } from "./e2e/host.mjs";

const root = await mkdtemp(join(tmpdir(), "plugin-choice-"));
const data = join(root, "data");
const ship = join(root, "ship");
const pkg = join(root, "package");
const id = "pi.choice";
process.env.PI_DESKTOP_DATA_DIR = data;
register(new URL("../apps/desktop/test/helpers/ts-import-hooks.mjs", import.meta.url));
const { PluginRuntime } = await import("../apps/desktop/electron/main/plugin-runtime.ts");

async function exercise(row, configure = false) {
  const runtime = new PluginRuntime({
    hostEntry: fileURLToPath(new URL("../apps/desktop/electron/main/plugin-host-process.mjs", import.meta.url)),
    getWorkspacePath: () => root,
    spawnProcess({ entry }) {
      const child = fork(entry, [], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
      return {
        postMessage: message => child.connected && child.send(message),
        onMessage: handler => child.on("message", handler),
        onExit: handler => child.on("exit", handler),
        kill: () => child.kill(),
      };
    },
  });
  try {
    const manifest = await runtime.loadFromPath(row.path, row.permissions);
    assert.equal(manifest.version, row.version);
    if (configure) await runtime.setPluginSettings(id, { keep: true });
    assert.equal((await runtime.getPluginSettings(id))[0].value, true);
  } finally {
    await runtime.unload(id);
  }
}

async function fixture(dir, version, permissions, readScope = "docs/**") {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "manifest.json"), JSON.stringify({
    schemaVersion: 1, id, name: id, version, main: "main.js", permissions,
    fs: { read: { root: "workspace", scope: [readScope] } },
    contributes: { settings: [{ key: "keep", title: "Keep", type: "boolean", default: false }] },
  }));
  await writeFile(join(dir, "main.js"), "module.exports = {}");
}
async function boot(check, profile = data) {
  const host = new Host(resolveHostBinary(), profile, { env: {
    HOME: root, PI_CODING_AGENT_DIR: join(root, "agent"),
    PI_DESKTOP_DISABLE_PLUGIN_MARKET: "1", PI_DESKTOP_BUILTIN_PLUGINS_DIR: ship,
  } });
  try {
    await host.start();
    const current = async () => (await host.call("plugins.list")).plugins.find(p => p.id === id);
    await check(host, current);
    host.child.stdin.end();
    assert.equal((await host.exitPromise).code, 0);
  } finally {
    await host.stop();
  }
}
try {
  const grants = ["ui.view", "fs.read"];
  await fixture(pkg, "1.0.0", grants);
  let original;
  await boot(async (host, current) => {
    await host.call("plugins.installFromPath", { path: pkg, enable: true });
    await exercise(await current(), true);
    await host.call("plugins.disable", { id });
    await host.call("plugins.setScope", { id, mode: "projects", projects: [root] });
    await host.call("plugins.revokePermissions", { id, permissions: ["fs.read"] });
    original = await current();
    await assert.rejects(host.call("plugins.selectCopy", { id, builtin: true }));
  });

  // Keep the revoked upgrade profile untouched while testing live grants.
  const policyData = join(root, "policy-data");
  await boot(async (host) => {
    await host.call("plugins.installFromPath", { path: pkg, enable: true });
  }, policyData);
  for (const scope of ["docs/**", "**"]) {
    await fixture(join(ship, id), "2.0.0", grants, scope);
    await boot(async (host, current) => {
      assert.deepEqual((await current()).permissions, grants);
      await host.call("plugins.selectCopy", { id, builtin: true });
    }, policyData);
    await boot(async (host, current) => {
      const row = await current();
      assert.equal(row.source, "builtin");
      assert.deepEqual(row.fs.read.scope, [scope]);
      assert.deepEqual(row.permissions, scope === "docs/**" ? grants : ["ui.view"]);
      await host.call("plugins.selectCopy", { id, builtin: false });
    }, policyData);
    await boot(async (_host, current) => {
      const row = await current();
      assert.equal(row.version, "1.0.0");
      assert.deepEqual(row.fs.read.scope, ["docs/**"]);
      assert.deepEqual(row.permissions, grants);
    }, policyData);
    console.log("PASS fs.read policy and installed grant restoration", scope);
  }

  await fixture(join(ship, id), "2.0.0", ["ui.view", "fs.read", "shell.openExternal"]);
  let enabled = false;
  for (const [builtin, next] of [[false, true], [true, true], [true, false], [false, false]]) {
    await boot(async (host, current) => {
      const row = await current();
      assert.equal(row.version, builtin ? "2.0.0" : "1.0.0");
      assert.equal(row.path, builtin ? join(ship, id) : original.path);
      assert.equal(row.enabled, enabled);
      if (!enabled) {
        await host.call("plugins.enable", { id });
        enabled = true;
      }
      await exercise(await current());
      assert.deepEqual(row.scope, original.scope);
      assert.deepEqual(row.permissions, ["ui.view"]);
      assert.equal(row.nextBuiltin, undefined);
      assert.equal(row.alternateVersion, builtin ? "1.0.0" : "2.0.0");
      assert.equal(row.installedCopy, undefined);
      if (builtin && !next) {
        await fixture(pkg, "3.0.0", ["ui.view", "fs.read"]);
        await assert.rejects(host.call("plugins.installFromPath", {
          path: pkg, grantedPermissions: ["ui.view"],
        }), /PLUGIN_PERMISSION_DENIED/);
        assert.equal((await current()).source, "builtin");
        // The next boot loads the actual installed bytes and verifies v1 settings.
      }
      await assert.rejects(host.call("plugins.selectCopy", { id, builtin: "true" }));
      await host.call("plugins.selectCopy", { id, builtin: !builtin });
      assert.equal((await current()).nextBuiltin, !builtin);
      await host.call("plugins.selectCopy", { id, builtin: next });
      assert.equal((await current()).nextBuiltin, next === builtin ? undefined : next);
      assert.equal((await current()).version, row.version);
    });
  }
  console.log("PASS installed copy, upgrade, rejected reinstall, switches, restart, settings, scope and grants");
} finally {
  await rm(root, { recursive: true, force: true });
}
