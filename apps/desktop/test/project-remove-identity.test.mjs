import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Host } from "../../../scripts/e2e/host.mjs";

for (const scenario of ["redirect", "other-running", "selected-running", "other-scheduled", "selected-scheduled", "rollback", "alias"]) {
  test(`projects.remove preserves stored ownership: ${scenario}`, {
    skip: !process.env.PI_DESKTOP_HOST_BIN || process.platform === "win32",
  }, async t => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "stored-project-")));
    const [a, b, moved, alias, data] = ["A", "B", "moved", "alias", "data"].map(p => join(dir, p));
    const host = new Host(process.env.PI_DESKTOP_HOST_BIN, data, { env: { HOME: dir } });
    let db;
    t.after(async () => { db?.close(); await host.stop(); rmSync(dir, { recursive: true, force: true }); });
    await host.start();
    db = new DatabaseSync(join(data, "pi.sqlite"));
    const call = (method, args) => host.call(method, args);
    const rows = table => db.prepare("SELECT * FROM " + table + (table === "kv" ? " ORDER BY ns,key" : " ORDER BY id")).all();
    async function seed(path, name) {
      mkdirSync(path);
      writeFileSync(join(path, "source"), name);
      await call("project.group.create", { name, folders: [path] });
      const group = rows("kv").find(r => r.ns === "projectGroups" && JSON.parse(r.value_json).primaryPath === path);
      for (const ns of ["projectGroupMemory", "projectGroupInstructions"]) {
        db.prepare("INSERT OR REPLACE INTO kv(ns,key,value_json,updated_at) VALUES(?,?,?,1)").run(ns, group.key, JSON.stringify({ content: name }));
      }
      await call("workspace.set", { path });
      await call("project.memory.set", { path, content: name });
      const { session } = await call("session.create", { projectPath: path, title: name });
      const { task } = await call("scheduled.create", { prompt: name, cadence: "manual", schedule: null });
      return { group: group.key, session: session.id, task: task.id };
    }
    const one = await seed(a, "A");
    const two = await seed(b, "B");
    const active = scenario.startsWith("other") ? two : one;
    if (scenario.endsWith("-running")) await call("session.beginTurn", { sessionId: active.session });
    if (scenario.endsWith("-scheduled")) await call("scheduled.run", { id: active.task });
    const redirect = scenario !== "alias" && scenario !== "rollback";
    if (redirect) { renameSync(a, moved); symlinkSync(b, a); }
    if (scenario === "alias") symlinkSync(a, alias);
    const scratch = (await call("session.getScratchPath", { sessionId: one.session })).path;
    mkdirSync(scratch, { recursive: true });
    writeFileSync(join(scratch, "pending"), "keep");
    const snapshot = () => ["projects", "sessions", "turns", "scheduled_tasks", "task_runs", "kv"].map(rows);
    const before = snapshot();
    const remove = () => call("projects.remove", { path: scenario === "alias" ? alias : a });
    if (scenario === "rollback") {
      db.exec("CREATE TRIGGER fail_delete BEFORE DELETE ON projects BEGIN SELECT RAISE(ABORT,'injected failure'); END;");
      await assert.rejects(remove(), /injected failure/);
      assert.deepEqual(snapshot(), before);
      assert.equal(readFileSync(join(scratch, "pending"), "utf8"), "keep");
    } else if (scenario.startsWith("selected")) {
      await assert.rejects(remove(), { errorCode: "CONFLICT" });
      assert.deepEqual(snapshot(), before);
    } else {
      const result = await remove();
      assert.equal(result.removedPath, a);
      assert.deepEqual(result.removedSessionIds, [one.session]);
      const after = snapshot();
      for (const [index, key] of [[0, "path"], [1, "id"], [3, "id"]]) {
        const survivor = before[index].find(r => r[key] === [b, two.session, null, two.task][index]);
        assert.ok(survivor);
        assert.deepEqual(after[index].find(r => r[key] === survivor[key]), survivor);
      }
      assert.equal(after[3].find(r => r.id === one.task).enabled, 0);
      for (const ns of ["projectGroups", "projectGroupMemory", "projectGroupInstructions", "projectMemory"]) {
        const keep = before[5].find(r => r.ns === ns && r.key === (ns === "projectMemory" ? b : two.group));
        assert.ok(keep);
        assert.deepEqual(after[5].filter(r => r.ns === ns), [keep]);
      }
    }
    assert.equal(readFileSync(join(redirect ? moved : a, "source"), "utf8"), "A");
    assert.equal(readFileSync(join(b, "source"), "utf8"), "B");
  });
}
