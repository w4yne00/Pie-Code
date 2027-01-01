/** Run from the repo root with the v34 and v38 Host executables, in that order. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { bindingForCustomModel } from "../packages/shared/dist/model-catalog.js";
import { Host } from "./e2e/host.mjs";
import { writeFixturePlugin } from "./e2e/kylin-upgrade-plugin.mjs";

const [old, next] = process.argv.slice(2);
const rehearsal = next === "--rehearse-v34";
const candidate = rehearsal ? old : next;
const expectedSchema = rehearsal ? 34 : 38;
assert.ok(old && candidate, "Supply the v34 and v38 Host binaries");
const run = promisify(execFile);
const root = await realpath(await mkdtemp(join(tmpdir(), "pie-0252-")));
const home = join(root, "home");
const project = join(root, "project");
const source = { data: join(home, ".pie-code"), browser: join(home, ".config/Pie Code") };
const target = join(root, "moved");
const backup = join(root, "cold");
const plugin = "fixture.upgrade";
const office = "pie.office-runtime";
const mode = join(home, ".pi/modes/review/mode.md");
const document = "---\nname: review\nlabel: Review\npermission: contract\n---\nReview only.\n";
const env = {
  HOME: home, XDG_CONFIG_HOME: join(home, ".config"), USERPROFILE: home,
  PI_DESKTOP_AGENTS_DIR: join(home, ".agents"), PI_DESKTOP_DISABLE_PLUGIN_MARKET: "1",
  PI_DESKTOP_BUILTIN_PLUGINS_DIR: join(root, "builtin"),
};
const settings = {
  language: "zh-CN", theme: "light", defaultPermissionMode: "ask",
  fontFamily: "Noto Sans CJK SC", codeFontFamily: "DejaVu Sans Mono",
  replyFontFamily: "Noto Serif CJK SC", recentSessionsHeight: 6, recentSessionsPageSize: 15,
};
const model = "offline-model";
const browserMarker = "Local Storage/leveldb/fixture";
const pluginMarker = `plugins/data/${plugin}/settings.json`;
const pointer = join(source.browser, "storage-location.json");
const db = join(target, "data/pi.sqlite");
const hash = async path => createHash("sha256").update(await readFile(path)).digest("hex");
function transcript(id) {
  const database = new DatabaseSync(db, { readOnly: true });
  try {
    return database.prepare("SELECT * FROM messages WHERE session_id = ? ORDER BY seq").all(id);
  } finally {
    database.close();
  }
}
const profile = async (action, ...args) => (await run("python3", [
  "scripts/kylin-profile.py", action, backup, "--relocated", target, "--stopped", ...args,
], { env: { ...process.env, ...env } })).stdout.trim();

async function put(path, text) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

async function withHost(binary, data, operation) {
  const host = new Host(resolve(binary), data, { env });
  try {
    await host.start();
    await operation(host);
    if (!host.exited) {
      host.child.stdin.end();
      const timeout = setTimeout(() => host.child.kill("SIGKILL"), 10000);
      try {
        assert.equal((await host.exitPromise).code, 0);
      } finally {
        clearTimeout(timeout);
      }
    }
  } finally {
    await host.stop();
  }
}

async function seed(host) {
  await host.call("settings.set", settings);
  await host.call("secrets.set", { secretRef: "secret:upgrade-fixture", value: "synthetic" });
  await host.call("workspace.set", { path: project });
  const { provider } = await host.call("providers.create", {
    name: "Offline", vendorKey: "custom", baseUrl: "http://127.0.0.1:11434/v1",
    authKind: "none", apiStyle: "chat_completions", defaultModelId: model,
    models: [bindingForCustomModel(model)],
  });
  const { session } = await host.call("session.create", {
    title: "Old conversation", projectPath: project, mode: "agent", permissionMode: "ask",
    providerId: provider.id, modelId: model,
  });
  await host.call("session.configure", { id: session.id, mode: "agent", permissionMode: "ask" });
  for (const role of ["user", "assistant"]) {
    await host.call("session.appendMessage", { sessionId: session.id, message: {
      id: role, role, content: "Original " + role, status: "complete", createdAt: "2026-12-01T00:00:00Z",
    } });
  }
  await host.call("skills.create", { level: "global", shape: "directory", id: "retain",
    name: "retain", description: "Local Skill", body: "# Retain", enabled: false });
  await host.call("skills.setEnabled", { level: "global", id: "retain", projectPath: project, enabled: true });
  const path = join(root, "plugin");
  await writeFixturePlugin(path, plugin, "Upgrade");
  const manifest = join(path, "manifest.json");
  const permissions = ["fs.read.workspace", "fs.write.workspace"];
  await writeFile(manifest, JSON.stringify({ ...JSON.parse(await readFile(manifest)), permissions }));
  await host.call("plugins.installFromPath", { path, enable: true, grantedPermissions: permissions });
  await host.call("plugins.revokePermissions", { id: plugin, permissions: ["fs.write.workspace"] });
  for (const id of [office, plugin]) {
    await host.call("plugins.setScope", { id, mode: "projects", projects: [project] });
  }
  await host.call("plugins.enable", { id: office });
  return session.id;
}

async function inspect(host, id) {
  const secret = await host.call("secrets.getForRuntime", { secretRef: "secret:upgrade-fixture" });
  assert.ok(secret.value === "synthetic", "Fixture credential unavailable");
  const prefs = await host.call("settings.get");
  for (const [key, value] of Object.entries(settings)) assert.equal(prefs[key], value, key);
  const { session } = await host.call("session.get", { id });
  assert.equal(session.projectPath, project);
  assert.equal(session.permissionMode, "ask");
  assert.equal(session.modelId, model);
  assert.deepEqual(session.messages.map(m => m.content), ["Original user", "Original assistant"]);
  const { sessions } = await host.call("session.list");
  assert.ok(sessions.some(s => s.id === id && s.title === "Old conversation"));
  const provider = (await host.call("providers.list")).providers.find(p => p.id === session.providerId);
  assert.equal(provider.baseUrl, "http://127.0.0.1:11434/v1");
  const { plugins } = await host.call("plugins.list");
  for (const key of [office, plugin]) {
    const entry = plugins.find(p => p.id === key);
    assert.equal(entry.enabled, true);
    assert.deepEqual(entry.scope, { mode: "projects", projects: [project] });
    if (key === office) assert.equal(entry.bundled, true);
    else assert.deepEqual(entry.permissions, ["fs.read.workspace"]);
  }
  const { skills } = await host.call("skills.active", { projectPath: project });
  assert.ok(skills.some(skill => skill.id === "retain"));
  const outside = await host.call("skills.active", { projectPath: root });
  assert.ok(!outside.skills.some(skill => skill.id === "retain"));
  assert.equal(await readFile(mode, "utf8"), document);
  assert.equal(await readFile(join(target, "browser", browserMarker), "utf8"), "Pie Code");
  assert.equal(await readFile(join(target, "data", pluginMarker), "utf8"), '{"baselineMarker":"keep"}');
  assert.equal(await readFile(join(project, "original"), "utf8"), "untouched");
  assert.deepEqual(JSON.parse(await readFile(pointer)).roots, {
    data: join(target, "data"), browser: join(target, "browser"),
  });
  return { messages: session.messages, provider };
}

try {
  await mkdir(target);
  await put(join(project, "original"), "untouched");
  await put(mode, document);
  await put(join(source.browser, browserMarker), "Pie Code");
  await cp("apps/desktop/resources/office-runtime", join(env.PI_DESKTOP_BUILTIN_PLUGINS_DIR, office),
    { recursive: true });
  let id;
  await withHost(old, source.data, async host => { id = await seed(host); });
  await put(join(source.data, pluginMarker), '{"baselineMarker":"keep"}');
  const original = await hash(join(source.data, "pi.sqlite"));
  const { build } = createRequire(resolve("packages/agent-runtime/package.json"))("esbuild");
  const outfile = join(root, "storage.mjs");
  await build({ entryPoints: ["apps/desktop/electron/main/storage/files.ts"], outfile,
    bundle: true, platform: "node", format: "esm", alias: { "original-fs": "node:fs" } });
  const { migrateFiles } = await import(pathToFileURL(outfile).href);
  const job = { source, target, anchor: source.browser, id: randomUUID(), progress() {} };
  await assert.rejects(migrateFiles({ ...job, relocate: async () => { throw Error("interrupted"); } }),
    /interrupted/);
  const roots = await migrateFiles({ ...job, relocate: (from, to) =>
    run(resolve(old), ["--relocate-data", from, to], { env: { ...process.env, ...env } }) });
  await put(pointer, JSON.stringify({ version: 1, roots, backups: [source] }));
  let expected;
  await withHost(old, roots.data, async host => { expected = await inspect(host, id); });
  const before = await hash(db);
  const rows = transcript(id);
  assert.equal(rows.length, 2);
  const args = ["--sha256", await profile("backup")];
  await profile("verify", ...args);
  console.log("PASS v34 relocation retry, preferences, project permissions, Office scope and cold copy");
  await withHost(candidate, roots.data, async host => {
    host.child.kill("SIGKILL");
    assert.equal((await host.exitPromise).signal, "SIGKILL");
  });
  let fresh;
  await withHost(candidate, roots.data, async host => {
    assert.deepEqual(await inspect(host, id), expected);
    fresh = (await host.call("session.create", { title: "After upgrade", projectPath: project })).session.id;
  });
  assert.equal((await readFile(db)).readUInt32BE(60), expectedSchema, "Wrong schema after restart");
  const upgraded = transcript(id);
  if (!rehearsal) {
    for (const row of upgraded) {
      assert.equal(row.user_round, null, "Do not classify historical messages as new turns");
      delete row.user_round;
    }
  }
  assert.deepEqual(upgraded, rows);
  await withHost(candidate, roots.data, async host => {
    assert.deepEqual(await inspect(host, id), expected);
    assert.equal((await host.call("session.get", { id: fresh })).session.title, "After upgrade");
    if (!rehearsal) {
      for (const sessionId of [id, fresh]) {
        await host.call("session.configure", { id: sessionId, mode: "agent", permissionMode: "auto" });
        const { turnId } = await host.call("session.beginTurn", { sessionId });
        await host.call("session.appendMessage", { sessionId, turnId, message: {
          id: randomUUID(), role: "user", content: "Deliver file", createdAt: new Date().toISOString(),
        } });
        const result = await host.call("tools.execute", { sessionId, turnId, mode: "agent",
          toolName: "Write", toolCallId: "deliver", args: { path: "output.txt", content: sessionId } });
        assert.equal(result.ok, true);
        await host.call("session.endTurn", { turnId, status: "completed" });
        const { count } = await host.call("sessionArtifacts.usage", { sessionId });
        assert.equal(count, sessionId === fresh ? 1 : 0, "Eligibility must survive restart");
      }
    }
  });
  console.log(rehearsal ? "PASS v34-only restart rehearsal (no upgrade)" :
    `PASS v${expectedSchema} first-open interruption, restart, old messages and new session`);
  await profile("restore", ...args);
  assert.equal(await hash(db), before);
  await withHost(old, roots.data, async host => {
    assert.deepEqual(await inspect(host, id), expected);
    assert.ok(!(await host.call("session.list")).sessions.some(s => s.id === fresh));
  });
  await profile("verify", ...args);
  assert.equal(await hash(join(source.data, "pi.sqlite")), original);
  console.log("PASS matching v34 recovery and unchanged original database");
} finally {
  await rm(root, { recursive: true, force: true });
}
