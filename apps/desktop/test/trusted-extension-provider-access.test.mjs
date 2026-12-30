import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { verifyProviderAccess } from "./e2e/trusted-extensions/provider-access.mjs";

const pluginOAuthId = "plugin:e2e.agent:declared-oauth";

// Exercise the same serialized callbacks as the CDP client without a desktop.
function offline({ signIn = false, custom = true, allow, wrongError } = {}) {
  let picker = true;
  let settings = true;
  const calls = [];
  const document = {
    querySelector(selector) {
      if (selector === '.service-chooser button[data-service-id="custom"]') {
        return picker && custom ? { disabled: false } : null;
      }
      if (selector.includes("data-subscription-vendor-id")) return picker && signIn ? {} : null;
      if (selector === ".provider-setup-overlay") return picker ? {} : null;
      if (selector === ".settings-dialog") return settings ? {} : null;
      return null;
    },
  };
  const piDesktop = {
    channels: { invoke: { providersOauthStart: "start", providersOauthRespond: "respond" } },
    async invoke(channel, input) {
      calls.push([channel, input]);
      if (allow === channel) return { ok: true };
      return { ok: false, error: { code: wrongError ?? "PERMISSION_DENIED" } };
    },
  };
  const run = (fn, arg) => runInNewContext(`(${fn})(arg)`, { document, window: { piDesktop }, arg });
  const ui = {
    run,
    async until(fn, arg, label) {
      assert.ok(await run(fn, arg), label);
    },
    async click(selector) {
      if (selector === ".provider-setup-head button") picker = false;
      else if (selector === '[data-nav="close-settings"]' && !picker) settings = false;
      else assert.fail(selector);
    },
  };
  return verifyProviderAccess({
    onlineServices: false, ui, pluginOAuthId,
    check: (name, ok) => assert.ok(ok, name),
    runOnline: () => assert.fail("unexpected online login"),
  }).then(() => {
    assert.equal(settings, false);
    return calls;
  });
}

test("offline checks both OAuth channels and leaves Settings for the shared journey", async () => {
  const calls = await offline();
  assert.deepEqual(calls.map(([channel]) => channel), ["start", "respond"]);
  assert.equal(calls[0][1], pluginOAuthId);
  assert.ok(calls[1][1].loginId && calls[1][1].promptId);
});

test("offline fails on a missing picker, exposed sign-in, accepted IPC or unrelated error", async () => {
  for (const [input, expected] of [
    [{ custom: false }, /custom endpoint picker/],
    [{ signIn: true }, /without OAuth sign-in/],
    [{ allow: "start" }, /OAuth start is denied/],
    [{ allow: "respond" }, /OAuth response is denied/],
    [{ wrongError: "INTERNAL" }, /OAuth start is denied/],
  ]) {
    await assert.rejects(offline(input), expected);
  }
});

test("online login failures propagate without switching editions", async () => {
  const failure = new Error("picker timeout");
  await assert.rejects(verifyProviderAccess({
    onlineServices: true, runOnline: async () => { throw failure; },
  }), error => error === failure);
  await assert.rejects(verifyProviderAccess({}), /onlineServices/);
});
