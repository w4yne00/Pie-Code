import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkKylinPlugins } from "../../../scripts/kylin-freeze.mjs";
import { bundleScratchCalc } from "../../../scripts/bundle-scratch-calc.mjs";

const command = fileURLToPath(new URL("../../../scripts/kylin-freeze.mjs", import.meta.url));
const archive = process.env.PIE_SCRATCH_CALC_ARCHIVE;
const run = (...args) => execFileSync(process.execPath, [command, ...args], {
  encoding: "utf8", stdio: "pipe",
});

test("replay the reviewed Office plugin set twice without marketplace access", {
  skip: !archive && "requires the reviewed 0.3.4 archive",
}, () => {
  const first = run("--print");
  assert.equal(first, run("--print"));
  assert.deepEqual(Object.keys(JSON.parse(first).plugins), [
    "pi.browser", "pi.file-manager", "pi.official-enhancements", "pi.scratch-calc", "pie.office-runtime",
  ]);
  run();
});

function stage(t) {
  const appOutDir = mkdtempSync(join(tmpdir(), "pie-package-"));
  t.after(() => rmSync(appOutDir, { recursive: true, force: true }));
  const dir = join(appOutDir, "resources/plugins");
  cpSync(new URL("../resources/plugins/", import.meta.url), dir, { recursive: true });
  cpSync(new URL("../resources/office-runtime/", import.meta.url), join(dir, "pie.office-runtime"), { recursive: true });
  return { appOutDir, dir };
}

test("Office inspection requires the calculator", t => {
  assert.throws(() => checkKylinPlugins(stage(t).dir), /pi.scratch-calc/);
});

test("inspection rejects added and silently modified packaged inputs", {
  skip: !archive && "requires the reviewed 0.3.4 archive",
}, t => {
  const { appOutDir, dir } = stage(t);
  bundleScratchCalc({ electronPlatformName: "linux", arch: 3, targets: [{ name: "deb" }], appOutDir },
    { PI_CODE_OFFICE_RUNTIME_DIR: "/fixture", PIE_SCRATCH_CALC_ARCHIVE: archive });
  checkKylinPlugins(dir);
  mkdirSync(join(dir, "pi.expert-cn-studio"));
  assert.throws(() => checkKylinPlugins(dir), /pi.expert-cn-studio/);
  rmSync(join(dir, "pi.expert-cn-studio"), { recursive: true });
  appendFileSync(join(dir, "pi.browser/main.js"), "// altered");
  assert.throws(() => checkKylinPlugins(dir), /pi.browser/);
});
