import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkBuiltinExclusions } from "../../../scripts/check-builtin-exclusions.mjs";

test("shared resources exclude the held log viewer and Kylin-only calculator", () => {
  checkBuiltinExclusions(fileURLToPath(new URL("../resources/plugins/", import.meta.url)));
});

test("even a disabled copy in a renamed plugin folder fails qualification", (t) => {
  const plugins = mkdtempSync(join(tmpdir(), "pie-plugins-"));
  t.after(() => rmSync(plugins, { recursive: true, force: true }));
  const folder = join(plugins, "viewer");
  mkdirSync(folder);
  const manifest = { id: "pi.log-viewer", version: "0.2.1", enabledByDefault: false };
  writeFileSync(join(folder, "manifest.json"), JSON.stringify(manifest));
  assert.throws(() => checkBuiltinExclusions(plugins), /pi\.log-viewer@0\.2\.1/);
});

// Only dpkg-deb is synthetic. The real CLI must reject the extracted plugin
// before unrelated archive checks, even when the directory name differs.
test("ARM64 DEB CLI checks the extracted manifest before accepting the payload", {
  skip: process.platform === "win32" && "requires a POSIX executable fixture",
}, (t) => {
  const root = mkdtempSync(join(tmpdir(), "pie-deb-cli-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const script = fileURLToPath(new URL("../../../scripts/check-linux-deb.mjs", import.meta.url));
  const metadata = [
    `Package: ${pkg.build.deb.packageName}`,
    `Version: ${pkg.version.replaceAll("-", "~")}`,
    "Architecture: arm64",
    `Depends: ${pkg.build.deb.depends.join(", ")}`,
  ].join("\n");
  writeFileSync(join(root, "dpkg-deb"), `#!/bin/sh
set -eu
case "$1" in
  -f) if [ "$3" = Package ]; then echo "$METADATA"; fi ;;
  -x) dir="$3/opt/$PRODUCT/resources/plugins/renamed"
      mkdir -p "$dir"
      echo "$MANIFEST" > "$dir/manifest.json" ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 });

  function inspect(id, version = "0.2.1", ...flags) {
    const result = spawnSync(process.execPath, [script, "arm64", `pie-code_${pkg.version}_arm64.deb`, ...flags], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: root + delimiter + process.env.PATH,
        METADATA: metadata,
        PRODUCT: pkg.build.productName,
        MANIFEST: JSON.stringify({ id, version, enabledByDefault: false }),
      },
    });
    assert.equal(result.status, 1, result.error?.message ?? result.stderr);
    return result.stderr;
  }

  assert.match(inspect("pi.log-viewer"), /Error: Unapproved bundled plugin pi\.log-viewer@0\.2\.1/);
  assert.match(inspect("pi.scratch-calc", "0.3.4"), /Unapproved bundled plugin pi\.scratch-calc@0\.3\.4.*#129/);
  assert.match(inspect("fixture.allowed", "1.0.0", "--with-offline-office"), /Missing pi\.scratch-calc/);
  assert.match(inspect("pi.log-viewer", "0.2.1", "--with-offline-office"), /Unapproved bundled plugin pi\.log-viewer/);
  // The control must reach the next check. No archive is built for this test.
  assert.match(inspect("fixture.allowed"), /Error: Missing app\.asar/);
});
