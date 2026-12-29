import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Match Host builtin discovery by manifest ID, independent of directory name.
// Revisit with the redistribution and selected-file review in issue #128.
export function checkLogViewerExclusion(plugins) {
  for (const entry of readdirSync(plugins)) {
    const file = join(plugins, entry, "manifest.json");
    if (!existsSync(file)) continue;
    const manifest = JSON.parse(readFileSync(file, "utf8"));
    if (manifest.id === "pi.log-viewer") {
      throw new Error(`Unapproved bundled plugin pi.log-viewer@${manifest.version} (see #128)`);
    }
  }
}
