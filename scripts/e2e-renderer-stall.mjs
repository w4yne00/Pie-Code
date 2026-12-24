// Built Electron, real Main/Host/sidecar and an isolated profile. The only
// substitutes are the model endpoint and the native message box response.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { IPC } from "../packages/shared/src/protocol.ts";
import { assertDesktopBuild, resolveElectronBinary } from "./e2e/boot.mjs";
import { Host, resolveHostBinary } from "./e2e/host.mjs";

const { appDir } = assertDesktopBuild();
const electronBinary = process.env.PI_DESKTOP_ELECTRON_BIN || resolveElectronBinary().electronBinary;
const binary = resolveHostBinary();
const scratch = await realpath(await mkdtemp(join(tmpdir(), "pi-renderer-stall-")));
const dataDir = join(scratch, "data");
const workspace = join(scratch, "workspace");
const origin = new Host(binary, dataDir, { quiet: true });
const commands = [
  { command: "printf 'started\\n' >> job-starts.txt; while [ ! -f release-job ]; do sleep 0.1; done; printf 'finished\\n' >> job-finishes.txt", runInBackground: true },
  { command: "printf 'approved\\n' >> approvals.txt" },
];
const requests = [];
let modelFailure;
let stopReceived = false;
const model = createServer(async (req, res) => {
  try {
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
      res.writeHead(404).end();
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body);
    const round = requests.push(request) - 1;
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({
      id: `recovery-${round}`, object: "chat.completion.chunk", created: 1,
      model: "recovery-fixture", choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`);
    if (round < commands.length) {
      const tool = request.tools.find(item => item.function.name === "Bash");
      assert.ok(tool, "the real agent offers Bash");
      send({ role: "assistant", tool_calls: [{
        id: `recovery-bash-${round}`, index: 0, type: "function",
        function: { name: "Bash", arguments: JSON.stringify(commands[round]) },
      }] });
      send({}, "tool_calls");
      res.end("data: [DONE]\n\n");
    } else {
      assert.equal(round, commands.length, "recovery must not replay the turn");
      send({ role: "assistant", content: "Waiting for the recovered Stop action." });
      res.once("close", () => { stopReceived = true; });
    }
  } catch (error) {
    modelFailure = error;
    res.end();
  }
});

async function waitFor(check, description, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (modelFailure) throw modelFailure;
    const result = await check();
    if (result) return result;
    await delay(75);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

async function connectMain(url) {
  const socket = new WebSocket(url);
  await Promise.race([once(socket, "open"), once(socket, "error").then(() => {
    throw new Error("Could not open the Electron Main debugger");
  })]);
  let nextId = 0;
  const pending = new Map();
  socket.addEventListener("message", ({ data }) => {
    const { id, result, error } = JSON.parse(data);
    const answer = pending.get(id);
    if (!answer) return;
    pending.delete(id);
    if (error || result.exceptionDetails) {
      answer.reject(new Error(error?.message || result.exceptionDetails.exception?.description ||
        result.exceptionDetails.text));
    } else {
      answer.resolve(result.result.value);
    }
  });
  socket.addEventListener("close", () => {
    for (const answer of pending.values()) answer.reject(new Error("Electron Main debugger closed"));
    pending.clear();
  });
  return {
    close: () => socket.close(),
    evaluate(fn, input) {
      const id = ++nextId;
      const answer = Promise.withResolvers();
      pending.set(id, answer);
      const argument = input === undefined ? "undefined" : JSON.stringify(input);
      socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params: {
        expression: `globalThis.recoveryFixturePending = Promise.resolve((${fn})(process.getBuiltinModule("module").createRequire(process.execPath)("electron"), ${argument}))`,
        awaitPromise: true, returnByValue: true,
      } }));
      const timeout = setTimeout(() => {
        pending.delete(id);
        answer.reject(new Error(`Electron Main evaluation timed out: ${fn.toString().slice(0, 120)}`));
      }, 8_000);
      return answer.promise.finally(() => clearTimeout(timeout));
    },
  };
}

let app;
let exited;
let main;
try {
  await mkdir(workspace, { recursive: true });
  const browserFiles = [join(workspace, "alpha.html"), join(workspace, "beta.html")];
  await Promise.all(browserFiles.map((file, index) => writeFile(file, `<title>Recovery ${index}</title>`)));
  await new Promise((resolve, reject) => model.once("error", reject).listen(0, "127.0.0.1", resolve));
  let sessions;
  try {
    await origin.start();
    const { provider } = await origin.call("providers.create", {
      name: "Recovery fixture", vendorKey: "custom", type: "openai_compatible",
      protocol: "openai_compatible", baseUrl: `http://127.0.0.1:${model.address().port}/v1`,
      authKind: "none", defaultModelId: "recovery-fixture", apiStyle: "chat_completions",
    });
    await origin.call("settings.set", {
      language: "en", defaultProviderId: provider.id, defaultModelId: "recovery-fixture",
      defaultMode: "agent", defaultPermissionMode: "ask",
    });
    await origin.call("workspace.set", { path: workspace });
    sessions = await Promise.all(["Recovery alpha", "Recovery beta"].map(async title =>
      (await origin.call("session.create", {
        title, projectPath: workspace, mode: "agent", permissionMode: "ask",
        providerId: provider.id, modelId: "recovery-fixture",
      })).session.id));
  } finally {
    await origin.stop();
  }

  const env = { ...process.env, ELECTRON_RENDERER_URL: "", PI_DESKTOP_DATA_DIR: dataDir,
    PI_DESKTOP_HOST_BIN: binary, PI_DESKTOP_MCP_CONTROL: "0", PI_DESKTOP_START_MAXIMIZED: "0" };
  delete env.ELECTRON_RUN_AS_NODE;
  app = spawn(electronBinary, ["--inspect=0", appDir, `--user-data-dir=${join(scratch, "profile")}`],
    { env, stdio: ["ignore", "ignore", "pipe"] });
  exited = once(app, "exit");
  let stderr = "";
  app.stderr.setEncoding("utf8").on("data", chunk => { stderr = (stderr + chunk).slice(-8_000); });
  main = await connectMain(await waitFor(() => {
    if (app.exitCode !== null) throw new Error(`Electron exited (${app.exitCode}): ${stderr}`);
    return stderr.match(/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[\w-]+)/)?.[1];
  }, "the Electron debugger"));
  const windowId = await waitFor(() => main.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().find(item => item.webContents.getURL().endsWith("/out/renderer/index.html"))?.id),
  "the main window");
  const page = (fn, input) => main.evaluate(({ BrowserWindow }, { windowId, source, input }) =>
    BrowserWindow.fromId(windowId).webContents.executeJavaScript(`(${source})(${JSON.stringify(input)})`, true),
  { windowId, source: fn.toString(), input });
  let bootState;
  try {
    await waitFor(async () => {
      bootState = await page(() => ({
        ready: Boolean(document.querySelector(".app-shell:not(.app-shell-boot)")),
        state: document.readyState,
        title: document.title,
        shell: document.querySelector(".app-shell")?.className,
        text: document.body.innerText.slice(0, 300),
      })).catch(error => ({ error: error.message }));
      return bootState.ready;
    }, "desktop shell");
  } catch (error) {
    const log = await readFile(join(dataDir, "logs", "app", "runtime.log"), "utf8").catch(() => "");
    throw new Error(`${error.message}. Boot state ${JSON.stringify(bootState)}. ${log.slice(-2_000)} ${stderr}`, { cause: error });
  }
  const activate = (selector, text) => page(({ selector, text }) => {
    const button = [...document.querySelectorAll(selector)].find(element =>
      element.checkVisibility() && !element.disabled &&
      (text === undefined || element.textContent.trim() === text || element.getAttribute("aria-label") === text));
    if (!button) return false;
    button.click();
    return true;
  }, { selector, text });
  await waitFor(() => activate('[aria-labelledby="startup-guide-title"] button', "Skip"), "startup guide dismissal");
  const select = id => page(id => window.__PI_DESKTOP__.selectSession(id), id);
  const invoke = (channel, input) => page(async ({ channel, input }) => {
    const result = await window.piDesktop.invoke(channel, input);
    if (!result.ok) throw new Error(`${channel}: ${JSON.stringify(result.error)}`);
    return result.data;
  }, { channel, input });
  const composer = ".composer-input[contenteditable=true]";
  const edit = text => page(({ composer, text }) => {
    const editor = [...document.querySelectorAll(composer)].find(element => element.checkVisibility());
    if (!editor) return false;
    editor.focus();
    document.execCommand("selectAll");
    return text ? document.execCommand("insertText", false, text) : document.execCommand("delete");
  }, { composer, text });
  const readDraft = () => page(composer => [...document.querySelectorAll(composer)]
    .find(element => element.checkVisibility())?.textContent, composer);
  const approve = () => activate(".permission-card button", "Allow once");
  for (let index = 0; index < sessions.length; index++) {
    const id = sessions[index];
    await select(id);
    await waitFor(() => edit(`Unsent draft ${index}`), "the Composer");
    await invoke(IPC.invoke.browserNavigate, { sessionId: id, url: pathToFileURL(browserFiles[index]).href });
  }
  await select(sessions[0]);
  const prompt = "Run the two fixture operations.";
  await waitFor(() => edit(prompt), "the prompt");
  await main.evaluate(({ BrowserWindow }, id) => {
    const contents = BrowserWindow.fromId(id).webContents;
    contents.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
    contents.sendInputEvent({ type: "keyUp", keyCode: "Enter" });
  }, windowId);
  await waitFor(approve, "the first approval");
  await waitFor(() => requests.length === 2, "second Bash request");
  await waitFor(() => page(() => [...document.querySelectorAll(".permission-card button")]
    .some(button => button.checkVisibility() && button.textContent.trim() === "Allow once")), "the second approval");
  await waitFor(() => edit("Unsent draft after sending"), "the new draft");
  const getTurn = async () => (await invoke(IPC.invoke.agentGetStatus, sessions[0])).status.currentTurnId;
  const turn = await getTurn();
  assert.ok(turn);
  assert.equal(await readFile(join(workspace, "job-starts.txt"), "utf8"), "started\n");
  const browserPages = () => Promise.all(sessions.map(id =>
    invoke(IPC.invoke.browserGetPages, { sessionId: id })));
  const before = await browserPages();
  assert.deepEqual(before.map(pages => pages.map(item => item.url)), browserFiles.map(file => [pathToFileURL(file).href]));

  await main.evaluate(({ BrowserWindow, dialog }, id) => {
    const win = BrowserWindow.fromId(id);
    const original = dialog.showMessageBox;
    let prompts = 0;
    dialog.showMessageBox = async (parent, options) => {
      if (parent !== win || options.message !== "Pie Code isn't responding") {
        return original(parent, options);
      }
      if (options.defaultId !== 0 || options.buttons[0] !== "Keep waiting") {
        throw new Error("Waiting must be the default recovery choice");
      }
      return { response: prompts++ === 0 ? 1 : 0 };
    };
  }, windowId);

  const diagnostics = join(dataDir, "logs", "app", "diagnostics.log");
  const recoveryEvents = async () => (await readFile(diagnostics, "utf8").catch(() => "")).trim()
    .split("\n").filter(Boolean).map(line => JSON.parse(line).event);
  const windowStates = new Set();
  const sampleWindow = () => main.evaluate(({ app, BrowserWindow }, id) => {
    const win = BrowserWindow.fromId(id);
    const contents = win.webContents;
    const pid = contents.getOSProcessId();
    return {
      focused: win.isFocused(), enabled: win.isEnabled(), visible: win.isVisible(),
      minimized: win.isMinimized(), focusable: win.isFocusable(), modal: Boolean(win.getChildWindows().length),
      loading: contents.isLoadingMainFrame(), devtools: contents.isDevToolsOpened(),
      pid, cpu: Math.round(app.getAppMetrics().find(metric => metric.pid === pid)?.cpu.percentCPUUsage ?? 0),
    };
  }, windowId);
  let sampleAt = 0;
  try {
    await waitFor(async () => {
      const state = await sampleWindow();
      windowStates.add(JSON.stringify(state));
      if (state.focused && state.enabled && state.visible && !state.minimized) return true;
      await main.evaluate(({ app, BrowserWindow }, id) => {
        const win = BrowserWindow.fromId(id);
        if (win.isMinimized()) win.restore();
        if (!win.isVisible()) win.show();
        if (process.platform === "darwin") app.focus({ steal: true });
        win.focus();
      }, windowId);
      return false;
    }, "a foreground window eligible for automatic recovery", 5_000);
    await page(() => {
      window.recoveryFixtureDocument = true;
      setTimeout(() => { while (true) {} }, 500);
    });
    await waitFor(async () => {
      if (Date.now() >= sampleAt) {
        sampleAt = Date.now() + 1_000;
        windowStates.add(JSON.stringify(await sampleWindow()));
      }
      return (await recoveryEvents()).includes("renderer.stall.recovery");
    }, "confirmed automatic recovery", 25_000);
  } catch (error) {
    throw new Error(`${error.message}. Diagnostic events: ${(await recoveryEvents()).join(", ")}. Window states: ${[...windowStates].join(", ")}`, { cause: error });
  }
  await waitFor(async () => (await recoveryEvents()).includes("renderer.process.gone"), "the old renderer to exit");
  await waitFor(() => page(() => !window.recoveryFixtureDocument &&
    Boolean(document.querySelector(".app-shell:not(.app-shell-boot)"))).catch(() => false), "the recovered desktop shell");
  await select(sessions[1]);
  await waitFor(async () => await readDraft() === "Unsent draft 1", "the second session's draft");
  await select(sessions[0]);
  await waitFor(async () => await readDraft() === "Unsent draft after sending", "the running session's draft");
  assert.equal(await getTurn(), turn);
  assert.deepEqual((await browserPages()).map(pages => pages.map(item => [item.tabId, item.url])),
    before.map(pages => pages.map(item => [item.tabId, item.url])));
  await assert.rejects(readFile(join(workspace, "job-finishes.txt")), { code: "ENOENT" });
  await writeFile(join(workspace, "release-job"), "");
  await waitFor(() => readFile(join(workspace, "job-finishes.txt"), "utf8").catch(() => ""), "the original Bash job to finish");
  await waitFor(approve, "approval from the recovered interface");
  await waitFor(() => page(() => document.body.innerText.includes("Waiting for the recovered Stop action.")),
    "the original turn to continue");
  assert.equal(await getTurn(), turn);
  // The composer uses the same slot for Send and Stop. Clear this fixture's
  // draft after asserting recovery so the ordinary Stop button is available.
  await waitFor(() => edit(""), "clearing the fixture draft");
  await waitFor(() => activate(".composer-toolbar .stop-btn"), "the restored Stop action");
  await waitFor(() => stopReceived, "Stop to cancel the model stream");
  const saved = await invoke(IPC.invoke.sessionGet, { id: sessions[0] });
  assert.equal(saved.session.messages.filter(row => row.role === "user" && row.content === prompt).length, 1);
  assert.equal(await readFile(join(workspace, "approvals.txt"), "utf8"), "approved\n");
  assert.equal(await readFile(join(workspace, "job-starts.txt"), "utf8"), "started\n");
  assert.equal(await readFile(join(workspace, "job-finishes.txt"), "utf8"), "finished\n");
  assert.equal(requests.length, 3);
  assert.equal((await recoveryEvents()).filter(event => event === "renderer.stall.recovery").length, 1);
  if (modelFailure) throw modelFailure;
  console.log("PASS renderer recovery: original turn, approval, Stop, Bash job, drafts and browser pages");
} finally {
  try {
    try {
      if (main) await main.evaluate(({ app }) => { setImmediate(() => app.exit(0)); });
      else app?.kill("SIGKILL");
    } catch {
      app?.kill("SIGKILL");
    } finally {
      main?.close();
    }
    if (exited) await exited.catch(() => undefined);
  } finally {
    model.closeAllConnections();
    await new Promise(resolve => model.close(resolve));
    await rm(scratch, { recursive: true, force: true });
  }
}
