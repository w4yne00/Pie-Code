// Real old-to-candidate desktop flow with synthetic data and a loopback model.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { IPC } from "../packages/shared/dist/protocol.js";
import { bindingForCustomModel } from "../packages/shared/dist/model-catalog.js";
import { Host } from "./e2e/host.mjs";
import { launchPieCodeDesktop } from "./e2e/pie-code-desktop.mjs";

const oldApp = process.env.PI_CODE_OLD_APP_BIN;
const oldHost = process.env.PI_CODE_OLD_HOST_BIN;
const app = process.env.PI_CODE_E2E_APP_BIN;
const host = process.env.PI_DESKTOP_HOST_BIN;
assert.ok(oldApp && oldHost && app && host, "Set the old and candidate app and Host paths");
const scratch = await mkdtemp(join(tmpdir(), "pie-140-installed-"));
const workspace = join(scratch, "workspace");
await mkdir(workspace);
const env = { PATH: process.env.PATH, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY,
  XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, HOME: scratch, USERPROFILE: scratch,
  XDG_CONFIG_HOME: join(scratch, "config"), PI_DESKTOP_DATA_DIR: join(scratch, "data"),
  PI_DESKTOP_AGENTS_DIR: join(scratch, "agents"), PI_CODING_AGENT_DIR: join(scratch, "agent"),
  PI_DESKTOP_DISABLE_PLUGIN_MARKET: "1", PI_DESKTOP_DISABLE_SCHEDULED_TASKS: "1",
  ELECTRON_RENDERER_URL: "", HTTP_PROXY: "http://127.0.0.1:9", HTTPS_PROXY: "http://127.0.0.1:9",
  ALL_PROXY: "http://127.0.0.1:9", NO_PROXY: "127.0.0.1,localhost",
  http_proxy: "http://127.0.0.1:9", https_proxy: "http://127.0.0.1:9",
  all_proxy: "http://127.0.0.1:9", no_proxy: "127.0.0.1,localhost" };
const original = "---\nname: legacy-review\nlabel: Legacy review\npermission: contract\n---\nReview with the original legacy guideline.\n";
const edited = original.replace("original legacy guideline", "updated amber guideline");
const requests = [];
const server = createServer(async (req, res) => {
  if (req.url !== "/v1/chat/completions") { res.writeHead(404).end(); return; }
  const parts = [];
  for await (const chunk of req) parts.push(chunk);
  const body = JSON.parse(Buffer.concat(parts).toString("utf8"));
  requests.push(body);
  const text = `Local mode reply ${requests.length}`;
  const frame = (delta, finish_reason) => "data: " + JSON.stringify({ id: "mode-fixture", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason }] }) + "\n\n";
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end(frame({ role: "assistant", content: text }, null) + frame({}, "stop") + "data: [DONE]\n\n");
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const providerUrl = `http://127.0.0.1:${server.address().port}/v1`;
let desktop;
async function waitFor(check, label, timeout = 45000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { const value = await check(); if (value) return value; await delay(200); }
  throw new Error(`Timed out: ${label}`);
}
async function launch(binary, hostBinary) {
  return launchPieCodeDesktop({ executable: binary, args: ["--user-data-dir=" + join(scratch, "profile")], env: { ...env, PI_DESKTOP_HOST_BIN: hostBinary } });
}
async function verifyVersion(instance, version, appPath, hostPath) {
  const info = await instance.invoke(IPC.invoke.appGetVersion);
  assert.equal(info.version, version, "desktop version");
  assert.equal(info.hostVersion, version, "Host version");
  assert.equal(info.platform, "linux");
  assert.equal(info.arch, "arm64");
  for (const path of [appPath, hostPath]) {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    console.log(`SHA256 ${hash.digest("hex")} ${path}`);
  }
  console.log(`Verified desktop and Host ${version} on linux arm64`);
}
let success = false;
try {
  const setup = new Host(oldHost, env.PI_DESKTOP_DATA_DIR, { env, quiet: true });
  try {
    await setup.start();
    await setup.call("workspace.set", { path: workspace });
    await setup.call("settings.set", { closeBehavior: "quit", language: "en", defaultPermissionMode: "auto" });
  } finally { await setup.stop(); }
  desktop = await launch(oldApp, oldHost);
  await verifyVersion(desktop, "0.25.0", oldApp, oldHost);
  await desktop.invoke(IPC.invoke.modesWrite, { id: "legacy-review", source: original });
  assert.equal((await desktop.invoke(IPC.invoke.modesRead, "legacy-review")).source, original);
  await desktop.quit(); desktop = null;
  console.log("PASS 0.25.0 created legacy mode in disposable profile");

  desktop = await launch(app, host);
  await verifyVersion(desktop, "0.25.2", app, host);
  const { evaluate, invoke } = desktop;
  assert.equal((await invoke(IPC.invoke.modesRead, "legacy-review")).source, original);
  await waitFor(() => evaluate("Boolean(document.querySelector('[data-nav=settings]')) && !document.querySelector('.startup-splash')"), "settings navigation");
  await evaluate("document.querySelector('[data-surface=startup-guide] button[aria-label=Skip]')?.click()");
  await evaluate("document.querySelector('[data-nav=settings]').click()");
  await waitFor(() => evaluate(`(() => {
    document.querySelector('[data-surface=startup-guide] button[aria-label=Skip]')?.click();
    document.querySelector('[data-surface=announcement] button[aria-label=Close]')?.click();
    return Boolean(document.querySelector('.settings-nav-item'));
  })()`), "settings items", 20000);
  await waitFor(() => evaluate("Boolean([...document.querySelectorAll('.settings-nav-item')].find(e => e.textContent.trim() === 'Modes'))"), "Modes settings");
  await evaluate("[...document.querySelectorAll('.settings-nav-item')].find(e => e.textContent.trim() === 'Modes').click()");
  await waitFor(() => evaluate("Boolean(document.querySelector('.modes-settings-row[data-mode-id=legacy-review]'))"), "legacy mode row");
  await evaluate("document.querySelector('.modes-settings-row[data-mode-id=legacy-review]').click()");
  await waitFor(() => evaluate("document.querySelector('.modes-settings-source')?.value === " + JSON.stringify(original)), "legacy source");
  await evaluate(`(() => { const area = document.querySelector('.modes-settings-source'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(area, ${JSON.stringify(edited)}); area.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await waitFor(() => evaluate("[...document.querySelectorAll('.modes-settings-editor-actions button')].some(e => e.textContent.trim() === 'Save' && !e.disabled)"), "save enabled");
  await evaluate("[...document.querySelectorAll('.modes-settings-editor-actions button')].find(e => e.textContent.trim() === 'Save').click()");
  await waitFor(async () => (await invoke(IPC.invoke.modesRead, "legacy-review")).source === edited, "legacy edit persisted");
  assert.equal(await readFile(join(scratch, ".pi/modes/legacy-review/mode.md"), "utf8"), edited);
  console.log("PASS candidate UI edited and saved legacy mode");

  const { provider } = await invoke(IPC.invoke.providersCreate, { name: "Local test", vendorKey: "custom", baseUrl: providerUrl, authKind: "none", apiStyle: "chat_completions", defaultModelId: "fixture", models: [bindingForCustomModel("fixture")] });
  const { session } = await invoke(IPC.invoke.sessionCreate, { title: "Legacy mode recovery", projectPath: workspace, mode: "legacy-review", providerId: provider.id, modelId: "fixture" });
  await invoke(IPC.invoke.agentPrompt, { sessionId: session.id, content: "First local test." });
  await waitFor(async () => JSON.stringify(await invoke(IPC.invoke.sessionGet, session.id)).includes("Local mode reply 1"), "first response");
  assert.ok(JSON.stringify(requests[0].messages).includes("updated amber guideline"));
  await desktop.quit(); desktop = null;
  console.log("PASS candidate created and ran new custom-mode session against loopback fixture");

  desktop = await launch(app, host);
  const recovered = await desktop.invoke(IPC.invoke.sessionGet, session.id);
  assert.equal(recovered.session.mode, "legacy-review");
  assert.ok(JSON.stringify(recovered).includes("Local mode reply 1"));
  await desktop.invoke(IPC.invoke.agentPrompt, { sessionId: session.id, content: "Second local test." });
  await waitFor(async () => JSON.stringify(await desktop.invoke(IPC.invoke.sessionGet, session.id)).includes("Local mode reply 2"), "second response");
  assert.ok(JSON.stringify(requests[1].messages).includes("updated amber guideline"));
  await desktop.quit(); desktop = null;
  console.log("PASS full desktop restart recovered the new session and ran the same edited mode again");
  success = true;
} finally {
  try {
    if (desktop) await desktop.forceStop();
  } finally {
    server.close();
    if (success) await rm(scratch, { recursive: true, force: true });
    else console.error("Synthetic profile retained:", scratch);
  }
}
