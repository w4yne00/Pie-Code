import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { resolveElectronBinary } from "../../../scripts/e2e/boot.mjs";
import { bundleRendererFixture } from "./helpers/renderer-fixture.mjs";

const fixture = `
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { catalogs, flattenCatalog } from "@pi-desktop/i18n";
import { IPC } from "@pi-desktop/shared";
import { useAppStore } from "./stores/app-store";
import { usePluginsPage } from "./features/plugins/usePluginsPage";
import { InstalledPluginsPanel } from "./features/plugins/InstalledPluginsPanel";

await i18n.use(initReactI18next).init({ lng: "en", keySeparator: false,
  resources: { en: { translation: flattenCatalog(catalogs.en) } } });
let row = { id: "pi.file-manager", name: "Files", source: "installed", enabled: false,
  version: "1", alternateVersion: "2", bundled: true, permissions: [] };
const changes = [];
let fail = true;
let hold;
const ok = data => ({ ok: true, data });
window.piDesktop = {
  platform: "darwin", on: () => () => {},
  async invoke(channel, payload) {
    if (channel === IPC.invoke.projectList) return ok({ projects: [] });
    if (channel === IPC.invoke.pluginServices) return ok([]);
    if (channel === IPC.invoke.pluginList) {
      const snapshot = structuredClone(row);
      if (hold) await hold.promise;
      return ok({ plugins: [snapshot] });
    }
    if (channel !== IPC.invoke.pluginSelectCopy) throw Error("Unexpected IPC " + channel);
    changes.push(payload);
    if (fail) return { ok: false, error: { message: "Selection failed" } };
    row.nextBuiltin = payload.builtin === (row.source === "builtin") ? undefined : payload.builtin;
    return ok({ ok: true });
  },
};
const store = useAppStore.getState();
const view = createRoot(document.getElementById("root"));
function Page() { return <InstalledPluginsPanel {...usePluginsPage()} />; }
function check(value, why) { if (!value) throw Error(why + " / " + document.body.textContent); }
const button = label => [...document.querySelectorAll("button")].find(item => item.textContent === label);
async function ready(label) {
  for (let i = 0; i < 120; i++) {
    if (button(label) && !button(label).disabled) return button(label);
    await new Promise(requestAnimationFrame);
  }
  check(false, "Missing action " + label);
}
window.probe = async () => {
  await store.refreshPlugins();
  flushSync(() => view.render(<Page />));
  const choose = "Use bundled v2 after restart";
  const first = await ready(choose);
  check(document.body.textContent.includes("session file history"), "missing compatibility notice");
  flushSync(() => first.click());
  await ready(choose);
  check(useAppStore.getState().toasts.some(item => item.message === "Selection failed"), "missing error");
  check(changes.length === 1 && row.nextBuiltin === undefined, "failed choice was applied");
  fail = false;
  hold = Promise.withResolvers();
  const stale = store.refreshPlugins();
  flushSync(() => { first.click(); first.click(); });
  check(first.disabled && changes.length === 2, "duplicate choice");
  const barrier = hold;
  hold = undefined;
  const cancel = await ready("Cancel");
  barrier.resolve();
  await stale;
  check(useAppStore.getState().plugins[0].nextBuiltin === true, "late snapshot overwrote selection");
  check(document.body.textContent.includes("Switch to v2 after restart"), "missing pending version");
  cancel.click();
  await ready(choose);
  check(row.nextBuiltin === undefined, "cancel did not restore the active source");
  row = { ...row, source: "builtin", version: "2", alternateVersion: "1" };
  await store.refreshPlugins();
  (await ready("Use installed v1 after restart")).click();
  await ready("Cancel");
  check(changes.every(change => change.id === row.id) &&
    changes.map(change => change.builtin).join() === "true,true,false,false", "wrong copy selection");
  flushSync(() => view.unmount());
  return true;
};
`;

test("installed row retries a failed switch, refreshes, cancels and switches back", {
  skip: process.platform === "linux" && !process.env.DISPLAY,
}, async t => {
  const temp = await mkdtemp(join(tmpdir(), "pie-copy-ui-"));
  t.after(() => rm(temp, { recursive: true, force: true, maxRetries: 5 }));
  await bundleRendererFixture(fixture, join(temp, "fixture.js"));
  await writeFile(join(temp, "index.html"), '<!doctype html><div id="root"></div><script type="module" src="fixture.js"></script>');
  await writeFile(join(temp, "main.cjs"), `
    const { app, BrowserWindow } = require("electron");
    const { join } = require("node:path");
    app.setPath("userData", join(__dirname, "profile"));
    if (process.platform === "darwin") app.setActivationPolicy("prohibited");
    app.whenReady().then(async () => {
      const win = new BrowserWindow({ show: false, focusable: false, webPreferences: {
        sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
        await win.loadFile(join(__dirname, "index.html"));
      if (await win.webContents.executeJavaScript("window.probe()")) console.log("PASS copy choice");
      app.exit(0);
    }).catch(error => { console.error(error); app.exit(1); });
  `);
  const env = { ...process.env, HOME: temp };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = await promisify(execFile)(resolveElectronBinary().electronBinary, [join(temp, "main.cjs")],
    { env, timeout: 45000 }).catch(error => error);
  assert.match(result.stdout ?? "", /PASS copy choice/, String(result.stderr) + result.stdout);
});
