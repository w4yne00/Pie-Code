import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const plugin = require("../resources/plugins/pi.official-enhancements/main.js");

test("turning off prompt enhancement during model resolution stops both completion paths", async (t) => {
  for (const path of ["composer", "panel"]) {
    await t.test(path, async () => {
      const entered = Promise.withResolvers();
      const resume = Promise.withResolvers();
      let settings = { promptEnhancementEnabled: true };
      let requested = false;
      globalThis.pi = {
        plugin: {
          getSettings: async () => settings,
          setSettings: async (patch) => { settings = { ...settings, ...patch }; },
        },
        events: { on() {}, off() {} },
        models: { list: async () => [{ key: "fixture/model" }] },
        session: {
          getActive() {
            entered.resolve();
            return resume.promise;
          },
        },
        agent: {
          async complete() {
            requested = true;
            return { text: "fixture" };
          },
        },
      };
      await plugin.onLoad();
      try {
        const pending = path === "composer"
          ? assert.rejects(plugin.onComposerTransform({ text: "Keep this constraint" }), { code: "ENHANCEMENT_DISABLED" })
          : plugin.onPanelInvoke("enhancements.testModel").then((result) => {
            assert.equal(result.code, "ENHANCEMENT_DISABLED");
          });
        await entered.promise;
        const result = await plugin.onPanelInvoke("enhancements.saveSettings", { promptEnhancementEnabled: false });
        assert.equal(result.ok, true);
        resume.resolve(null);
        await pending;
        assert.equal(requested, false);
      } finally {
        await plugin.onUnload();
        delete globalThis.pi;
      }
    });
  }
});

test("prompt enhancement forwards fidelity instructions and honors a saved template", async () => {
  const draft = "Do not edit code. Analyze only, then ask before changing `src/main.ts`.";
  const template = "Organize the draft as two bullet points and retain all limits.";
  let settings = { promptEnhancementEnabled: true };
  const requests = [];
  globalThis.pi = {
    plugin: {
      getSettings: async () => settings,
      setSettings: async (patch) => { settings = { ...settings, ...patch }; },
    },
    events: { on() {}, off() {} },
    models: { list: async () => [{ key: "fixture/model" }] },
    session: { getActive: async () => null },
    agent: {
      async complete(request) {
        requests.push(request);
        return { text: draft };
      },
    },
  };
  await plugin.onLoad();
  try {
    assert.equal(await plugin.onComposerTransform({ text: draft }), draft);
    assert.deepEqual(requests[0].messages, [{ role: "user", content: draft }]);
    assert.match(requests[0].system, /Preserve negations, dependencies, sequencing, scope and approval gates/);
    assert.equal((await plugin.onPanelInvoke("enhancements.saveSettings", { enhancementPrompt: template })).ok, true);
    assert.equal(await plugin.onComposerTransform({ text: draft }), draft);
    assert.equal(requests[1].system, template);
  } finally {
    await plugin.onUnload();
    delete globalThis.pi;
  }
});

test("unavailable intranet models give actionable feedback without sending drafts", async () => {
  globalThis.pi = {
    plugin: { getSettings: async () => ({ promptEnhancementEnabled: true, enhancementModelKey: "old/model" }) },
    events: { on() {}, off() {} },
    app: { getAppearance: async () => ({ locale: "zh-CN" }) },
    models: { list: async () => [] },
    agent: { complete: async () => assert.fail("must not contact the old model") },
  };
  await plugin.onLoad();
  try {
    await assert.rejects(plugin.onComposerTransform({ text: "private" }), /内网模型/);
    const result = await plugin.onPanelInvoke("enhancements.testModel");
    assert.equal(result.code, "ENHANCEMENT_NO_MODEL");
    assert.match(result.message, /内网模型/);
  } finally {
    await plugin.onUnload();
    delete globalThis.pi;
  }
});

test("a missing pin never forwards a draft to another model and network failures give an intranet hint", async () => {
  const sent = [];
  let settings = { promptEnhancementEnabled: true, enhancementModelKey: "missing/model" };
  globalThis.pi = {
    plugin: {
      getSettings: async () => settings,
      setSettings: async (patch) => { settings = { ...settings, ...patch }; },
    },
    events: { on() {}, off() {} },
    app: { getAppearance: async () => ({ locale: "en" }) },
    models: { list: async () => [{ key: "other/model" }] },
    session: { getActive: async () => ({ modelKey: "other/model" }) },
    agent: { complete: async ({ modelKey }) => {
      sent.push(modelKey);
      throw Object.assign(new Error("connection refused"), { code: "NETWORK_ERROR" });
    } },
  };
  await plugin.onLoad();
  try {
    await assert.rejects(plugin.onComposerTransform({ text: "private" }), /intranet model/);
    assert.deepEqual(sent, []);
    await plugin.onPanelInvoke("enhancements.saveSettings", { enhancementModelKey: "other/model" });
    const result = await plugin.onPanelInvoke("enhancements.testModel");
    assert.match(result.message, /intranet model/);
    assert.deepEqual(sent, ["other/model"]);
  } finally {
    await plugin.onUnload();
    delete globalThis.pi;
  }
});
