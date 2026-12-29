import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { app, BrowserWindow } from "electron";
import { BrowserHost } from "../../apps/desktop/electron/main/browser-host";
import { BrowserPane } from "../../apps/desktop/electron/main/browser-view";

const output = process.env.BROWSER_PROBE_DIR;
assert(output);
app.setPath("userData", join(output, "profile"));
app.dock?.hide();
app.commandLine.appendSwitch("no-proxy-server");
app.commandLine.appendSwitch("disable-background-networking");

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}

async function probe() {
  const plugin = "apps/desktop/resources/plugins/pi.browser";
  const manifest = JSON.parse(readFileSync(join(plugin, "manifest.json"), "utf8"));
  assert.equal(manifest.id, "pi.browser");
  assert.equal(manifest.version, "1.0.0");
  const html = readFileSync(join(plugin, "views/browser.html"), "utf8");
  const blockedRequests = [];
  const blockedServer = createServer((request, response) => {
    blockedRequests.push(request.url);
    response.end("unapproved");
  });
  const blocked = await listen(blockedServer);
  const loginServer = createServer((_request, response) => response.end("<title>Login</title>"));
  const login = await listen(loginServer);
  const server = createServer((request, response) => {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(`<title>Orders</title>
      <button id="target" onclick="this.textContent='已点击'">工单 ${request.url === "/a" ? "A" : "B"}</button>
      <button id="denied" onclick="window.open('${blocked}/login','_blank','popup')">Denied</button>
      <button id="login" onclick="window.open('${login}/login','_blank','popup')">Login</button>
      <a id="outside" href="${blocked}/outside">Outside</a>
      <a id="inside" href="${login}/inside">Inside</a>`);
  });
  const origin = await listen(server);
  process.env.PI_CODE_BROWSER_ALLOWED_ORIGINS = [origin, login].join(",");
  const chrome = new BrowserWindow({ show: false, skipTaskbar: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const handoffs = [];
  const panes = [];
  const host = new BrowserHost({
    createPane(state, open) {
      const pane = new BrowserPane(state, open);
      panes.push(pane);
      return pane;
    },
    onOpenUrl: (url, sessionId) => handoffs.push({ url, sessionId }),
    isPluginLoaded: id => id === manifest.id,
    getFileRoots: async () => [],
    onState: () => {},
  });
  try {
    host.setWindow(chrome);
    host.setChromeSession("A", "one");
    const state = await host.navigate({ url: origin + "/a" }, "A");
    assert.equal(state?.url, origin + "/a");
    // Run the bundled chrome with its appearance and current page supplied at the plugin boundary.
    const bridge = `<script>window.calls = []; window.pluginBridge = {
      on() {}, async invoke(method, payload) {
        window.calls.push({method, payload});
        if (method === "browser.getState") return ${JSON.stringify(state)};
        if (method === "app.getAppearance") return {locale:"zh-CN"};
      }
    }</script>`;
    await chrome.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html.replace("<head>", "<head>" + bridge)));
    const read = expression => chrome.webContents.executeJavaScript(expression);
    assert.equal(await read("document.querySelector('#url').value"), state.url);
    const picker = await read(`Array.from(document.querySelectorAll("button, [role=button]")).some(button =>
      button.id === "pick" || [button.title, button.getAttribute("aria-label"), button.textContent]
        .some(label => /^(select an element|选择页面元素)$/i.test(label?.trim())))`);
    const target = await host.evaluate("document.querySelector('#target').textContent", "A");
    assert.equal(target, "工单 A");
    const guest = panes[0].getWebContents();
    const click = id => guest.executeJavaScript(`document.getElementById("${id}").click()`, true);
    const selectedText = await guest.executeJavaScript(`(() => {
      const selection = window.getSelection();
      selection.selectAllChildren(document.getElementById("target"));
      return selection.toString();
    })()`);
    assert.equal(selectedText, target);
    await click("target");
    assert.equal(await host.evaluate("document.querySelector('#target').textContent", "A"), "已点击");
    const calls = await read("window.calls");
    const methods = [...new Set(calls.map(call => call.method))].sort();
    assert(methods.includes("browser.getState"));
    assert(!JSON.stringify(calls).includes(target));
    const result = { version: manifest.version, electron: process.versions.electron,
      platform: process.platform, arch: process.arch, selectedText, picker, methods, attachment: "untested" };
    if (process.env.BROWSER_REQUIRE_PICKER === "1") {
      writeFileSync(join(output, "result.json"), JSON.stringify(result, null, 2));
      assert(picker, "Browser has no Select an element button");
      console.log("BROWSER_INTRANET_OK (entry only)");
      return;
    }
    assert(!picker, "Picker detected: replace deferral with attachment and send qualification");
    assert(!methods.includes("browser.pickElement"), "Picker invoked: requalify element delivery");

    const children = [];
    guest.on("did-create-window", child => children.push(child.id));
    await click("denied");
    await click("login");
    assert.deepEqual(handoffs, [{ url: login + "/login", sessionId: "A" }]);
    assert.deepEqual(children, []);
    assert.equal(guest.getURL(), state.url);

    host.setChromeSession("B", "two");
    await host.navigate({ url: origin + "/b" }, "B");
    const text = session => host.evaluate("document.querySelector('#target').textContent", session);
    assert.equal(await text("B"), "工单 B");
    assert.equal(await text("A"), "已点击");
    host.setChromeSession("A", "one");
    const denied = once(guest, "will-navigate");
    await click("outside");
    const [event, url] = await denied;
    assert.equal(url, blocked + "/outside");
    assert(event.defaultPrevented);
    assert.equal(guest.getURL(), state.url);
    const loaded = once(guest, "did-finish-load");
    await click("inside");
    await loaded;
    assert.equal(guest.getURL(), login + "/inside");
    assert.equal(await host.evaluate("document.title", "A"), "Login");
    assert.deepEqual(blockedRequests, []);

    const destroyed = once(guest, "destroyed");
    host.closeTab("A", "one");
    await destroyed;
    await assert.rejects(host.snapshot("A", "one"), { code: "UNAVAILABLE" });
    await assert.rejects(host.snapshot("A"), { code: "UNAVAILABLE" });
    assert.equal(await text("B"), "工单 B");
    Object.assign(result, { decision: "defer", handoffs, children, blockedRequests,
      navigation: "approved only", closedA: guest.isDestroyed(), retainedB: await text("B") });
    writeFileSync(join(output, "result.json"), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
    console.log("BROWSER_INTRANET_OK");
  } finally {
    host.dispose();
    chrome.destroy();
    for (const fixture of [server, loginServer, blockedServer]) fixture.close();
  }
}
app.whenReady().then(probe).then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
});
