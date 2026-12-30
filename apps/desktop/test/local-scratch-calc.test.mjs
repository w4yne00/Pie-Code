import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

import { checkBuiltinExclusions } from "../../../scripts/check-builtin-exclusions.mjs";

const inspector = fileURLToPath(new URL("../../../scripts/inspect-local-scratch-calc.py", import.meta.url));
const archive = process.env.PIE_SCRATCH_CALC_ARCHIVE;

function inspect(file) {
  const output = execFileSync("python3", [inspector, file], { encoding: "utf8", stdio: "pipe" });
  return JSON.parse(output);
}

test("reject HTML and equal-size unpinned input before ZIP parsing", {
  skip: process.platform === "win32" && "local qualification requires POSIX python3",
}, (t) => {
  const html = fileURLToPath(new URL("../index.html", import.meta.url));
  assert.throws(() => inspect(html), /SHA-256 mismatch/);
  const dir = mkdtempSync(join(tmpdir(), "pie-calc-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "invalid.piplug");
  writeFileSync(file, Buffer.alloc(444471));
  assert.throws(() => inspect(file), /SHA-256 mismatch/);
});

test("preview the pinned calculator as an opt-in builtin without running it", {
  skip: !archive && "set PIE_SCRATCH_CALC_ARCHIVE to the local 0.3.4 archive",
}, () => {
  const original = readFileSync(archive);
  const { manifest, storageKeys, redistribution } = inspect(archive);
  assert.equal(redistribution, "user-confirmed-bundling-only");
  assert.equal(manifest.id, "pi.scratch-calc");
  assert.equal(manifest.version, "0.3.4");
  assert.equal(manifest.enabledByDefault, false);
  assert.equal(manifest.ui.panel, "renderer/index.html");
  assert.deepEqual(manifest.permissions, ["ui.panel"]);
  assert.deepEqual(manifest.activationEvents, ["onCommand:scratchCalc.open", "onStartup"]);
  assert.equal(manifest.contributes.commands[0].id, "scratchCalc.open");
  assert.deepEqual(storageKeys, ["scratch-calc-drafts.v2", "scratch-calc-history.v1", "scratch-calc-theme.v1"]);
  assert.deepEqual(readFileSync(archive), original);
});

function staging(t) {
  const appOutDir = mkdtempSync(join(tmpdir(), "pie-scratch-"));
  t.after(() => rmSync(appOutDir, { recursive: true, force: true }));
  const plugins = join(appOutDir, "resources/plugins");
  mkdirSync(plugins, { recursive: true });
  const context = { appOutDir, arch: 3, electronPlatformName: "linux", targets: [{ name: "deb" }] };
  return { plugins, context, folder: join(plugins, "pi.scratch-calc") };
}

test("dedicated ARM64 build requires the calculator, generic builds exclude it", async (t) => {
  const { plugins, context, folder } = staging(t);
  assert.throws(() => checkBuiltinExclusions(plugins, true), /Missing pi.scratch-calc/);
  const { bundleScratchCalc } = await import("../../../scripts/bundle-scratch-calc.mjs");
  for (const change of [{ arch: 1 }, { electronPlatformName: "darwin" }, { targets: [{ name: "zip" }] }]) {
    bundleScratchCalc({ ...context, ...change }, { PI_CODE_OFFICE_RUNTIME_DIR: "/fixture" });
  }
  bundleScratchCalc(context, {});
  assert.equal(existsSync(folder), false);
  const env = { PI_CODE_OFFICE_RUNTIME_DIR: "/fixture" };
  assert.throws(() => bundleScratchCalc(context, env), /PIE_SCRATCH_CALC_ARCHIVE/);
  if (process.platform !== "win32") {
    assert.throws(() => bundleScratchCalc(context, { ...env, PIE_SCRATCH_CALC_ARCHIVE: inspector }), /SHA-256 mismatch/);
  }
  assert.equal(existsSync(folder), false);
});

test("stage the pinned payload, exercise the command and restore a committed line offline", {
  skip: !archive && "requires PIE_SCRATCH_CALC_ARCHIVE",
}, async (t) => {
  const { plugins, context, folder } = staging(t);
  const { bundleScratchCalc } = await import("../../../scripts/bundle-scratch-calc.mjs");
  const env = { PI_CODE_OFFICE_RUNTIME_DIR: "/fixture", PIE_SCRATCH_CALC_ARCHIVE: archive };
  bundleScratchCalc(context, env);
  const read = name => readFileSync(join(folder, name), "utf8");
  assert.deepEqual(JSON.parse(read("manifest.json")), inspect(archive).manifest);
  assert.match(read("NOTICE.txt"), /Lucide Contributors[\s\S]+MIT License[\s\S]+Cole Bemis/);
  checkBuiltinExclusions(plugins, true);
  assert.throws(() => checkBuiltinExclusions(plugins), /Unapproved bundled plugin/);
  assert.throws(() => bundleScratchCalc(context, env), /FileExistsError/);
  const commands = new Map();
  const panels = [];
  const pi = {
    commands: { register: c => commands.set(c.id, c), unregister: id => commands.delete(id) },
    ui: { openPanel: () => panels.push(openPanel(read("renderer/index.html"), storage)) },
  };
  const storage = new Map();
  const module = {};
  runInNewContext(read("main.js"), { pi, module });
  await module.exports.onLoad();
  const open = () => commands.get("scratchCalc.open").run();
  await open();
  const { inputExpr, inputRemark, liveResult } = panels[0];
  inputExpr.value = "6 * 7";
  inputRemark.value = "offline";
  inputExpr.dispatchEvent(new Event("input"));
  assert.equal(liveResult.textContent, "42");
  inputExpr.dispatchEvent(Object.assign(new Event("keydown"), { key: "Enter" }));
  await open();
  const history = panels[1].draftHistory;
  assert.equal(history.querySelector(".expr-view").textContent, "6 * 7");
  assert.equal(history.querySelector(".result").textContent, "42");
  assert.equal(history.querySelector(".remark").value, "offline");
  await module.exports.onUnload();
  assert.equal(commands.size, 0);
  for (const name of ["main.js", "renderer/index.html", "renderer/lucide.min.js", "NOTICE.txt", "manifest.json"]) {
    const path = join(folder, name);
    const original = readFileSync(path);
    writeFileSync(path, name === "manifest.json" ? JSON.stringify({ ...JSON.parse(original), enabledByDefault: true }) : "changed");
    assert.throws(() => checkBuiltinExclusions(plugins, true), /pi.scratch-calc/);
    writeFileSync(path, original);
  }
  writeFileSync(join(folder, "renderer/extra.js"), "");
  assert.throws(() => checkBuiltinExclusions(plugins, true), /pi.scratch-calc/);
});

// DOM and storage boundary only. Run the actual inline panel in a fresh realm on every open.
function openPanel(html, storage) {
  class Element extends EventTarget {
    value = "";
    style = {};
    classList = { add() {}, remove() {}, toggle() {} };
    children = [];
    set innerHTML(_) { this.children = []; }
    append(...nodes) { this.children.push(...nodes); }
    appendChild(node) { this.append(node); }
    focus() {}
    setSelectionRange() {}
    querySelectorAll(selector) {
      return this.children.flatMap(child => [
        ...(child.className?.split(" ").includes(selector.slice(1)) ? [child] : []),
        ...child.querySelectorAll(selector),
      ]);
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0]; }
  }
  const elements = Object.fromEntries(Array.from(html.matchAll(/\bid="([^"]+)"/g), m => [m[1], new Element()]));
  elements.inputRemark.parentElement = new Element();
  const document = { documentElement: {}, getElementById: id => elements[id], createElement: () => new Element() };
  const localStorage = { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) };
  const script = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g), m => m[1]).join("\n");
  runInNewContext(script, { window: new EventTarget(), document, localStorage });
  return elements;
}
