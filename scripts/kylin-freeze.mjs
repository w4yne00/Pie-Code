// Rehearse the Office DEB plugin inputs without executing any plugin.
import { createHash } from "node:crypto";
import { cpSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stageScratchCalc } from "./bundle-scratch-calc.mjs";
import { checkBuiltinExclusions } from "./check-builtin-exclusions.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const release = join(root, "docs/project/kylin-0.25.2");
const readLock = () => JSON.parse(readFileSync(release + ".lock.json", "utf8"));
const desktopVersion = JSON.parse(readFileSync(join(root, "apps/desktop/package.json"), "utf8")).version;

function digest(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function tree(folder) {
  if (!lstatSync(folder).isDirectory()) throw new Error(`Invalid directory: ${folder}`);
  const hash = createHash("sha256");
  for (const name of readdirSync(folder, { recursive: true }).sort()) {
    const path = join(folder, name);
    const stat = lstatSync(path);
    if (stat.isDirectory()) continue;
    if (!stat.isFile()) throw new Error(`Unexpected link or special file: ${path}`);
    hash.update(name + "\0");
    hash.update(Buffer.from(digest(path), "hex"));
  }
  return hash.digest("hex");
}

function inventory(plugins) {
  const entries = readdirSync(plugins).sort().map(id => {
    const folder = join(plugins, id);
    const sha256 = tree(folder);
    const manifest = JSON.parse(readFileSync(join(folder, "manifest.json"), "utf8"));
    if (manifest.id !== id) throw new Error(`Unexpected plugin identity in ${id}`);
    return [id, {
      version: manifest.version,
      permissions: manifest.permissions ?? [],
      enabledByDefault: manifest.enabledByDefault ?? true,
      sha256,
    }];
  });
  return Object.fromEntries(entries);
}

function buildInputs() {
  const paths = [
    "package.json", "apps/desktop/package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "Cargo.lock", "patches",
    "apps/desktop/resources/models.dev/api.json", "scripts/office-runtime-bin",
    "scripts/bundle-offline-office.mjs", "scripts/inspect-local-scratch-calc.py",
    "scripts/scratch-calc-NOTICE.txt", "scripts/bundle-models-dev-catalog.mjs",
    "scripts/bundle-desktop-resources.mjs", "scripts/bundle-scratch-calc.mjs",
    "apps/desktop/resources/skills", "apps/desktop/resources/gen-ui",
  ];
  return {
    version: desktopVersion,
    inputs: Object.fromEntries(paths.map(name => {
      const path = join(root, name);
      return [name, lstatSync(path).isDirectory() ? tree(path) : digest(path)];
    })),
  };
}

function compare(expected, actual) {
  for (const key of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
    if (!isDeepStrictEqual(expected[key], actual[key])) throw new Error(`Kylin freeze mismatch: ${key}`);
  }
}

export function checkKylinPlugins(plugins, version = desktopVersion) {
  checkBuiltinExclusions(plugins, true);
  const expected = readLock();
  if (version === expected.version) compare(expected.plugins, inventory(plugins));
}

export function checkKylinInputs(resources, version = desktopVersion) {
  if (version !== readLock().version) return;
  const receipt = readFileSync(release + ".resources.sha256", "utf8");
  for (const line of receipt.trim().split("\n")) {
    const [expected, name] = line.split("  ");
    if (digest(join(resources, name)) !== expected) throw new Error(`Kylin freeze mismatch: ${name}`);
  }
}

function rehearse() {
  const temp = mkdtempSync(join(tmpdir(), "pie-freeze-"));
  try {
    const resources = join(root, "apps/desktop/resources");
    const plugins = join(temp, "plugins");
    cpSync(join(resources, "plugins"), plugins, { recursive: true });
    cpSync(join(resources, "office-runtime"), join(plugins, "pie.office-runtime"), { recursive: true });
    stageScratchCalc(process.env.PIE_SCRATCH_CALC_ARCHIVE, join(plugins, "pi.scratch-calc"));
    checkBuiltinExclusions(plugins, true);
    return { ...buildInputs(), plugins: inventory(plugins) };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== "--print")) {
    throw new Error("Usage: node scripts/kylin-freeze.mjs [--print]");
  }
  const result = rehearse();
  if (args.length) console.log(JSON.stringify(result, null, 2));
  else {
    const expected = readLock();
    compare(expected.plugins, result.plugins);
    compare(expected.inputs, result.inputs);
    if (expected.version !== result.version) throw new Error("Kylin freeze mismatch: version");
    console.log(`Verified Pie ${result.version} offline inputs and ${Object.keys(result.plugins).length} plugins`);
  }
}
