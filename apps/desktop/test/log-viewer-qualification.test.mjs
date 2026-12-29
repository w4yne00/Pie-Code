import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkLogViewerExclusion } from "../../../scripts/check-log-viewer-exclusion.mjs";

test("offline builtins exclude the unapproved log viewer", () => {
  checkLogViewerExclusion(fileURLToPath(new URL("../resources/plugins/", import.meta.url)));
});

test("even a disabled copy in a renamed plugin folder fails qualification", (t) => {
  const plugins = mkdtempSync(join(tmpdir(), "pie-plugins-"));
  t.after(() => rmSync(plugins, { recursive: true, force: true }));
  const folder = join(plugins, "viewer");
  mkdirSync(folder);
  const manifest = { id: "pi.log-viewer", version: "0.2.1", enabledByDefault: false };
  writeFileSync(join(folder, "manifest.json"), JSON.stringify(manifest));
  assert.throws(() => checkLogViewerExclusion(plugins), /pi\.log-viewer@0\.2\.1/);
});
