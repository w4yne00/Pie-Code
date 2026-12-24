import assert from "node:assert/strict";
import { register, registerHooks } from "node:module";
import test from "node:test";

const electron = `data:text/javascript,${encodeURIComponent(`
  import { EventEmitter } from "node:events";
  export const BrowserWindow = {}, ipcMain = {}, Menu = {}, shell = { openExternal() {} }, systemPreferences = {};
  export const session = { fromPartition: () => ({
    webRequest: { onBeforeRequest() {} },
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
  }) };

  export class WebContentsView {
    static instances = [];

    constructor() {
      const contents = Object.assign(new EventEmitter(), {
        id: WebContentsView.instances.length + 1,
        loads: [],
        setWindowOpenHandler() {},
        setZoomFactor() {},
        send() {},
        async loadURL(url) { contents.loads.push(url); },
        isDestroyed: () => this.webContents === undefined,
        close: () => {
          // Electron clears the view's getter before emitting this event.
          this.webContents = undefined;
          contents.emit("destroyed");
        },
      });
      this.webContents = contents;
      WebContentsView.instances.push(this);
    }

    setBackgroundColor() {}
    setBounds() {}
  }
`)}`;
registerHooks({ resolve(specifier, context, next) {
  return specifier === "electron" ? { url: electron, shortCircuit: true } : next(specifier, context);
} });
register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { WebContentsView } = await import("electron");
const { PluginViewHost } = await import("../electron/main/plugin-view-host.ts");

function request(sessionId, location, pluginId = "pi.file-manager", viewId = "manager") {
  return {
    pluginId, viewId, sessionId, locale: "en", theme: "light",
    htmlPath: "/fixture/view.html", location,
  };
}

function windowFor(host) {
  const children = [];
  host.setWindow({
    isDestroyed: () => false,
    contentView: {
      children,
      addChildView(view) { children.push(view); },
      removeChildView(view) {
        const index = children.indexOf(view);
        if (index >= 0) children.splice(index, 1);
      },
    },
    webContents: {
      isDestroyed: () => false,
      getZoomFactor: () => 1,
      on() {},
      removeListener() {},
    },
  });
}

test("a plugin view destroyed by Electron clears its registration and can reopen", async () => {
  const host = new PluginViewHost();
  host.open(request("session-a", "draft-a.txt"));
  const original = WebContentsView.instances.at(-1).webContents;
  assert.equal(host.pluginIdForSender(original.id), "pi.file-manager");

  original.close();
  assert.equal(host.pluginIdForSender(original.id), null);
  assert.equal(host.has("pi.file-manager", "manager", "session-a"), false);

  host.open(request("session-a", "draft-a.txt"));
  const reopened = WebContentsView.instances.at(-1).webContents;
  assert.notEqual(reopened.id, original.id);
  assert.equal(host.pluginIdForSender(reopened.id), "pi.file-manager");
  assert.match(reopened.loads.at(-1), /draft-a\.txt/);

  await host.dispose();
  assert.equal(reopened.isDestroyed(), true);
  assert.equal(host.pluginIdForSender(reopened.id), null);
});

test("closing a docked view whose page Electron already dropped does not throw", () => {
  const host = new PluginViewHost();
  host.open(request("session-a", "draft-a.txt"));
  const view = WebContentsView.instances.at(-1);
  const page = view.webContents;
  view.webContents = undefined;

  assert.doesNotThrow(() => host.close("pi.file-manager", "manager", "session-a"));
  assert.equal(host.has("pi.file-manager", "manager", "session-a"), false);
  page.emit("destroyed");
  assert.equal(host.pluginIdForSender(page.id), null);
});

test("close, switch, and window recovery keep file drafts on their own sessions", () => {
  const host = new PluginViewHost();
  windowFor(host);
  host.open(request("session-a", "draft-a.txt"));
  host.open(request("session-b", "draft-b.txt"));
  host.open(request(undefined, "notes", "pi.notes", "notes"));
  const [pageA, pageB, notes] = WebContentsView.instances.slice(-3).map((view) => view.webContents);
  assert.match(pageA.loads.at(-1), /draft-a\.txt/);
  assert.match(pageB.loads.at(-1), /draft-b\.txt/);
  assert.doesNotMatch(pageB.loads.at(-1), /draft-a\.txt/);

  host.setVisible("pi.file-manager", "manager", true, "session-a");
  host.setVisible("pi.file-manager", "manager", true, "session-b");
  assert.equal(pageA.isDestroyed(), false);
  assert.equal(host.fileManagerPageForSender(pageA.id)?.sessionId, "session-a");
  assert.equal(host.fileManagerPageForSender(pageB.id)?.sessionId, "session-b");

  host.close("pi.file-manager", "manager", "session-a");
  assert.equal(pageA.isDestroyed(), true);
  assert.equal(host.pluginIdForSender(pageA.id), null);
  assert.equal(host.fileManagerPageForSender(pageB.id)?.sessionId, "session-b");
  assert.equal(notes.isDestroyed(), false);

  host.hideVisibleView();
  assert.equal(pageB.isDestroyed(), false);
  assert.equal(host.isFileManagerPageVisible(pageB.id), false);
  assert.equal(notes.isDestroyed(), false);
  assert.equal(host.pluginIdForSender(notes.id), "pi.notes");

  const count = WebContentsView.instances.length;
  host.open(request("session-b"));
  host.setVisible("pi.file-manager", "manager", true, "session-b");
  assert.equal(WebContentsView.instances.length, count);
  assert.equal(host.isFileManagerPageVisible(pageB.id), true);
  assert.equal(host.isFileManagerPageVisible(pageA.id), false);

  host.setWindow(null);
  assert.equal(pageB.isDestroyed(), true);
  assert.equal(host.pluginIdForSender(pageB.id), null);
});
