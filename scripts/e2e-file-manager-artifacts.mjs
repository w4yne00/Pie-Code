#!/usr/bin/env node
/** Exercise the shipped view and plugin. The fixture supplies only the external host API. */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const qa = createRequire(join(process.env.PI_FILE_MANAGER_QA_DIR || root, "package.json"));
const { _electron } = qa("playwright");
const plugin = join(root, "apps/desktop/resources/plugins/pi.file-manager");

// Minimal compressed OOXML parts with real ZIP offsets, lengths and checksums.
function archive(parts) {
  const local = [], central = [];
  let offset = 0;
  for (const [name, xml] of Object.entries(parts)) {
    const bytes = Buffer.from(xml), data = deflateRawSync(bytes);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(8, 8);
    header.writeUInt32LE(crc32(bytes), 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(bytes.length, 22);
    header.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    header.copy(entry, 6, 4);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, Buffer.from(name));
    local.push(header, Buffer.from(name), data);
    offset += header.length + name.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

const preload = String.raw`
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("pluginBridge", {
  invoke: (channel, input) => ipcRenderer.invoke("bridge", channel, input),
  on: () => () => {},
});
`;
const fixture = String.raw`
const { app, BrowserWindow, ipcMain, session } = require("electron");
const fs = require("node:fs/promises");
const { join } = require("node:path");
app.setPath("userData", join(__dirname, "profile"));
const project = { path: join(__dirname, "project"), name: "fixture" };
global.pi = {
  workspace: { get: async () => project },
  plugin: { getDataPath: async () => null, getSettings: async () => ({}), setSettings: async () => {} },
};
global.scenario = "legacy";
global.requests = [];
global.remote = [];
const plugin = require(join(process.env.PLUGIN, "main.js"));
app.whenReady().then(async () => {
  await plugin.onLoad();
  session.defaultSession.webRequest.onBeforeRequest((details, done) => {
    const remote = /^https?:/i.test(details.url);
    if (remote) global.remote.push(details.url);
    done({ cancel: remote });
  });
  const window = new BrowserWindow({ width: 1200, height: 800, webPreferences: {
    preload: join(__dirname, "preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false,
  } });
  const items = ["2.docx", "2.xlsx", "2.pdf", "1.docx", "1.xlsx", "1.pdf"].map((versionId, index) => ({
    versionId, revision: 6 - index, turnNumber: Number(versionId[0]), source: "native", outcome: "completed",
    path: join(project.path, "report." + versionId.split(".")[1]), createdAt: index, size: 500, unavailable: null,
  }));
  ipcMain.handle("bridge", async (_, channel, input) => {
    if (channel === "app.getAppearance") return { base: "light", locale: global.locale || "en" };
    if (channel === "session.getActive") return { sessionId: "fixture" };
    if (channel.startsWith("session.artifacts.")) {
      const operation = channel.split(".").pop();
      global.requests.push([operation, input.expectedSessionId, input.versionId]);
      if (input.expectedSessionId !== "fixture") throw new Error("STALE_SESSION");
      if (global.scenario === operation) {
        const permission = operation === "list" ? "read" : "preview";
        throw Object.assign(new Error("missing permission: session.artifacts." + permission), { code: "PERMISSION_DENIED" });
      }
      if (operation === "list") {
        if (global.scenario === "oldBridge") return { ok: false, code: "UNSUPPORTED" };
        if (global.scenario === "unsupported") throw new Error("Session artifact request rejected: UNSUPPORTED");
        if (global.scenario === "legacy" || global.scenario === "empty") {
          return { eligible: global.scenario !== "legacy", items: [], turnCount: 0, nextBeforeRevision: null };
        }
        // An older host can return a valid page without the eligibility field.
        return { items, turnCount: 2, nextBeforeRevision: null };
      }
      if (!items.some(item => item.versionId === input.versionId)) throw new Error("UNKNOWN_VERSION");
      const bytes = await fs.readFile(join(__dirname, input.versionId));
      if (operation === "preview") return { base64: bytes.toString("base64") };
      if (operation === "saveAs") {
        await fs.writeFile(join(__dirname, "saved-" + input.versionId), bytes, { flag: "wx" });
        return { saved: true };
      }
    }
    return plugin.onPanelInvoke(channel, input, project);
  });
  await window.loadFile(join(process.env.PLUGIN, "views/index.html"));
});
`;

const temp = await mkdtemp(join(tmpdir(), "pie-artifacts-"));
let app;
try {
  const project = join(temp, "project");
  await mkdir(project);
  await writeFile(join(project, "visible.txt"), "basic browsing");
  await writeFile(join(temp, "main.cjs"), fixture);
  await writeFile(join(temp, "preload.cjs"), preload);
  for (const turn of [1, 2]) {
    const text = "交付 " + turn;
    await writeFile(join(temp, turn + ".docx"), archive({
      "word/document.xml": "<w:document><w:body><w:p><w:r><w:t>" + text + "</w:t></w:r></w:p></w:body></w:document>",
    }));
    await writeFile(join(temp, turn + ".xlsx"), archive({
      "xl/workbook.xml": '<workbook><sheets><sheet name="Data" sheetId="1"/></sheets></workbook>',
      "xl/worksheets/sheet1.xml": '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>' + text + "</t></is></c></row></sheetData></worksheet>",
    }));
  }
  app = await _electron.launch({ executablePath: process.env.PI_ELECTRON_BINARY || qa("electron"),
    args: [join(temp, "main.cjs")], env: { ...process.env, PLUGIN: plugin } });
  const page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  for (const turn of [1, 2]) {
    const pdf = await app.evaluate(async ({ BrowserWindow }, turn) => {
      const preview = new BrowserWindow({ show: false });
      try {
        await preview.loadURL("data:text/html,<h1>Retained turn " + turn + "</h1>");
        return (await preview.webContents.printToPDF({})).toString("base64");
      } finally {
        preview.destroy();
      }
    }, turn);
    await writeFile(join(temp, turn + ".pdf"), Buffer.from(pdf, "base64"));
  }
  const tab = name => page.getByRole("tab", { name, exact: true }).click();
  const scenario = value => app.evaluate((_, next) => { global.scenario = next; }, value);
  for (const [state, message] of [
    ["legacy", /older conversation.*Start a new conversation/],
    ["empty", /No artifacts yet/],
    ["unsupported", /version of Pie Code does not support session artifacts/],
    ["list", /Permission to list artifacts was denied.*won’t ask again.*Quit and restart Pie Code/],
    ["preview", /Permission to preview artifacts was denied.*won’t ask again.*Quit and restart Pie Code/],
  ]) {
    await scenario(state);
    await tab("Session artifacts");
    await page.locator(".fm-content").getByText(message).waitFor();
    if (state === "preview") {
      await page.locator(".art-tree-file").filter({ hasText: "report.xlsx" }).click();
      await page.locator(".fm-content").getByText(message).waitFor();
    }
    await tab("Explorer");
    await page.locator('[data-path="visible.txt"]').click();
    await page.locator(".cm-content").getByText("basic browsing").waitFor();
  }
  await scenario("compatible");
  await tab("Session artifacts");
  await tab("Turns");
  await page.getByText("Turn 1", { exact: true }).first().waitFor();
  await tab("Files");
  for (const ext of ["docx", "xlsx", "pdf"]) {
    await page.locator(".art-tree-file").filter({ hasText: "report." + ext }).click();
    const select = page.getByRole("combobox", { name: "Saved versions" });
    await select.selectOption("1." + ext);
    const stage = page.locator(".art-preview-stage");
    if (ext === "pdf") await stage.locator(".pdf-document .page canvas").first().waitFor();
    else await stage.getByText("交付 1", { exact: true }).first().waitFor();
    await page.getByRole("button", { name: "Save as…" }).click();
    await page.getByText("Copy saved.").waitFor();
    assert.deepEqual(await readFile(join(temp, "saved-1." + ext)), await readFile(join(temp, "1." + ext)));
  }
  await app.evaluate(() => { global.locale = "zh-CN"; });
  await page.reload();
  for (const [state, message] of [
    ["legacy", /旧会话不保留文件版本.*新建会话/],
    ["oldBridge", /当前版本的 Pie Code 不支持会话产物/],
    ["list", /已拒绝读取会话产物列表.*本次加载期间不会再次询问.*退出并重新启动 Pie Code/],
    ["preview", /已拒绝预览会话产物.*本次加载期间不会再次询问.*退出并重新启动 Pie Code/],
  ]) {
    await scenario(state);
    await tab("会话产物");
    await page.locator(".fm-content").getByText(message).waitFor();
    await tab("资源管理器");
  }
  const report = await app.evaluate(() => ({ requests: global.requests, remote: global.remote }));
  assert.deepEqual(report.remote, []);
  assert.deepEqual(errors, []);
  assert.ok(report.requests.every(([, session]) => session === "fixture"));
  assert.deepEqual(report.requests.filter(([action]) => action === "saveAs").map(([, , id]) => id), ["1.docx", "1.xlsx", "1.pdf"]);
  console.log("File Manager artifact preview, Save As, permission denial and offline browsing passed.");
} finally {
  await app?.close();
  await rm(temp, { recursive: true, force: true });
}
