import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { resolve } from "node:path";
import { ErrorCodes, err, ok } from "../../../../packages/shared/src/errors.ts";
import { IPC } from "../../../../packages/shared/src/protocol.ts";
import { createNavigationIntentController } from "../../src/lib/navigation-intent.ts";
import { normalizeProjectPath } from "../../src/lib/sidebar-session-groups.ts";

// Exercise the menu, confirm, store, API and IPC callbacks without mounting
// Electron. The bridge below passes Host errors through the production wrapper.
const read = (file) => readFileSync(new URL("../" + file, import.meta.url), "utf8");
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
    host, resolve, ErrorCodes, currentWorkspacePath: () => null, onSessionRemoved() {},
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
  const intents = createNavigationIntentController();
  return create({
    get: () => state,
    set: (update) => Object.assign(state, update(state)),
    runtime: {
      queueWorkspaceAlignment: (fn) => fn(),
      currentNavigationIntent: intents.snapshot,
      navigationIntentIsCurrent: intents.isCurrent,
    },
    persistCurrentSidebar() {},
  }).deleteProject;
}

export { between, connect, dialog, expression, read };

export async function confirmRemoval(project, runningSessionIds, deleteProject) {
  let failure;
  let deleted = false;
  const confirm = expression(between(dialog, "const confirm = ", "\n  };") + "\n}", {
    project, runningSessionIds, deleteProject, impact: { revision: undefined }, busyRef: { current: false }, setBusy() {},
    onDeleted() { deleted = true; }, onError(error) { failure = error.message; },
    ErrorCodes, t: key => key,
  });
  await confirm();
  return { deleted, failure };
}
