import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { repositoryRoot, resolveElectronBinary } from "../../../scripts/e2e/boot.mjs";

const root = repositoryRoot();
const { build } = createRequire(join(root, "packages/agent-runtime/package.json"))("esbuild");

const fixture = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { catalogs, flattenCatalog } from "@pi-desktop/i18n";
import { IPC } from "@pi-desktop/shared";
import { Composer } from "./components/Composer";
import { PermissionCard } from "./components/PermissionCard";
import { useAppStore } from "./stores/app-store";

const outcomes = { sends: [], decisions: [] };
window.piDesktop = {
  platform: "linux",
  channels: IPC,
  on() { return () => {}; },
  async invoke(channel) {
    if (channel.includes("composerCommands")) return { ok: true, data: { commands: [] } };
    if (channel.includes("providerCatalog")) return { ok: true, data: [] };
    if (channel.includes("todos/get")) return { ok: true, data: { todos: [], revision: 0, updatedAt: 0 } };
    if (channel.includes("backgroundTasks/list")) return { ok: true, data: { tasks: [], version: 0 } };
    if (channel.includes("modes/run/get")) return { ok: true, data: { run: null } };
    if (channel.includes("providers/listModels")) return { ok: true, data: { models: [], source: "cache" } };
    if (channel.includes("providers/lookupModel")) return { ok: true, data: { info: null } };
    return { ok: true, data: {} };
  },
};
await i18n.use(initReactI18next).init({
  lng: "zh-CN", fallbackLng: "en", keySeparator: false,
  resources: {
    "zh-CN": { translation: flattenCatalog(catalogs["zh-CN"]) },
    en: { translation: flattenCatalog(catalogs.en) },
  },
  interpolation: { escapeValue: false },
});
const provider = {
  id: "fixture", name: "Fixture", enabled: true, authKind: "none",
  models: [{ id: "fixture-model", thinkingLevels: ["off"] }], defaultModelId: "fixture-model",
};
const session = {
  id: "fixture", title: "Fixture", mode: "agent", providerId: "fixture",
  modelId: "fixture-model", permissionMode: "ask",
};
useAppStore.setState({
  providers: [provider], providerModels: { fixture: [] }, sessions: [session],
  activeSessionId: "fixture", messages: [],
  sendPrompt: async (text) => { outcomes.sends.push(text); return true; },
  resolvePermission: async (_session, _request, decision) => { outcomes.decisions.push(decision); },
});
const permission = {
  sessionId: "fixture", requestId: "approval", toolCallId: "call", toolName: "Write",
  argsPreview: { path: "test.txt" }, risk: "high", reason: "测试授权",
};
createRoot(document.getElementById("root")).render(
  <div className="chat-surface"><div className="narrow-fixture">
    <PermissionCard permission={permission} /><Composer />
  </div></div>,
);
window.narrowProbe = () => {
  const container = document.querySelector(".narrow-fixture").getBoundingClientRect();
  const toolbar = [...document.querySelectorAll(".composer-toolbar button")];
  const actions = [...document.querySelectorAll(".permission-card-actions button")];
  const input = document.querySelector(".composer-input");
  const send = document.querySelector(".send-btn");
  const controls = [...toolbar, ...actions, input].filter(Boolean).map((element) => {
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return {
      left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
      width: rect.width, height: rect.height, hit: element.contains(hit),
      target: element.className, hitTarget: hit?.outerHTML?.slice(0, 300),
    };
  });
  return { toolbar: toolbar.length, actions: actions.length, input: !!input,
    sendEnabled: !!send && !send.disabled, container: { left: container.left, right: container.right },
    controls, outcomes };
};
`;

const runner = String.raw`
const { app, BrowserWindow } = require("electron");
const path = require("node:path");
const assert = require("node:assert/strict");
app.setPath("userData", path.join(__dirname, "profile"));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 450, height: 700, useContentSize: true,
    webPreferences: { backgroundThrottling: false } });
  win.webContents.on("console-message", (event) => console.error("RENDERER:", event.message));
  const js = (source) => win.webContents.executeJavaScript(source, true);
  const wait = async (expression) => {
    const deadline = Date.now() + 10000;
    while (!await js(expression)) {
      if (Date.now() > deadline) throw Error("Timed out " + expression + " " + await js("document.body.innerText"));
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
  };
  try {
    await win.loadFile(path.join(__dirname, "index.html"));
    await wait('Boolean(window.narrowProbe && document.querySelector(".composer-input"))');
    win.webContents.focus();
    await js('document.querySelector(".composer-input").focus()');
    win.webContents.debugger.attach("1.3");
    const input = (method, params) => win.webContents.debugger.sendCommand("Input." + method, params);
    await input("insertText", { text: "你好" });
    await wait("window.narrowProbe().sendEnabled");
    const state = await js("window.narrowProbe()");
    assert(state.toolbar >= 4);
    assert.equal(state.actions, 3);
    assert(state.input);
    for (const rect of state.controls) {
      assert(rect.left >= state.container.left && rect.right <= state.container.right &&
        rect.top >= 0 && rect.bottom <= 700 && rect.width > 0 && rect.height > 0 && rect.hit,
        JSON.stringify(rect));
    }
    const click = async (selector) => {
      const point = await js('(() => { const element = document.querySelector(' + JSON.stringify(selector) +
        '); const rect = element.getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }; })()');
      await input("dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 });
      await input("dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 });
    };
    await click(".send-btn");
    await wait("window.narrowProbe().outcomes.sends.length === 1");
    assert.equal((await js("window.narrowProbe()")).outcomes.sends[0], "你好");
    await click(".permission-card-actions button:last-child");
    await wait("window.narrowProbe().outcomes.decisions.length === 1");
    assert.equal((await js("window.narrowProbe()")).outcomes.decisions[0], "allow-once");
    console.log("PASS narrow composer send and approval");
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
`;

test("narrow composer accepts Chinese text and reaches send and permission actions", {
  timeout: 60000,
  skip: process.platform === "linux" && !process.env.DISPLAY ? "Electron requires a display" : false,
}, async () => {
  const temp = await mkdtemp(join(process.env.PI_SCRATCH_DIR ?? tmpdir(), "pie-narrow-composer-"));
  try {
    await build({
      stdin: { contents: fixture, resolveDir: join(root, "apps/desktop/src"), loader: "tsx" },
      outfile: join(temp, "renderer.js"), bundle: true, platform: "browser", format: "esm", jsx: "automatic",
      define: { "process.env.NODE_ENV": '\"production\"', "import.meta.env": '{"DEV":false,"MODE":"production"}' },
      alias: {
        "@pi-desktop/i18n": join(root, "packages/i18n/src"),
        "@pi-desktop/shared": join(root, "packages/shared/src"),
        react: join(root, "apps/desktop/node_modules/react"),
        "react-dom": join(root, "apps/desktop/node_modules/react-dom"),
      },
      nodePaths: [join(root, "apps/desktop/node_modules")],
      loader: { ".css": "empty", ".woff": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "dataurl" },
      plugins: [{ name: "local-url-assets", setup(builder) {
        builder.onResolve({ filter: /\?url$/ }, ({ path, resolveDir }) => ({
          path: join(resolveDir, path.slice(0, -4)), namespace: "local-url-asset",
        }));
        builder.onLoad({ filter: /.*/, namespace: "local-url-asset" }, async ({ path }) => ({
          contents: await readFile(path), loader: "file",
        }));
      } }],
    });
    const renderer = join(root, "apps/desktop/out/renderer");
    const builtHtml = await readFile(join(renderer, "index.html"), "utf8");
    const cssPath = builtHtml.match(/href="([^" ]+\.css)"/)?.[1];
    assert.ok(cssPath, "Build the app with pnpm build:js first");
    await writeFile(join(temp, "fixture.css"), await readFile(join(renderer, cssPath)));
    await writeFile(join(temp, "index.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="fixture.css"><style>body{margin:0}.chat-surface{height:700px}.narrow-fixture{width:430px;margin:0 auto}</style><div id="root"></div><script type="module" src="renderer.js"></script>');
    await writeFile(join(temp, "main.cjs"), runner);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const result = await promisify(execFile)(resolveElectronBinary(root).electronBinary, [join(temp, "main.cjs")], { env, timeout: 45000 }).catch((error) => error);
    assert.match(result.stdout ?? "", /PASS narrow composer send and approval/, `${result.stdout ?? ""}\n${result.stderr ?? ""}`);
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 5 });
  }
});
