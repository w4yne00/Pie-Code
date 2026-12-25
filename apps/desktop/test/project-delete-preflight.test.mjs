import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { stripTypeScriptTypes } from "node:module";
import { join, resolve } from "node:path";
import test from "node:test";
import { ErrorCodes, err, ok } from "../../../packages/shared/src/errors.ts";
import { IPC } from "../../../packages/shared/src/protocol.ts";
import { normalizeProjectPath, sessionMatchesProject } from "../src/lib/sidebar-session-groups.ts";

// Exercise the menu, confirm, store, API and IPC callbacks without mounting
// Electron. The bridge below passes Host errors through the production wrapper.
const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
function between(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, start);
  return source.slice(from + start.length, to);
}
function expression(code, scope) {
  const js = stripTypeScriptTypes(`const value = (${code});`);
  return new Function(...Object.keys(scope), `${js}\nreturn value;`)(...Object.values(scope));
}

const dialog = read("../src/components/ProjectDeleteDialog.tsx");
const slice = read("../src/stores/slices/project-slice.ts");
const api = read("../src/lib/api.ts");
const workspace = read("../electron/main/ipc/workspace-ipc.ts");
const register = read("../electron/main/ipc/register.ts");
const wrap = expression("function wrap" + between(register, "function wrap", "\n}").trimEnd() + "\n}", {
  err, ok, ErrorCodes,
});

function connect(host, state) {
  const remove = expression(between(workspace, "handle(IPC.invoke.projectRemove, ", "\n  });") + "\n}", {
    host, resolve, ErrorCodes, currentWorkspacePath: () => null,
  });
  const bridge = (channel, input) => {
    assert.equal(channel, IPC.invoke.projectRemove);
    return wrap(() => remove(input));
  };
  const invoke = expression("async function invoke" + between(api, "async function invoke", "\n}") + "\n}", {
    window: { piDesktop: { invoke: bridge } }, guardRemoteInvocation() {},
  });
  const removeProject = expression(between(api, "  removeProject: ", ",\n  setProject:"), { invoke, IPC });
  const create = expression(slice.slice(slice.indexOf("function createProjectSlice(")), {
    api: { removeProject }, normalizeProjectPath, removeRecentProject() {},
  });
  return create({
    get: () => state,
    set: (update) => Object.assign(state, update(state)),
    runtime: { queueWorkspaceAlignment: (fn) => fn() },
    persistCurrentSidebar() {},
  }).deleteProject;
}

// With PI_DESKTOP_HOST_BIN set, run the same callbacks against a disposable
// native profile. Keep an independent SQLite snapshot across the request.
async function nativeFixture(t, scenario, root, path, other) {
  const { Host } = await import("../../../scripts/e2e/host.mjs");
  const { DatabaseSync } = await import("node:sqlite");
  const data = join(root, "data");
  const host = new Host(process.env.PI_DESKTOP_HOST_BIN, data, { env: { HOME: root } });
  let db;
  t.after(async () => {
    db?.close();
    await host.stop();
    rmSync(root, { recursive: true, force: true });
  });
  await host.start();
  await host.call("project.group.create", { name: "Pair", folders: [path, other] });
  const startTurn = async (projectPath) => {
    const { session } = await host.call("session.create", { projectPath, title: "Fixture" });
    await host.call("session.beginTurn", { sessionId: session.id });
    return session.id;
  };
  const sibling = await startTurn(other);
  if (scenario === "scheduled" || scenario === "mixed") {
    await host.call("workspace.set", { path });
    const { task } = await host.call("scheduled.create", {
      prompt: "Review", cadence: "manual", schedule: null,
    });
    await host.call("scheduled.run", { id: task.id });
  }
  if (["ordinary", "cancel", "mixed"].includes(scenario)) {
    await startTurn(path);
  }
  db = new DatabaseSync(join(data, "pi.sqlite"));
  if (scenario === "preflight") {
    db.exec("INSERT INTO kv(ns,key,value_json,updated_at) VALUES('projectGroups','broken','{}',1)");
  }
  const snapshot = () => [
    ...["projects", "sessions", "turns", "scheduled_tasks", "task_runs"].map(
      (table) => db.prepare(`SELECT * FROM ${table} ORDER BY id`).all(),
    ),
    db.prepare("SELECT * FROM kv WHERE ns='projectGroups' ORDER BY key").all(),
  ];
  let before;
  return {
    host,
    async beforeConfirm() {
      if (scenario === "late") await startTurn(path);
      before = snapshot();
    },
    check() {
      if (scenario !== "sibling") assert.deepEqual(snapshot(), before);
      assert.equal(db.prepare("SELECT status FROM turns WHERE session_id=?").get(sibling).status, "running");
    },
  };
}

for (const surface of ["pages/ProjectsPage", "components/Sidebar"]) {
  const source = read("../src/" + surface + ".tsx");
  for (const scenario of ["ordinary", "scheduled", "mixed", "late", "preflight", "cancel", "sibling"]) {
    const mode = process.env.PI_DESKTOP_HOST_BIN ? "native" : "fixture";
    test(`${surface} deletion preserves live work: ${scenario} (${mode})`, async (t) => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "project-delete-")));
      const path = join(root, "selected");
      const sibling = { id: "other", projectPath: join(root, "other") };
      mkdirSync(path);
      mkdirSync(sibling.projectPath);
      const native = mode === "native" ? await nativeFixture(t, scenario, root, path, sibling.projectPath) : null;
      if (!native) t.after(() => rmSync(root, { recursive: true, force: true }));
      const owned = { id: "mine", projectPath: path };
      const sessions = scenario === "sibling" ? [sibling] : [owned, sibling];
      const visible = !["scheduled", "late", "sibling"].includes(scenario);
      const runningSessions = { mine: visible, other: true };
      const state = {
        sessions, runningSessions, projectMeta: { [path]: { pinned: true } },
        openProjectPaths: [path, sibling.projectPath], openProjects: [],
        fileManagerProjects: new Set(), async refreshSessions() {},
      };
      const before = JSON.stringify(state);
      const calls = [];
      const host = { async call(method, input) {
        calls.push([method, input]);
        if (native) return native.host.call(method, input);
        if (["preflight", "scheduled", "mixed", "late"].includes(scenario) || runningSessions.mine) {
          const errorCode = scenario === "preflight" ? "INTERNAL" : "CONFLICT";
          throw Object.assign(new Error("host refusal"), { data: { errorCode } });
        }
        return { removed: true, removedPath: path, sessionsRemoved: 0 };
      } };
      let selected;
      const select = (value) => { selected = value; };
      const request = expression(between(source, "const requestDeleteProject = ", "\n  };") + "\n}", {
        sessions, normalizeProjectPath, setMenuFor() {}, closeMenus() {},
        setDeleteFor: select, setDeleteProjectFor: select,
      });
      request({ path, name: "Pair", roots: [{ path }, { path: sibling.projectPath }],
        sessions: sessions.filter((s) => s.projectPath === path) });
      const props = source.slice(source.indexOf("<ProjectDeleteDialog"));
      const scope = { normalizeProjectPath, sessionMatchesProject, deleteFor: selected, deleteProjectFor: selected, runningSessions, sessions };
      const project = expression(between(props, "project={", "}\n          runningSessionIds"), scope);
      const runningSessionIds = expression(between(props, "runningSessionIds={", "}\n          onClose"), scope);
      assert.equal(project.sessionCount, scenario === "sibling" ? 0 : 1);
      assert.deepEqual(runningSessionIds, visible ? ["mine"] : []);
      const stops = [];
      let deleted = false;
      let failure;
      const confirm = expression(between(dialog, "const confirm = ", "\n  };") + "\n}", {
        project, runningSessionIds, busyRef: { current: false }, setBusy() {},
        abortSession(id) { stops.push(id); runningSessions[id] = false; },
        deleteProject: connect(host, state), onDeleted() { deleted = true; },
        onError(error) { failure = error.message; }, ErrorCodes, t: (key) => key,
      });
      await native?.beforeConfirm();
      if (scenario === "cancel") {
        const close = expression(between(props, "onClose={", "}\n          onDeleted"), {
          setDeleteFor: select, setDeleteProjectFor: select,
        });
        close();
        assert.equal(selected, null);
      } else {
        await confirm();
      }
      native?.check();
      assert.deepEqual(stops, []);
      assert.deepEqual(calls, scenario === "cancel" ? [] : [["projects.remove", { path }]]);
      assert.equal(deleted, scenario === "sibling");
      assert.equal(runningSessions.other, true);
      if (deleted) {
        assert.deepEqual(state.openProjectPaths, [sibling.projectPath]);
        assert.deepEqual(state.sessions, [sibling]);
      } else {
        assert.equal(JSON.stringify(state), before);
        if (scenario === "preflight") {
          assert.match(failure, native ? /^projects\.remove:/ : /^host refusal$/);
        } else {
          assert.equal(failure, scenario === "cancel" ? undefined : "project.deleteRunningBlocked");
        }
      }
    });
  }
}

if (process.env.PI_DESKTOP_HOST_BIN) {
  for (const moved of [false, true]) {
    test(`native removal retains files and sibling when root is ${moved ? "missing" : "noncanonical"}`, async (t) => {
      const { renameSync, writeFileSync } = await import("node:fs");
      const root = realpathSync(mkdtempSync(join(tmpdir(), "project-path-")));
      const path = join(root, "selected");
      const other = join(root, "other");
      for (const folder of [path, other]) {
        mkdirSync(folder);
        writeFileSync(join(folder, "source"), "keep");
      }
      const fixture = await nativeFixture(t, "sibling", root, path, other);
      const { session } = await fixture.host.call("session.create", { projectPath: path, title: "Idle" });
      const current = moved ? join(root, "moved") : path;
      if (moved) renameSync(path, current);
      const result = await fixture.host.call("projects.remove", { path: moved ? path : path + "/./" });
      assert.equal(result.removed, true);
      assert.equal(result.removedPath, path);
      assert.deepEqual(result.removedSessionIds, [session.id]);
      const { projects } = await fixture.host.call("projects.list", {});
      assert.ok(projects.some((entry) => entry.path === other));
      assert.ok(!projects.some((entry) => entry.path === path));
      fixture.check();
      for (const folder of [current, other]) {
        assert.equal(readFileSync(join(folder, "source"), "utf8"), "keep");
      }
    });
  }
}

test("both delete confirmations count hidden owned sessions but not sibling roots", async () => {
  const { buildProjectIndex } = await import("../src/lib/project-archive.ts");
  const { listableSessions } = await import("../src/lib/session-origin.ts");
  const { sessionArchived } = await import("../src/lib/sidebar-session-groups.ts");
  const path = "/work";
  const sessions = [
    { id: "visible", projectPath: path },
    { id: "hidden", projectPath: path, archived: true },
    { id: "task", projectPath: path, scheduledRun: true },
    { id: "other", projectPath: "/other" },
  ];
  const runningSessions = { hidden: true, other: true };
  const sidebar = read("../src/components/Sidebar.tsx");
  const filtered = expression(between(sidebar, "const filtered = useMemo(", ", [sessions, showArchived"), {
    listableSessions, sessions, showArchived: false, sessionArchived, sessionMeta: {},
  })();
  const entries = expression(between(sidebar, "const projectEntries = useMemo(", ", [\n    filtered,"), {
    filtered, normalizeProjectPath, openProjectPaths: [path], openProjects: [], workspace: null,
    activeProjectPath: path, projectMeta: {}, projectMetaFor: () => ({}), projectName: () => "A",
    showArchived: false, compareSessions: () => 0,
  })();
  assert.deepEqual(entries[0].sessions.map(s => s.id), ["visible"]);
  const [item] = buildProjectIndex({ durableProjects: [{ name: "A", primaryPath: path,
    roots: [{ path }, { path: "/other" }] }], recents: [], sessionProjects: [], projectMeta: {} });
  for (const [source, entry] of [[read("../src/pages/ProjectsPage.tsx"), item], [sidebar, entries[0]]]) {
    let selected;
    const select = value => { selected = value; };
    expression(between(source, "const requestDeleteProject = ", "\n  };") + "\n}", {
      sessions, normalizeProjectPath, setMenuFor() {}, closeMenus() {}, setDeleteFor: select, setDeleteProjectFor: select,
    })(entry);
    const props = source.slice(source.indexOf("<ProjectDeleteDialog"));
    const scope = { normalizeProjectPath, sessionMatchesProject, deleteFor: selected, deleteProjectFor: selected, runningSessions, sessions };
    assert.equal(expression(between(props, "project={", "}\n          runningSessionIds"), scope).sessionCount, 3);
    assert.deepEqual(expression(between(props, "runningSessionIds={", "}\n          onClose"), scope), ["hidden"]);
  }
});
