import { classifyIpLiteral } from "@pi-desktop/shared";

const firstUse = ["fs.read", "session.artifacts.read", "session.artifacts.preview", "shell.openExternal"] as const;
export type FileManagerPermission = typeof firstUse[number];

/** Built-in declarations can be auto-populated on clean profiles. Ask independently
 * on use and keep each answer only for the lifetime of this loaded copy. */
export function fileManagerAccess(
  declared: readonly string[],
  grants: Set<string>,
  confirm: (permission: FileManagerPermission) => Promise<boolean>,
) {
  const decisions = new Map<string, Promise<boolean>>();
  const optional = firstUse.filter(permission => declared.includes(permission));
  // Keep an existing workspace grant. The other capabilities require
  // fresh confirmation even on profiles seeded from a bundled manifest.
  for (const permission of optional) {
    if (permission !== "fs.read") grants.delete(permission);
  }
  return (permission: string, checkContext?: () => void) => {
    const key = optional.find(value => value === permission);
    if (!key || grants.has(key)) return undefined;
    let decision = decisions.get(key);
    if (!decision) {
      decision = confirm(key).then(answer => {
        checkContext?.();
        return answer;
      }).catch(error => {
        decisions.delete(key);
        throw error;
      });
      decisions.set(key, decision);
    }
    return decision;
  };
}

// The bundled plugin handles these messages itself, outside the SDK fs API.
// Default new file operations to gated. Metadata and byte-only previews
// need no workspace access, and links have their own destination and grant.
export function fileManagerReadsWorkspace(channel: string): boolean {
  return channel.startsWith("fm.") && ![
    "fm.hello", "fm.workspace", "fm.prefs.get", "fm.prefs.set",
    "fm.editors", "fm.office.preview", "fm.link.open",
  ].includes(channel);
}

/** The OS browser owns DNS, so Main cannot pin a hostname after checking it. */
export function isFileManagerDestination(url: string): boolean {
  const parsed = new URL(url);
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) return false;
  const kind = classifyIpLiteral(parsed.hostname.replace(/^\[|\]$/g, ""));
  return kind === "private" || kind === "ula";
}
