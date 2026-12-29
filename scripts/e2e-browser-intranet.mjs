import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repositoryRoot, resolveElectronBinary } from "./e2e/boot.mjs";

const root = repositoryRoot();
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const revision = {
  candidate: git("rev-parse", "HEAD"),
  base: git("rev-parse", process.env.PR_BASE_SHA || "origin/main"),
  dirty: Boolean(git("status", "--porcelain")),
};
const deps = process.env.E2E_DEPENDENCY_ROOT || root;
const { build } = createRequire(join(deps, "packages/agent-runtime/package.json"))("esbuild");
const { electronBinary } = resolveElectronBinary(deps);
const output = mkdtempSync(join(tmpdir(), "pie-browser-intranet-"));
console.log("Browser qualification artifacts:", output);
const main = join(output, "main.cjs");
await build({
  entryPoints: [join(root, "scripts/e2e/browser-intranet.mjs")],
  bundle: true, platform: "node", format: "cjs", external: ["electron"], outfile: main,
});
const env = { ...process.env, BROWSER_PROBE_DIR: output };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawnSync(electronBinary, [main], {
  cwd: root, env, timeout: 45000, encoding: "utf8",
});
if (child.error) throw child.error;
const resultPath = join(output, "result.json");
if (existsSync(resultPath)) {
  const summary = {
    ...revision,
    probe: env.BROWSER_REQUIRE_PICKER === "1" ? "entry" : "isolation",
    exitCode: child.status,
    sha256: createHash("sha256").update(readFileSync(resultPath)).digest("hex"),
  };
  writeFileSync(join(output, "summary.json"), JSON.stringify(summary, null, 2));
  console.log(summary);
}
console.log(child.stdout);
if (child.stderr) console.error(child.stderr);
assert.equal(child.status, 0);
assert.match(child.stdout, /BROWSER_INTRANET_OK/);
