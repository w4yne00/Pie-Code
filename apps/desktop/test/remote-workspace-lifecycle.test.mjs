import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire, register } from "node:module";
import test from "node:test";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import ts from "typescript";
import { create } from "zustand";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const safety = await import("../src/lib/remote-session-safety.ts");
const require = createRequire(import.meta.url);

// React owns reconciliation and effect lifetimes. Only the host nodes are
// in memory. No layout, browser event dispatch or desktop bridge is involved.
class HostNode {
  nodeType = 1;
  style = { setProperty() {} };
  children = [];
  attributes = {};
  constructor(tag, ownerDocument) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDocument;
  }
  addEventListener() {}
  removeEventListener() {}
  setAttribute(name, value) { this.attributes[name] = String(value); }
  removeAttribute(name) { delete this.attributes[name]; }
  appendChild(child) { this.children.push(child); }
  insertBefore(child, next) { this.children.splice(this.children.indexOf(next), 0, child); }
  removeChild(child) { this.children.splice(this.children.indexOf(child), 1); }
  set textContent(value) { this.children = value ? [{ textContent: value }] : []; }
  get textContent() { return this.nodeValue ?? this.children.map(child => child.textContent).join(""); }
}

function mount(t) {
  const doc = {
    nodeType: 9, addEventListener() {}, removeEventListener() {},
    defaultView: { HTMLIFrameElement: class {} },
    createElement: tag => new HostNode(tag, doc),
    createTextNode: value => Object.assign(new HostNode("text", doc), { nodeType: 3, nodeValue: value }),
  };
  globalThis.window = doc.defaultView;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = doc.createElement("div");
  const root = createRoot(container);
  t.after(async () => {
    await act(async () => root.unmount());
    delete globalThis.window;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  });
  const calls = [];
  const request = kind => (...args) => {
    const pending = Promise.withResolvers();
    calls.push({ kind, args, ...pending });
    return pending.promise;
  };
  const store = create(() => ({ remoteFileRequest: null }));
  const buttons = new Map();
  function Button({ children, onClick, disabled }) {
    if (Array.isArray(children)) buttons.set(children[0], disabled ? null : onClick);
    return createElement("button", null, children);
  }
  let selectTab;
  const bindings = {
    react: require("react"), "react/jsx-runtime": require("react/jsx-runtime"),
    "react-i18next": { useTranslation: () => ({ t: key => key }) },
    "../../lib/api": { api: {
      remoteWorkspaceList: request("list"), remoteWorkspaceRead: request("file"), remoteWorkspaceDiff: request("diff"),
    } },
    "../../lib/remote-session-safety": safety,
    "../../stores/app-store": { useAppStore: store },
    "../ui": { Button, SegmentedControl: ({ onChange }) => { selectTab = onChange; return null; } },
    "../../styles/remote-mvp.css": {},
  };
  const source = readFileSync(new URL("../src/components/remote/RemoteWorkspace.tsx", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { fileName: "RemoteWorkspace.tsx", compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } });
  const exports = {};
  new Function("exports", "require", compiled.outputText)(exports, id => {
    assert.ok(Object.hasOwn(bindings, id), id);
    return bindings[id];
  });
  return {
    calls, get state() { return store.getState(); },
    open: name => act(async () => buttons.get(name)()),
    text: () => container.textContent,
    tab: value => act(async () => selectTab(value)),
    render: (allowed = true, id = "remote:a", path) => act(async () => {
      const session = { id, source: "remote", capabilities: { canReadWorkspace: allowed } };
      store.setState({ sessions: [session], activeSessionId: id });
      if (path) store.setState({ remoteFileRequest: { sessionId: id, path } });
      root.render(createElement(exports.RemoteWorkspace, { session, width: 400 }));
    }),
  };
}

const listing = { entries: [{ name: "notes.txt", kind: "file" }] };
const file = { kind: "text", content: "saved plan" };
const diff = { files: [{ path: "private.txt", hunks: [] }] };
for (const order of ["file", "list", "list-error", "file-error"]) {
  test("nonempty directory and preview settle independently: " + order, async t => {
    const h = mount(t);
    await h.render(true, "remote:a", "archive.md");
    const [ls, read] = h.calls;
    assert.deepEqual(read.args, ["remote:a", "archive.md"]);
    assert.equal(h.state.remoteFileRequest, null);
    const firstFile = order.startsWith("file");
    const first = firstFile ? read : ls;
    await act(async () => order.endsWith("error") ? first.reject(new Error("failed")) : first.resolve(firstFile ? file : listing));
    assert.match(h.text(), /loading/);
    await act(async () => firstFile ? ls.resolve(listing) : read.resolve(file));
    assert.doesNotMatch(h.text(), /loading/);
    assert.match(h.text(), order === "list-error" ? /failed/ : /notes.txt/);
    assert.match(h.text(), order === "file-error" ? /failed/ : /saved plan/);
  });
}

for (const mode of ["diff", "pending-diff", "loaded", "pending", "error", "switch"]) {
  test("invalidate remote workspace on access change: " + mode, async t => {
    const h = mount(t);
    await h.render(true, "remote:a", "archive.md");
    const [ls, read] = h.calls;
    if (mode === "pending-diff") {
      await h.tab("review");
    } else if (mode === "diff") {
      await h.tab("review");
      await act(async () => h.calls.at(-1).resolve(diff));
      assert.match(h.text(), /private.txt/);
    } else if (mode === "loaded") {
      await act(async () => { ls.resolve(listing); read.resolve(file); });
      assert.match(h.text(), /saved plan/);
    } else if (mode === "error") {
      await act(async () => read.reject(new Error("private failure")));
      assert.match(h.text(), /private failure/);
    }
    if (mode === "switch") {
      await h.render(true, "remote:b");
    } else {
      await h.render(false, "remote:a", mode === "pending" ? "queued.md" : undefined);
      assert.match(h.text(), /readOnly/);
      assert.doesNotMatch(h.text(), /loading|private|notes.txt|saved plan/);
      assert.equal(h.state.remoteFileRequest, null);
      await h.render();
    }
    if (mode === "pending-diff") await act(async () => h.calls.find(c => c.kind === "diff").resolve(diff));
    const fresh = h.calls.at(-1);
    assert.deepEqual(fresh.args, [mode === "switch" ? "remote:b" : "remote:a", ""]);
    await act(async () => { fresh.resolve({ entries: [] }); ls.resolve(listing); read.reject(new Error("private late")); });
    assert.match(h.text(), /emptyFiles/);
    assert.doesNotMatch(h.text(), /loading|private|notes.txt|saved plan/);
    assert.equal(h.calls.filter(c => c.kind === "file").length, 1);
  });
}

test("regrant starts at the root after nested directory access", async t => {
  const h = mount(t);
  await h.render();
  await act(async () => h.calls[0].resolve({ entries: [{ name: "nested", kind: "dir" }] }));
  await h.open("nested");
  assert.deepEqual(h.calls[1].args, ["remote:a", "nested"]);
  await act(async () => h.calls[1].resolve(listing));
  await h.open("notes.txt");
  assert.deepEqual(h.calls[2].args, ["remote:a", "nested/notes.txt"]);
  await h.render(false);
  await act(async () => h.calls[2].resolve(file));
  assert.doesNotMatch(h.text(), /loading|nested|notes.txt|saved plan/);
  await h.render();
  assert.deepEqual(h.calls.at(-1).args, ["remote:a", ""]);
});

test("a second preview supersedes only the first file", async t => {
  const h = mount(t);
  await h.render(true, "remote:a", "first.md");
  await h.render(true, "remote:a", "second.md");
  const [ls, first, second] = h.calls;
  await act(async () => { second.resolve(file); first.reject(new Error("stale")); ls.resolve(listing); });
  assert.match(h.text(), /second.md/);
  assert.match(h.text(), /notes.txt/);
  assert.doesNotMatch(h.text(), /first.md|stale|loading/);
});
