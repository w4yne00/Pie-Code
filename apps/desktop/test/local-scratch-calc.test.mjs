import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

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
  assert.equal(redistribution, "unverified");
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
