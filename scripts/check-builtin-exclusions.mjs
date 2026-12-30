import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const heldPlugins = new Map([
  ["pi.log-viewer", 128],
  ["pi.scratch-calc", 129],
]);

// Default-off still distributes the code. Match Host discovery by manifest ID.
export function checkBuiltinExclusions(plugins) {
  for (const entry of readdirSync(plugins)) {
    const file = join(plugins, entry, "manifest.json");
    if (!existsSync(file)) continue;
    const manifest = JSON.parse(readFileSync(file, "utf8"));
    const issue = heldPlugins.get(manifest.id);
    if (issue !== undefined) {
      throw new Error(`Unapproved bundled plugin ${manifest.id}@${manifest.version} (see #${issue})`);
    }
  }
}
