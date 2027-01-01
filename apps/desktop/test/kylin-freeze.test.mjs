import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkKylinInputs, checkKylinPlugins } from "../../../scripts/kylin-freeze.mjs";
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

function stageOfficePlugins(t) {
  const { appOutDir, dir } = stage(t);
  bundleScratchCalc({ electronPlatformName: "linux", arch: 3, targets: [{ name: "deb" }], appOutDir },
    { PI_CODE_OFFICE_RUNTIME_DIR: "/fixture", PIE_SCRATCH_CALC_ARCHIVE: archive });
  return dir;
}

test("inspection rejects added and silently modified packaged inputs", {
  skip: !archive && "requires the reviewed 0.3.4 archive",
}, t => {
  const dir = stageOfficePlugins(t);
  checkKylinPlugins(dir);
  mkdirSync(join(dir, "pi.expert-cn-studio"));
  assert.throws(() => checkKylinPlugins(dir), /pi.expert-cn-studio/);
  rmSync(join(dir, "pi.expert-cn-studio"), { recursive: true });
  appendFileSync(join(dir, "pi.browser/main.js"), "// altered");
  assert.throws(() => checkKylinPlugins(dir), /pi.browser/);
});

test("other Office versions retain their own packaging policy", {
  skip: !archive && "requires the reviewed 0.3.4 archive",
}, t => {
  const dir = stageOfficePlugins(t);
  appendFileSync(join(dir, "pi.browser/main.js"), "// next version");
  checkKylinPlugins(dir, "0.25.3");
  assert.throws(() => checkKylinPlugins(dir, "0.25.2"), /pi.browser/);
});

test("inspection rejects a substituted dated release catalog", t => {
  const dir = join(stage(t).appOutDir, "resources");
  mkdirSync(join(dir, "models.dev"));
  appendFileSync(join(dir, "models.dev/api.json"), JSON.stringify({
    fetchedAt: "2026-12-24T00:00:00Z", catalog: { local: { models: { m: { id: "m" } } } },
  }));
  assert.throws(() => checkKylinInputs(dir, "0.25.2"), /models.dev\/api.json/);
});

test("the release lock selects all five resource checks", async t => {
  const root = mkdtempSync(join(tmpdir(), "pie-receipt-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const docs = join(root, "docs/project");
  mkdirSync(docs, { recursive: true });
  mkdirSync(join(root, "apps/desktop"), { recursive: true });
  mkdirSync(join(root, "scripts"));
  for (const script of ["kylin-freeze.mjs", "bundle-scratch-calc.mjs", "check-builtin-exclusions.mjs"]) {
    cpSync(join(dirname(command), script), join(root, "scripts", script));
  }

  const version = "0.25.3";
  writeFileSync(join(root, "apps/desktop/package.json"), JSON.stringify({ version }));
  writeFileSync(join(docs, "kylin-0.25.2.lock.json"), JSON.stringify({ version }));
  const receipt = "kylin-0.25.2.resources.sha256";
  const lines = readFileSync(join(dirname(command), "../docs/project", receipt), "utf8").trim().split("\n");
  const names = lines.map(line => line.split("  ")[1]);
  assert.deepEqual(names, [
    "models.dev/api.json",
    "office-runtime/metadata/package-lock.json",
    "office-runtime/metadata/python-dependencies.json",
    "office-runtime/metadata/runtime-source.json",
    "office-runtime/metadata/native-office/sources.json",
  ]);
  const resources = join(root, "resources");
  const entries = names.map(name => {
    const file = join(resources, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, name);
    return createHash("sha256").update(name).digest("hex") + "  " + name;
  });
  writeFileSync(join(docs, receipt), entries.join("\n") + "\n");
  const { checkKylinInputs } = await import(pathToFileURL(join(root, "scripts/kylin-freeze.mjs")).href);
  checkKylinInputs(resources);
  for (const name of names) {
    const file = join(resources, name);
    appendFileSync(file, "altered");
    assert.throws(() => checkKylinInputs(resources), { message: "Kylin freeze mismatch: " + name });
    checkKylinInputs(resources, "0.25.2");
    writeFileSync(file, name);
  }
});
