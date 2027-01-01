import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
const [
  sidebarSource,
  projectsSource,
  dialogSource,
  ipcSource,
  enSource,
  zhSource,
  trSource,
] =
  await Promise.all([
    read("../src/components/Sidebar.tsx"),
    read("../src/pages/ProjectsPage.tsx"),
    read("../src/components/ProjectEditDialog.tsx"),
    read("../electron/main/ipc/workspace-ipc.ts"),
    read("../../../packages/i18n/src/locales/en/index.ts"),
    read("../../../packages/i18n/src/locales/zh-CN/index.ts"),
    read("../../../packages/i18n/src/locales/tr/index.ts"),
  ]);

test("project rows expose an edit action in both project surfaces", () => {
  assert.match(sidebarSource, /id: "edit-project"/);
  assert.match(sidebarSource, /setEditProjectFor\(entry\)/);
  assert.match(sidebarSource, /ProjectEditDialog/);
  assert.match(projectsSource, /data-action="edit-project"/);
  assert.match(projectsSource, /setEditProjectFor\(\{\s*path: project\.path/);
  assert.match(projectsSource, /roots: project\.roots/);
  assert.match(projectsSource, /ProjectEditDialog/);
});

test("project edit dialog updates names and adjusts folder roots", () => {
  assert.match(dialogSource, /export function ProjectEditDialog/);
  assert.match(dialogSource, /listProjectGroups\(\)/);
  assert.match(dialogSource, /api\.pickProjectFolders\(\)/);
  assert.match(dialogSource, /setFolders\(\(current\) =>[\s\S]*?current\.filter/);
  assert.match(dialogSource, /busy \|\| primary/);
  assert.match(dialogSource, /project\.editPrimaryLocked/);
  assert.match(dialogSource, /aria-modal="true"/);
  assert.match(dialogSource, /useBlockingOverlay\(\)/);
  assert.match(dialogSource, /event\.key === "Escape"/);
});

test("project edit dialog promotes another folder to primary", () => {
  // Promotion is one state change: the rows derive their order from it, and the
  // dialog sends it as the group's primary root on save.
  assert.match(dialogSource, /const promoteFolder = \(path: string\) => \{/);
  assert.match(dialogSource, /setPrimaryPath\(path\)/);
  assert.match(
    dialogSource,
    /const orderedFolders = \[[\s\S]*?folders\.filter\(\(path\) => !samePath\(path, primaryPath\)\)/,
  );
  assert.match(dialogSource, /\{orderedFolders\.map\(\(path\) => \{/);
  assert.match(dialogSource, /project\.editSetPrimary/);
  assert.match(dialogSource, /className="project-create-folder-primary"/);
  // A remote project keeps its host-owned binding and never promotes.
  assert.match(dialogSource, /\{primary \|\| group\?\.remote \? null : \(/);
});

test("project edit IPC forwards independent grant, revoke, preserve and clear decisions to the Host", async (t) => {
  const desktop = fileURLToPath(new URL("../", import.meta.url));
  const require = createRequire(new URL("../../../packages/agent-runtime/package.json", import.meta.url));
  const { build } = require("esbuild");
  const temp = await mkdtemp(join(desktop, ".project-edit-ipc-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const stub = join(temp, "electron.mjs");
  await writeFile(stub, "export const app = {}, clipboard = {}, dialog = {}, shell = {}, BrowserWindow = {};\n");
  const module = join(temp, "workspace.mjs");
  await build({
    entryPoints: [join(desktop, "electron/main/ipc/workspace-ipc.ts")],
    outfile: module, bundle: true, platform: "node", format: "esm", packages: "external",
    alias: { electron: stub, "original-fs": "node:fs" },
  });
  const { registerWorkspaceIpc } = await import(pathToFileURL(module).href);
  const handlers = new Map();
  const updates = [];
  const host = {
    isAvailable: () => true,
    async call(method, input) {
      if (method === "project.groups.list") return { groups: [] };
      assert.equal(method, "project.group.update");
      updates.push(input);
      return { group: { id: input.groupId, sharedRoots: input.sharedRoots } };
    },
  };
  registerWorkspaceIpc({
    registrar: { handle: (channel, handler) => handlers.set(channel, handler), handleWithEvent() {} },
    getHost: () => host,
    getSidecar: () => null,
    dataDir: temp,
  });
  const update = handlers.get("pi-desktop/project-group/update");
  const path = join(temp, "shared");
  const request = { groupId: "a", name: "A", folders: [join(temp, "primary")] };
  const grant = { ...request, sharedRoots: [{ path, granted: true }] };
  const revoke = { ...request, sharedRoots: [{ path, granted: false }] };
  const clear = { ...request, sharedRoots: [] };
  assert.deepEqual((await update(grant)).group.sharedRoots, grant.sharedRoots);
  assert.deepEqual((await update(revoke)).group.sharedRoots, revoke.sharedRoots);
  await update(request);
  assert.deepEqual((await update(clear)).group.sharedRoots, []);
  assert.deepEqual(updates, [grant, revoke, request, clear]);
});

test("only project group creation pre-checks folder existence here", () => {
  // #1869: an update must reach the host even when a stored root is missing
  // on disk (externally renamed/unmounted); the host validates new roots and
  // exempts roots the group already owns. Creation still pre-checks because
  // every submitted folder is new there.
  const updateHandler = ipcSource.slice(
    ipcSource.indexOf("IPC.invoke.projectGroupUpdate,"),
    ipcSource.indexOf("IPC.invoke.projectGroupRename,"),
  );
  const createHandler = ipcSource.slice(
    ipcSource.indexOf("IPC.invoke.projectGroupCreate,"),
    ipcSource.indexOf("IPC.invoke.projectGroupUpdate,"),
  );
  assert.doesNotMatch(updateHandler, /must be directories/);
  assert.match(createHandler, /project group folders must be directories/);
});

for (const [locale, source] of [["en", enSource], ["zh-CN", zhSource], ["tr", trSource]]) {
  test(`project edit labels are present in ${locale}`, () => {
    for (const key of [
      "edit",
      "editTitle",
      "editDescription",
      "editAction",
      "editSaving",
      "editCancel",
      "editPrimaryLocked",
      "editSetPrimary",
      "editRelocationConflict",
      "editRelocationBusy",
      "editRelocationWorktrees",
      "editRelocationCapabilities",
      "sharedFoldersTitle",
      "sharedFoldersDescription",
      "addSharedFolder",
      "sharedFolderGrant",
    ]) {
      assert.match(source, new RegExp(`(?:\\b${key}|"${key}"):`));
    }
  });
}
