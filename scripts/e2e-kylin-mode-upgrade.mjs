// Real old-to-candidate desktop flow with synthetic data and a loopback model.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

import { IPC } from "../packages/shared/dist/protocol.js";
import { bindingForCustomModel } from "../packages/shared/dist/model-catalog.js";
import { Host } from "./e2e/host.mjs";
import { startKylinModeModel } from "./e2e/kylin-mode-model.mjs";
import { finishCleanup, launchPieCodeDesktop } from "./e2e/pie-code-desktop.mjs";
import { waitFor } from "./e2e/wait.mjs";

const oldApp = process.env.PI_CODE_OLD_APP_BIN;
const oldHost = process.env.PI_CODE_OLD_HOST_BIN;
const app = process.env.PI_CODE_E2E_APP_BIN;
const host = process.env.PI_DESKTOP_HOST_BIN;
assert.ok(
  [oldApp, oldHost, app, host].every(path => path && isAbsolute(path)),
  "Set absolute paths to the old and candidate app and Host executables",
);

const scratch = await mkdtemp(join(tmpdir(), "pie-140-installed-"));
const workspace = join(scratch, "workspace");
const env = {
  PATH: process.env.PATH,
  DISPLAY: process.env.DISPLAY,
  XAUTHORITY: process.env.XAUTHORITY,
  XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
  HOME: scratch,
  USERPROFILE: scratch,
  XDG_CONFIG_HOME: join(scratch, "config"),
  PI_DESKTOP_DATA_DIR: join(scratch, "data"),
  PI_DESKTOP_AGENTS_DIR: join(scratch, "agents"),
  PI_CODING_AGENT_DIR: join(scratch, "agent"),
  PI_DESKTOP_DISABLE_PLUGIN_MARKET: "1",
  PI_DESKTOP_DISABLE_SCHEDULED_TASKS: "1",
  ELECTRON_RENDERER_URL: "",
  HTTP_PROXY: "http://127.0.0.1:9",
  HTTPS_PROXY: "http://127.0.0.1:9",
  ALL_PROXY: "http://127.0.0.1:9",
  NO_PROXY: "127.0.0.1,localhost",
  http_proxy: "http://127.0.0.1:9",
  https_proxy: "http://127.0.0.1:9",
  all_proxy: "http://127.0.0.1:9",
  no_proxy: "127.0.0.1,localhost",
};
const mode = "legacy-review";
const modeChip = '.composer-mode-chip[data-mode="legacy-review"]';
const original = "---\nname: legacy-review\nlabel: Legacy review\npermission: contract\n---\nReview with the original legacy guideline.\n";
const instruction = "updated amber guideline";
const edited = original.replace("original legacy guideline", instruction);
const firstPrompt = "First local test.";
const secondPrompt = "Second local test.";
const firstReply = "Local mode reply 1";
const secondReply = "Local mode reply 2";
const pollTimeout = 45_000;
const pollInterval = 200;

function launch(binary, hostBinary) {
  return launchPieCodeDesktop({
    executable: binary,
    args: ["--user-data-dir=" + join(scratch, "profile")],
    env: { ...env, PI_DESKTOP_HOST_BIN: hostBinary },
  });
}

async function verifyBuild(desktop, version, appPath, hostPath) {
  const info = await desktop.invoke(IPC.invoke.appGetVersion);
  assert.equal(info.version, version, "desktop version");
  assert.equal(info.hostVersion, version, "Host version");
  assert.equal(info.platform, "linux");
  assert.equal(info.arch, "arm64");
  const appBundle = join(dirname(await realpath(appPath)), "resources", "app.asar");
  for (const path of [appPath, appBundle, hostPath]) {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    console.log(`SHA256 ${hash.digest("hex")} ${path}`);
  }
  console.log(`Verified desktop and Host ${version} on linux arm64`);
}

function waitForElement(evaluate, selector) {
  return waitFor(
    () => evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)})?.getClientRects().length)`),
    pollTimeout, selector, pollInterval,
  );
}

async function click(evaluate, selector) {
  await waitForElement(evaluate, selector);
  await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
}

async function openSettings(evaluate) {
  await waitFor(
    () => evaluate("Boolean(document.querySelector('[data-nav=settings]')) && !document.querySelector('.startup-splash')"),
    pollTimeout, "settings navigation", pollInterval,
  );
  await evaluate("document.querySelector('[data-surface=startup-guide] button[aria-label=Skip]')?.click()");
  await click(evaluate, "[data-nav=settings]");
  await waitFor(() => evaluate(`(() => {
    document.querySelector('[data-surface=startup-guide] button[aria-label=Skip]')?.click();
    document.querySelector('[data-surface=announcement] button[aria-label=Close]')?.click();
    return Boolean(document.querySelector('.settings-nav-item'));
  })()`), 20_000, "settings items", pollInterval);
}

async function sendFromComposer({ evaluate, cdp }, prompt) {
  const editor = '.composer-input[contenteditable="true"]';
  await waitForElement(evaluate, editor);
  await evaluate(`document.querySelector(${JSON.stringify(editor)}).focus()`);
  await cdp("Input.insertText", { text: prompt });
  await click(evaluate, ".send-btn:not(:disabled)");
}

async function waitForReply({ evaluate, invoke }, model, sessionId, prompt, text) {
  return waitFor(async () => {
    model.assertHealthy();
    if (!model.received.has(prompt)) return false;
    const { session } = await invoke(IPC.invoke.sessionGet, sessionId);
    const input = session.messages.find(message => message.role === "user" && message.content === prompt);
    const reply = input?.turnId && session.messages.find(message =>
      message.turnId === input.turnId && message.role === "assistant" &&
      message.content === text && message.status === "complete"
    );
    if (!reply) return false;
    const { runningSessionIds } = await invoke(IPC.invoke.sessionList);
    if (runningSessionIds.includes(sessionId)) return false;
    assert.equal(session.mode, mode);
    const row = `[data-session-pane="${sessionId}"][data-visible="true"] [data-message-id="${reply.id}"]`;
    const visible = await evaluate(`(() => {
      const row = document.querySelector(${JSON.stringify(row)});
      return Boolean(row?.getClientRects().length && row.textContent.includes(${JSON.stringify(text)}));
    })()`);
    return visible && reply;
  }, pollTimeout, `completed and visible reply to "${prompt}"`, pollInterval);
}

let desktop;
let model;
let setup;
const failures = [];
try {
  await mkdir(workspace);
  model = await startKylinModeModel(
    new Map([[firstPrompt, firstReply], [secondPrompt, secondReply]]), instruction,
  );
  setup = new Host(oldHost, env.PI_DESKTOP_DATA_DIR, { env, quiet: true });
  await setup.start();
  await setup.call("workspace.set", { path: workspace });
  const { provider } = await setup.call("providers.create", {
    name: "Local test", vendorKey: "custom", baseUrl: model.baseUrl, authKind: "none",
    apiStyle: "chat_completions", defaultModelId: "fixture", models: [bindingForCustomModel("fixture")],
  });
  await setup.call("settings.set", {
    closeBehavior: "quit", language: "en", defaultPermissionMode: "auto",
    defaultProviderId: provider.id, defaultModelId: "fixture",
  });
  await setup.stop();
  setup = null;
  desktop = await launch(oldApp, oldHost);
  await verifyBuild(desktop, "0.25.0", oldApp, oldHost);
  await desktop.invoke(IPC.invoke.modesWrite, { id: mode, source: original });
  assert.equal((await desktop.invoke(IPC.invoke.modesRead, mode)).source, original);
  await desktop.quit();
  desktop = null;
  console.log("PASS 0.25.0 created legacy mode in disposable profile");

  desktop = await launch(app, host);
  await verifyBuild(desktop, "0.25.2", app, host);
  const { evaluate, invoke } = desktop;
  assert.equal((await invoke(IPC.invoke.modesRead, mode)).source, original);
  await openSettings(evaluate);
  await waitFor(
    () => evaluate("Boolean([...document.querySelectorAll('.settings-nav-item')].find(e => e.textContent.trim() === 'Modes'))"),
    pollTimeout, "Modes settings", pollInterval,
  );
  await evaluate("[...document.querySelectorAll('.settings-nav-item')].find(e => e.textContent.trim() === 'Modes').click()");
  await click(evaluate, '.modes-settings-row[data-mode-id="legacy-review"]');
  await waitFor(
    () => evaluate("document.querySelector('.modes-settings-source')?.value === " + JSON.stringify(original)),
    pollTimeout, "legacy source", pollInterval,
  );
  await evaluate(`(() => {
    const area = document.querySelector('.modes-settings-source');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(area, ${JSON.stringify(edited)});
    area.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const saveButton = "[...document.querySelectorAll('.modes-settings-editor-actions button')].find(e => e.textContent.trim() === 'Save' && !e.disabled)";
  await waitFor(() => evaluate(`Boolean(${saveButton})`), pollTimeout, "save enabled", pollInterval);
  await evaluate(`${saveButton}.click()`);
  await waitFor(async () => (await invoke(IPC.invoke.modesRead, mode)).source === edited,
    pollTimeout, "legacy edit persisted", pollInterval);
  assert.equal(await readFile(join(scratch, ".pi", "modes", mode, "mode.md"), "utf8"), edited);
  console.log("PASS candidate UI edited and saved legacy mode");

  await click(evaluate, "[data-nav=home]");
  const { sessions } = await invoke(IPC.invoke.sessionList);
  await click(evaluate, ".composer-mode-chip:not(:disabled)");
  await click(evaluate, '.composer-mode-menu [data-mode-id="legacy-review"]:not([aria-disabled="true"])');
  await waitForElement(evaluate, modeChip);
  await sendFromComposer(desktop, firstPrompt);
  const sessionId = await waitFor(
    () => evaluate("document.querySelector('[data-session-pane][data-visible=true]')?.dataset.sessionPane"),
    pollTimeout, "new conversation pane", pollInterval,
  );
  assert.ok(!sessions.some(session => session.id === sessionId), "the composer created a new session");
  const first = await waitForReply(desktop, model, sessionId, firstPrompt, firstReply);
  await desktop.quit();
  desktop = null;
  console.log("PASS candidate selected the legacy mode and completed a turn from the composer");

  desktop = await launch(app, host);
  await openSettings(desktop.evaluate);
  await click(desktop.evaluate, `[data-sidebar-session-row="${sessionId}"] .thread-item-main`);
  await waitForElement(desktop.evaluate, modeChip);
  const recovered = await waitForReply(desktop, model, sessionId, firstPrompt, firstReply);
  assert.equal(recovered.id, first.id, "the sidebar reopened the original reply");
  await sendFromComposer(desktop, secondPrompt);
  await waitForReply(desktop, model, sessionId, secondPrompt, secondReply);
  await desktop.quit();
  desktop = null;
  model.assertHealthy();
  console.log("PASS the restarted desktop reopened the session and completed another turn");
} catch (error) {
  failures.push(error);
} finally {
  await finishCleanup(
    failures,
    () => desktop?.forceStop(),
    () => setup?.stop(),
    () => model?.close(),
    () => {
      if (failures.length) console.error("Synthetic profile retained:", scratch);
      else return rm(scratch, { recursive: true, force: true });
    },
  );
}
