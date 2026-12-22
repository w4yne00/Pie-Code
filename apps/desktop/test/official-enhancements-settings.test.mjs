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
