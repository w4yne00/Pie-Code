import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Host } from "../../../scripts/e2e/host.mjs";
import { buildProjectIndex } from "../src/lib/project-archive.ts";
import { compareProjectGroups } from "../src/lib/project-order.ts";
import { normalizeProjectPath, sessionMatchesProject } from "../src/lib/sidebar-session-groups.ts";
import { between, confirmRemoval, connect, expression, read } from "./helpers/project-delete-entry.mjs";

async function removeFromEntry(host, surface, a, b, one, two, running) {
  const { groups } = await host.call("project.groups.list", {});
  const { sessions } = await host.call("session.list", {});
  const items = buildProjectIndex({ durableProjects: groups, recents: [], sessionProjects: [], projectMeta: {} });
  const source = read(surface === "sidebar" ? "../src/components/Sidebar.tsx" : "../src/pages/ProjectsPage.tsx");
  let entry = items.find(item => item.groupId === one.group);
  if (surface === "sidebar") {
    const { projects } = await host.call("projects.list", {});
    const entries = expression(between(source, "const projectEntries = useMemo(", ", [\n    filtered,"), {
      filtered: sessions, normalizeProjectPath, openProjectPaths: [a, b], openProjects: projects,
      workspace: null, activeProjectPath: b, projectMeta: {}, projectMetaFor: () => ({}),
      projectName: expression("function projectName" + between(source, "function projectName", "\n}") + "\n}", {}),
      showArchived: false, compareSessions: () => 0, compareProjectGroups, displayProjectSort: "name",
    })();
    entry = entries.find(item => item.path === a);
  }
  assert.ok(entry, "selected A must remain visible");
  let selected;
  const select = value => { selected = value; };
  expression(between(source, "const requestDeleteProject = ", "\n  };") + "\n}", {
    sessions, normalizeProjectPath, setMenuFor() {}, closeMenus() {}, setDeleteFor: select, setDeleteProjectFor: select,
  })(entry);
  const props = source.slice(source.indexOf("<ProjectDeleteDialog"));
  const scope = { sessions, sessionMatchesProject, deleteFor: selected, deleteProjectFor: selected,
    runningSessions: running ? { [two.session]: true } : {}, normalizeProjectPath };
  const project = expression(between(props, "project={", "}\n          runningSessionIds"), scope);
  const runningSessionIds = expression(between(props, "runningSessionIds={", "}\n          onClose"), scope);
  let result;
  const requests = [];
  const bridge = { async call(method, input) {
    requests.push([method, input]);
    result = await host.call(method, input);
    return result;
  } };
  const state = { openProjectPaths: [a, b], openProjects: [], sessions: [], fileManagerProjects: new Set(), async refreshSessions() {} };
  const { deleted, failure } = await confirmRemoval(project, runningSessionIds, connect(bridge, state));
  assert.deepEqual({ name: project.name, path: project.path, requested: requests, removed: result?.removedPath, failure },
    { name: "A", path: a, requested: [["projects.remove", { path: a }]], removed: a, failure: undefined });
  assert.equal(deleted, true);
  assert.deepEqual(state.openProjectPaths, [b]);
  assert.equal(project.sessionCount, 1);
  assert.deepEqual(runningSessionIds, []);
  if (surface === "sidebar") return result;
  assert.equal(items.length, 2);
  for (const [name, path, id] of [["A", a, one.group], ["B", b, two.group ?? "legacy:" + b]]) {
    const item = items.find(row => row.groupId === id);
    assert.deepEqual([item?.name, item?.path, item?.roots[0].path], [name, path, path]);
  }
  return result;
}

for (const scenario of [
  "page-plain", "page-busy-plain", "page-group", "page-busy-group",
  "sidebar-plain", "sidebar-busy-plain", "sidebar-group", "sidebar-busy-group",
  "folded-idle", "folded-busy-group", "folded-parent-busy-group", "folded-selected-running",
  "redirect", "other-running", "selected-running", "other-scheduled", "selected-scheduled", "rollback", "alias",
]) {
  test(`projects.remove preserves stored ownership: ${scenario}`, {
    skip: !process.env.PI_DESKTOP_HOST_BIN || process.platform === "win32",
  }, async t => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "stored-project-")));
    const [moved, alias, data] = ["moved", "alias", "data"].map(p => join(dir, p));
    const host = new Host(process.env.PI_DESKTOP_HOST_BIN, data, { env: { HOME: dir } });
    let db;
    t.after(async () => { db?.close(); await host.stop(); rmSync(dir, { recursive: true, force: true }); });
    const folded = scenario.startsWith("folded-");
    const parentLink = scenario.includes("-parent-");
    let left = join(dir, "A"), right = join(dir, "B");
    if (folded) {
      // Prefer the literal case pair. On case-insensitive APFS the dotless i
      // can still name a distinct directory with the same uppercase key.
      const pair = [["Alpha", "alpha"], ["AlphaI", "alphaı"]].find(([first, second]) => {
        mkdirSync(join(dir, first));
        return !existsSync(join(dir, second));
      });
      if (!pair) return t.skip("No independent uppercase-equivalent directories");
      [left, right] = pair.map(name => join(dir, name));
      mkdirSync(right);
      assert.notEqual(realpathSync(left), realpathSync(right));
      assert.equal(left.toUpperCase(), right.toUpperCase());
      t.diagnostic("Independent roots: " + pair.join(" / "));
    }
    const [a, b] = [left, right].map(path => parentLink ? join(path, "repo") : path);
    await host.start();
    db = new DatabaseSync(join(data, "pi.sqlite"));
    const call = (method, args) => host.call(method, args);
    const rows = table => db.prepare("SELECT * FROM " + table + (table === "kv" ? " ORDER BY ns,key" : " ORDER BY id")).all();
    async function seed(path, name) {
      mkdirSync(path, { recursive: true });
      writeFileSync(join(path, "source"), name);
      const plain = name === "B" && scenario.endsWith("-plain");
      if (!plain) await call("project.group.create", { name, folders: [path] });
      const group = rows("kv").find(r => r.ns === "projectGroups" && JSON.parse(r.value_json).primaryPath === path);
      if (group) for (const ns of ["projectGroupMemory", "projectGroupInstructions"]) {
        db.prepare("INSERT OR REPLACE INTO kv(ns,key,value_json,updated_at) VALUES(?,?,?,1)").run(ns, group.key, JSON.stringify({ content: name }));
      }
      await call("workspace.set", { path });
      await call("project.memory.set", { path, content: name });
      const { session } = await call("session.create", { projectPath: path, title: name });
      const { task } = await call("scheduled.create", { prompt: name, cadence: "manual", schedule: null });
      return { group: group?.key, session: session.id, task: task.id };
    }
    const one = await seed(a, "A");
    const two = await seed(b, "B");
    const active = scenario.startsWith("other") ? two : one;
    if (scenario.endsWith("-running")) await call("session.beginTurn", { sessionId: active.session });
    if (scenario.endsWith("-scheduled")) await call("scheduled.run", { id: active.task });
    const surface = scenario.split("-")[0];
    const viaEntry = surface === "page" || surface === "sidebar";
    const running = scenario.includes("-busy-");
    if (running) {
      await call("session.beginTurn", { sessionId: two.session });
      await call("scheduled.run", { id: two.task });
    }
    const redirect = scenario !== "alias" && scenario !== "rollback";
    if (redirect) { renameSync(left, moved); symlinkSync(right, left); }
    if (scenario === "alias") symlinkSync(a, alias);
    const scratch = (await call("session.getScratchPath", { sessionId: one.session })).path;
    mkdirSync(scratch, { recursive: true });
    writeFileSync(join(scratch, "pending"), "keep");
    const snapshot = () => ["projects", "sessions", "turns", "scheduled_tasks", "task_runs", "kv"].map(rows);
    const before = snapshot();
    if (folded) {
      assert.equal(before[0].length, 2);
      const { groups } = await call("project.groups.list", {});
      assert.deepEqual(snapshot(), before, "listing groups changed stored ownership");
      assert.equal(groups.find(group => group.id === one.group)?.primaryPath, a);
      assert.equal(groups.find(group => group.id === two.group)?.primaryPath, b);
      await call("projects.list", {});
      assert.deepEqual(snapshot(), before, "listing projects changed stored ownership");
    }
    const remove = () => call("projects.remove", { path: scenario === "alias" ? alias : a });
    if (scenario === "rollback") {
      db.exec("CREATE TRIGGER fail_delete BEFORE DELETE ON projects BEGIN SELECT RAISE(ABORT,'injected failure'); END;");
      await assert.rejects(remove(), /injected failure/);
      assert.deepEqual(snapshot(), before);
      assert.equal(readFileSync(join(scratch, "pending"), "utf8"), "keep");
    } else if (scenario.includes("selected")) {
      await assert.rejects(remove(), { errorCode: "CONFLICT" });
      assert.deepEqual(snapshot(), before);
    } else {
      const result = viaEntry ? await removeFromEntry(host, surface, a, b, one, two, running) : await remove();
      assert.equal(result.removedPath, a);
      assert.deepEqual(result.removedSessionIds, [one.session]);
      const after = snapshot();
      if (folded) {
        assert.deepEqual(after[0].map(row => row.path), [b]);
        assert.ok(!after[1].some(row => row.id === one.session));
        const { groups } = await call("project.groups.list", {});
        assert.deepEqual(groups.map(group => [group.id, group.primaryPath]), [[two.group, b]]);
        assert.deepEqual(snapshot(), after);
      }
      for (const [index, key] of [[0, "path"], [1, "id"], [3, "id"]]) {
        const survivor = before[index].find(r => r[key] === [b, two.session, null, two.task][index]);
        assert.ok(survivor);
        assert.deepEqual(after[index].find(r => r[key] === survivor[key]), survivor);
      }
      assert.deepEqual(after[2], before[2]);
      assert.deepEqual(after[4], before[4]);
      assert.equal(after[3].find(r => r.id === one.task).enabled, 0);
      for (const ns of ["projectGroups", "projectGroupMemory", "projectGroupInstructions", "projectMemory"]) {
        if (!two.group && ns !== "projectMemory") {
          assert.deepEqual(after[5].filter(r => r.ns === ns), []);
          continue;
        }
        const keep = before[5].find(r => r.ns === ns && r.key === (ns === "projectMemory" ? b : two.group));
        assert.ok(keep);
        assert.deepEqual(after[5].filter(r => r.ns === ns), [keep]);
      }
    }
    assert.equal(readFileSync(join(redirect ? moved : left, parentLink ? "repo" : "", "source"), "utf8"), "A");
    assert.equal(readFileSync(join(b, "source"), "utf8"), "B");
  });
}
