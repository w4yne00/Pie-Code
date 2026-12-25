import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { repositoryRoot, resolveElectronBinary } from "../../../scripts/e2e/boot.mjs";

const root = repositoryRoot();
const { build } = createRequire(join(root, "packages/agent-runtime/package.json"))("esbuild");
const fixture = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { catalogs, flattenCatalog } from "@pi-desktop/i18n";
import { PlanHistoryCard } from "../../apps/desktop/src/features/chat/transcript/PlanHistoryCard";
import { RemoteWorkspace } from "../../apps/desktop/src/components/remote/RemoteWorkspace";
import { api } from "../../apps/desktop/src/lib/api";
import { useAppStore } from "../../apps/desktop/src/stores/app-store";

await i18n.use(initReactI18next).init({ lng: "en", keySeparator: false,
  resources: { en: { translation: flattenCatalog(catalogs.en) } },
  interpolation: { escapeValue: false } });
window.piDesktop = { platform: "darwin", on() { return () => {}; },
  invoke() { throw new Error("Unexpected desktop IPC"); } };
const id = "remote:fixture:s1";
const path = ".pi/plan/archive.md";
const proposal = { title: "Archived", status: "approved", sessionId: id, artifact: { relativePath: path } };
const message = { id: "tool", role: "tool", planHistory: { proposal } };
const reads = [];
api.remoteWorkspaceList = async () => ({ entries: [] });
api.remoteWorkspaceRead = async (session, file) => {
  reads.push([session, file]);
  return { kind: "text", content: "Remote archived plan" };
};
function Surface() {
  const session = useAppStore(state => state.sessions[0]);
  const open = useAppStore(state => state.workPanelOpen);
  return <>
    <PlanHistoryCard message={message} proposal={proposal} />
    {open && <RemoteWorkspace session={session} width={400} />}
  </>;
}
window.previewProbe = async (preferPlugin) => {
  reads.length = 0;
  const session = { id, source: "remote", capabilities: { canReadWorkspace: false, canUseLocalTools: false } };
  useAppStore.setState({ sessions: [session], activeSessionId: id, workPanelOpen: false,
    pluginViews: preferPlugin ? [{ pluginId: "pi.file-manager", viewId: "manager" }] : [] });
  const root = createRoot(document.getElementById("root"));
  flushSync(() => root.render(<Surface />));
  const button = () => document.querySelector(".plan-history-artifact");
  if (!button()?.disabled) throw new Error("Missing read capability should disable preview");
  flushSync(() => useAppStore.setState({ sessions: [{ ...session, capabilities: { canReadWorkspace: true } }] }));
  if (button().disabled || reads.length) throw new Error("Expected explicit open");
  const preview = await new Promise((resolve, reject) => {
    const observer = new MutationObserver(() => {
      const node = document.querySelector(".remote-workspace section pre");
      if (!node) return;
      observer.disconnect();
      clearTimeout(timer);
      resolve(node);
    });
    const timer = setTimeout(() => {
      observer.disconnect();
      reject(new Error("Missing preview: " + document.body.innerText));
    }, 5000);
    observer.observe(document.body, { childList: true, subtree: true });
    button().click();
  });
  const result = { content: preview.textContent, reads: [...reads], editable: preview.isContentEditable,
    localTabs: useAppStore.getState().workPanelTabs.length };
  root.unmount();
  return result;
};
`;

test("remote history requires read permission and opens only a read-only preview on click", {
  skip: process.platform === "linux" && !process.env.DISPLAY ? "Electron requires a display" : false,
}, async () => {
  const temp = await mkdtemp(join(tmpdir(), "pi-remote-plan-ui-"));
  try {
    await build({
      stdin: { contents: fixture, resolveDir: join(root, "scripts/e2e"), loader: "tsx" },
      outfile: join(temp, "renderer.js"),
      bundle: true,
      loader: { ".css": "empty" },
      platform: "browser",
      format: "esm",
      jsx: "automatic",
      define: { "process.env.NODE_ENV": '"production"' },
      alias: {
        "@pi-desktop/i18n": join(root, "packages/i18n/src"),
        "@pi-desktop/shared": join(root, "packages/shared/src"),
        react: join(root, "apps/desktop/node_modules/react"),
        "react-dom": join(root, "apps/desktop/node_modules/react-dom"),
        i18next: join(root, "apps/desktop/node_modules/i18next"),
        "react-i18next": join(root, "apps/desktop/node_modules/react-i18next"),
      },
      nodePaths: [join(root, "apps/desktop/node_modules")],
    });
    await writeFile(join(temp, "index.html"),
      '<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module" src="renderer.js"></script>');
    await writeFile(join(temp, "main.cjs"), `
const { app, BrowserWindow } = require("electron");
const path = require("node:path");
app.setPath("userData", path.join(__dirname, "profile"));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 640, height: 480,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  try {
    await win.loadFile(path.join(__dirname, "index.html"));
    console.log("REMOTE_PLAN_PROBE " + JSON.stringify(await win.webContents.executeJavaScript("window.previewProbe(false).then(async first => [first, await window.previewProbe(true)])")));
    app.exit(0);
  } catch (error) { console.error(error?.stack ?? error); app.exit(1); }
});`);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(resolveElectronBinary(root).electronBinary, [join(temp, "main.cjs")], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8");
      stream.on("data", (chunk) => { output += chunk; });
    }
    const timer = setTimeout(() => child.kill("SIGKILL"), 45_000);
    let code;
    try {
      code = await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("close", resolve);
      });
    } finally {
      clearTimeout(timer);
    }
    assert.equal(code, 0, output.slice(-6000));
    const line = output.split(/\r?\n/).find((item) => item.startsWith("REMOTE_PLAN_PROBE "));
    assert.ok(line, output.slice(-6000));
    const expected = {
      content: "Remote archived plan",
      reads: [["remote:fixture:s1", ".pi/plan/archive.md"]],
      editable: false,
      localTabs: 0,
    };
    assert.deepEqual(JSON.parse(line.slice("REMOTE_PLAN_PROBE ".length)), [expected, expected]);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
