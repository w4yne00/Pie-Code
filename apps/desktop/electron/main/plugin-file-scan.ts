import { readdir, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import { setImmediate as yieldToMain } from "node:timers/promises";
import {
  isDeniedFsPath,
  isFsPathInScope,
  matchFsGlob,
  PLUGIN_FS_LIST_MAX_ENTRIES,
  type PluginFsRule,
} from "@pi-desktop/plugin-sdk";

const SKIP_DIRS = new Set([".git", "node_modules", ".venv", "__pycache__"]);
const MAX_GLOB_MATCHES = 500;
const STAT_BATCH = 32;

type Scan = {
  base: string;
  barriers: string[];
  rule: PluginFsRule;
  check: () => void;
};

function protectedPath(scan: Scan, full: string) {
  return scan.barriers.some(path => full === path || full.startsWith(path + sep));
}

// Keep the admission check outside filesystem catch blocks. A switch or
// unload must reject the whole request, even when the last directory vanished.
async function* children(scan: Scan, rel: string, recursive: boolean) {
  scan.check();
  const dir = join(scan.base, rel);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    scan.check();
    if (recursive) return;
    throw Object.assign(new Error(`cannot list ${rel || "."}`), { code: "NOT_FOUND" });
  }
  scan.check();
  if (!recursive) names.sort();
  for (let start = 0; start < names.length; start += STAT_BATCH) {
    // A fully filtered batch does no I/O. Yield even in a directory
    // containing only excluded names so queued IPC can still run.
    if (start > 0) await yieldToMain();
    scan.check();
    const batch = await Promise.all(names.slice(start, start + STAT_BATCH).map(async name => {
      const path = rel ? `${rel}/${name}` : name;
      const full = join(dir, name);
      if (protectedPath(scan, full) || (!recursive && isDeniedFsPath(path))) return;
      const info = await stat(full).catch(() => undefined);
      if (!info) return;
      if (info.isDirectory()) {
        if (!SKIP_DIRS.has(name)) return { name, path, isDirectory: true };
        return;
      }
      if (isDeniedFsPath(path)) return;
      if (scan.rule.root !== "userSelected" && !isFsPathInScope(path, scan.rule.scope)) return;
      return { name, path, isDirectory: false, size: info.size, mtimeMs: info.mtimeMs };
    }));
    scan.check();
    for (const entry of batch) if (entry) yield entry;
  }
}

export async function listPluginFiles(scan: Scan, rel: string) {
  if (protectedPath(scan, join(scan.base, rel))) {
    throw Object.assign(new Error("path is protected"), { code: "PERMISSION_DENIED" });
  }
  const entries = [];
  for await (const entry of children(scan, rel, false)) {
    entries.push(entry);
    if (entries.length >= PLUGIN_FS_LIST_MAX_ENTRIES) break;
  }
  scan.check();
  return entries;
}

export async function globPluginFiles(scan: Scan, pattern: string) {
  const matches: string[] = [];
  async function visit(rel: string) {
    for await (const entry of children(scan, rel, true)) {
      if (entry.isDirectory) await visit(entry.path);
      else if (matchFsGlob(entry.path, pattern)) matches.push(entry.path);
      if (matches.length >= MAX_GLOB_MATCHES) break;
    }
  }
  await visit("");
  scan.check();
  return matches;
}
