// Run with Electron after building the desktop preload. Use an isolated HOME.
const assert = require("node:assert/strict");
const { mkdtempSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow, ipcMain } = require("electron");

const root = mkdtempSync(join(tmpdir(), "pie-panel-"));
app.setPath("userData", root);
if (process.platform === "darwin") app.setActivationPolicy("prohibited");
app.commandLine.appendSwitch("disable-background-networking");
const directory = resolve("apps/desktop/resources/plugins/pi.official-enhancements");
const plugin = require(join(directory, "main.js"));
const invoke = plugin.onPanelInvoke;

async function until(read, label) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await delay(25);
  }
  throw new Error("Timeout waiting for " + label);
}

async function run() {
  const win = new BrowserWindow({
    show: false, focusable: false, skipTaskbar: true, width: 1100, height: 800,
    webPreferences: {
      sandbox: true, contextIsolation: true, backgroundThrottling: false,
      preload: resolve("apps/desktop/out/preload/plugin-panel.js"),
    },
  });
  win.webContents.session.webRequest.onBeforeRequest((details, done) => {
    done({ cancel: !details.url.startsWith("file:") && !details.url.startsWith("data:") });
  });
  const evaluate = (code) => win.webContents.executeJavaScript(code);
  const open = () => win.loadFile(join(directory, "views/index.html"));
  let settings = {};
  let models = [];
  let locale = "en";
  const appearance = () => ({ locale, theme: "light" });
  globalThis.pi = {
    plugin: {
      getDataPath: async () => root,
      getSettings: async () => settings,
      setSettings: async (patch) => { settings = { ...settings, ...patch }; },
    },
    events: { on() {}, off() {} },
    agent: { registerTool() {}, unregisterTool() {} },
    composer: { suggest() {} },
    session: { getActive: async () => null },
    models: { list: async () => models },
    app: { getAppearance: appearance },
  };
  ipcMain.handle("pi-plugin-panel-window-control", () => ({}));
  ipcMain.handle("pi-plugin-panel-invoke", (_, channel, payload) =>
    channel === "app.getAppearance" ? appearance() : invoke(channel, payload));
  await plugin.onLoad();
  const missing = "b/model";
  const controls = [
    ["prediction", "Next-message suggestion", "下一条消息建议"],
    ["enhancement", "Prompt enhancement", "提示词增强"],
    ["title", "Session titles", "自动会话标题"],
    ["compaction", "Memory", "记忆"],
  ];
  async function seed() {
    assert.ok((await invoke("enhancements.saveSettings", {
      titlesEnabled: true, predictionsEnabled: true, promptEnhancementEnabled: true,
      predictionModelKey: missing, enhancementModelKey: missing, titleModelKey: missing,
    })).ok);
    assert.ok((await invoke("memory.settings", { partial: {
      enabled: true, aiWriteEnabled: true, compactionModelKey: missing,
    } })).ok);
  }
  async function check([key, en, zh], expected, next) {
    const chinese = locale === "zh-CN";
    const memory = key === "compaction";
    const tab = chinese ? zh : en;
    await until(() => evaluate(`(() => {
      const button = [...document.querySelectorAll('.oe-nav-text')]
        .find(el => el.textContent === "${tab}")?.closest('button');
      if (!button) return false;
      button.click();
      return true;
    })()`), tab);
    const selector = memory ? (chinese ? '[aria-label="压缩模型"]' : '[aria-label="Compaction model"]') : "#" + key + "-model";
    const control = "document.querySelector('" + selector + "')";
    if (memory) await until(() => evaluate(`(() => {
      const section = ${control}?.closest('details') || document.querySelector('details');
      if (!section) return false;
      if (!section.open) section.querySelector('summary').click();
      return true;
    })()`), "memory settings");
    const selected = await until(() => evaluate(`(() => {
      const el = ${control};
      if (!el?.getClientRects().length) return null;
      return { value: el.value, label: el.selectedOptions[0].text, disabled: el.disabled,
        unavailable: el.selectedOptions[0].disabled };
    })()`), key);
    console.log(locale, key, selected);
    assert.equal(selected.value, expected);
    assert.equal(selected.disabled, !expected && !models.length);
    assert.equal(selected.unavailable, expected === missing);
    if (expected === missing) {
      assert.ok(selected.label.includes(missing));
      assert.ok(selected.label.includes(chinese ? "不可用" : "Unavailable"));
    }
    if (next === undefined) return;
    await evaluate(`(() => {
      const el = ${control};
      if (![...el.options].some(opt => !opt.disabled && opt.value === "${next}")) throw Error("Missing choice");
      el.value = "${next}";
      el.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await until(async () => (await invoke(memory ? "memory.state" : "enhancements.panelState"))
      .settings[key + "ModelKey"] === next, key + " save");
  }
  for (const [language, available, target] of [
    ["en", true, ""],
    ["zh-CN", true, "a/model"],
    ["zh-CN", false, ""],
  ]) {
    locale = language;
    models = available ? [{ key: "a/model", label: "Available A" }] : [];
    await seed();
    await open();
    for (const control of controls) await check(control, missing, target);
    await open();
    for (const control of controls) await check(control, target);
  }
  await plugin.onUnload();
  console.log("PASS unavailable pins, clear, replace and reopen");
}

app.whenReady().then(run).then(() => app.exit(0), (error) => {
  console.error(error);
  app.exit(1);
});
