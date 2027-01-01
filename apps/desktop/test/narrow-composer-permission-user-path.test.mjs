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

const outcomes = { sends: [], decisions: [], compositions: [] };
for (const type of ["compositionstart", "compositionend"]) {
  document.addEventListener(type, (event) => {
    if (event.target.matches(".composer-input")) outcomes.compositions.push(type);
  });
}
window.piDesktop = {
  platform: "linux",
  channels: IPC,
  on() { return () => {}; },
  async invoke(channel, args) {
    if (channel === IPC.invoke.agentPrompt) {
      outcomes.sends.push({ sessionId: args.sessionId, content: args.content });
      useAppStore.getState().handleAgentEvent({
        sessionId: args.sessionId, ts: Date.now(),
        event: { type: "tool_permission_request", request: permission },
      });
    }
    if (channel === IPC.invoke.toolResolvePermission) outcomes.decisions.push(args);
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
  id: "fixture", title: "Fixture session", mode: "agent", providerId: "fixture",
  modelId: "fixture-model", permissionMode: "ask",
};
useAppStore.setState({
  providers: [provider], providerModels: { fixture: [] }, sessions: [session],
  activeSessionId: "fixture", messages: [],
  settings: { ...useAppStore.getState().settings, enterToSend: true },
});
const permission = {
  sessionId: "fixture", requestId: "approval", toolCallId: "call", toolName: "Write",
  argsPreview: { path: "test.txt" }, risk: "high", reason: "测试授权",
};
const root = createRoot(document.getElementById("root"));
function Surface({ variant }) {
  const pending = useAppStore((state) => state.pendingPermissions.fixture?.[0]);
  return <div className="chat-surface"><div className="narrow-fixture">
    {pending && <PermissionCard permission={pending} />}<Composer variant={variant} />
  </div></div>;
}
window.renderComposer = (variant) => root.render(<Surface key={variant} variant={variant} />);
window.renderComposer("docked");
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
    controls, outcomes, variant: document.querySelector("[data-composer-dock]")?.dataset.composerDock };
};
window.allowOnceLabel = i18n.t("permission.allowOnce");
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
    win.webContents.debugger.attach("1.3");
    const input = (method, params) => win.webContents.debugger.sendCommand("Input." + method, params);
    const checkTargets = (state) => {
      for (const rect of state.controls) {
        assert(rect.left >= state.container.left && rect.right <= state.container.right &&
          rect.top >= 0 && rect.bottom <= 700 && rect.width > 0 && rect.height > 0 && rect.hit,
          JSON.stringify(rect));
      }
    };
    const click = async (element) => {
      const point = await js('(() => { const rect = (' + element +
        ').getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }; })()');
      await input("dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 });
      await input("dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 });
    };
    for (const variant of ["home", "docked"]) {
      await js('window.renderComposer(' + JSON.stringify(variant) + ')');
      await wait('window.narrowProbe().variant === ' + JSON.stringify(variant));
      for (const width of [560, 480, 450]) {
        win.setContentSize(width, 700);
        await wait('window.innerWidth === ' + width);
        await js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
        const state = await js("window.narrowProbe()");
        assert(state.toolbar >= 4);
        assert(state.input);
        checkTargets(state);
        const modelTrigger = 'document.querySelector(".composer-model-thinking-chip")';
        await click(modelTrigger);
        await wait('Boolean(document.querySelector(".composer-model-thinking-menu"))');
        await input("dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
        await wait('!document.querySelector(".composer-model-thinking-menu")');
      }
    }

    await js('document.querySelector(".composer-input").focus()');
    await input("imeSetComposition", { text: "nihao", selectionStart: 5, selectionEnd: 5 });
    await wait('window.narrowProbe().outcomes.compositions.includes("compositionstart")');
    await input("dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await input("dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    assert.equal((await js("window.narrowProbe()")).outcomes.sends.length, 0, "Enter during composition must not send");
    await input("insertText", { text: "你好" });
    await wait('window.narrowProbe().sendEnabled && window.narrowProbe().outcomes.compositions.includes("compositionend")');
    await click('document.querySelector(".send-btn")');
    await wait("window.narrowProbe().outcomes.sends.length === 1 && window.narrowProbe().actions === 3");
    const pending = await js("window.narrowProbe()");
    assert.deepEqual(pending.outcomes.sends, [{ sessionId: "fixture", content: "你好" }]);
    checkTargets(pending);
    await click('[...document.querySelectorAll(".permission-card-actions button")].find(button => button.textContent.trim() === window.allowOnceLabel)');
    await wait("window.narrowProbe().outcomes.decisions.length === 1 && window.narrowProbe().actions === 0");
    assert.deepEqual((await js("window.narrowProbe()")).outcomes.decisions, [{ requestId: "approval", decision: "allow-once" }]);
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
    await writeFile(join(temp, "index.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="fixture.css"><style>body{margin:0}.chat-surface{height:700px}.narrow-fixture{width:100%}</style><div id="root"></div><script type="module" src="renderer.js"></script>');
    await writeFile(join(temp, "main.cjs"), runner);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const result = await promisify(execFile)(resolveElectronBinary(root).electronBinary, [join(temp, "main.cjs")], {
      env, timeout: 45000,
    });
    assert.match(result.stdout, /PASS narrow composer send and approval/, result.stderr);
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 5 });
  }
});
