import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// SHA-256 over sorted relative paths and file digests, including notices and the opt-in manifest.
const calculatorDigest = "4b9cfeeb11e209976a14ba4a66e3f41e788493bd43cea881b94448973616fa04";

function verifyCalculator(folder) {
  const hash = createHash("sha256");
  if (!lstatSync(folder).isDirectory()) throw new Error("Invalid pi.scratch-calc directory");
  const files = readdirSync(folder);
  const renderer = join(folder, "renderer");
  if (!files.includes("renderer") || !lstatSync(renderer).isDirectory()) {
    throw new Error("Invalid pi.scratch-calc renderer");
  }
  const paths = files.filter(name => name !== "renderer").concat(
    readdirSync(renderer).map(name => `renderer/${name}`),
  );
  for (const name of paths.sort()) {
    const path = join(folder, name);
    const stat = lstatSync(path);
    if (!stat.isFile()) throw new Error("Unexpected pi.scratch-calc entry");
    hash.update(name + "\0");
    hash.update(createHash("sha256").update(readFileSync(path)).digest());
  }
  if (hash.digest("hex") !== calculatorDigest) throw new Error("Invalid pi.scratch-calc payload (#129)");
}

// Match Host discovery by ID even if the plugin folder has been renamed.
export function checkBuiltinExclusions(plugins, requireCalculator = false) {
  let found = false;
  for (const entry of readdirSync(plugins)) {
    const file = join(plugins, entry, "manifest.json");
    if (!existsSync(file)) continue;
    const manifest = JSON.parse(readFileSync(file, "utf8"));
    if (manifest.id === "pi.log-viewer") {
      throw new Error(`Unapproved bundled plugin pi.log-viewer@${manifest.version} (see #128)`);
    }
    if (manifest.id !== "pi.scratch-calc") continue;
    if (!requireCalculator || entry !== manifest.id) {
      throw new Error(`Unapproved bundled plugin pi.scratch-calc@${manifest.version} (see #129)`);
    }
    verifyCalculator(join(plugins, entry));
    found = true;
  }
  if (requireCalculator && !found) throw new Error("Missing pi.scratch-calc (#129)");
}
