import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { resolveElectronBinary } from "../../../scripts/e2e/boot.mjs";
import { bundleRendererFixture } from "./helpers/renderer-fixture.mjs";

const source = "  " + "Sample text ".repeat(18) + "A".repeat(240);
const fixture = `
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { catalogs } from "@pi-desktop/i18n";
import { IPC } from "@pi-desktop/shared";
import { Markdown } from "./components/Markdown";
import { FilesTab } from "./components/workpanel/FilesTab";
import { useAppStore } from "./stores/app-store";

const path = "/fixture/sample.txt";
const lines = ["Start", ${JSON.stringify(source)}, "End"];
window.piDesktop = { platform: "darwin", on: () => () => {}, invoke: async (channel, args) => {
  if (channel === IPC.invoke.fsResolveRef && args.ref === path) {
    return { ok: true, data: { match: { root: "external", absolutePath: path } } };
  }
  if (channel === IPC.invoke.fsRead && args.path === path) {
    const content = lines.join("\\n");
    return { ok: true, data: { kind: "text", content, size: content.length } };
  }
  return { ok: false, error: { code: "INTERNAL", message: "Unexpected fixture request: " + channel } };
} };
useAppStore.setState({ activeSessionId: "preview-test", sessions: [], pluginViews: [] });
const i18n = createInstance();
await i18n.init({ lng: "en", resources: { en: { translation: catalogs.en } } });
createRoot(document.getElementById("root")).render(<I18nextProvider i18n={i18n}>
  <div id="chat"><Markdown source={"Open \`" + path + ":2\`"} /></div>
  <aside style={{ display: "flex", flexDirection: "column", width: 264, height: 180 }}><FilesTab /></aside>
</I18nextProvider>);
`;

test("a chat file reference opens a wrapped read-only preview at the requested line", {
  skip: process.platform === "linux" && !process.env.DISPLAY && "Electron requires a display",
  timeout: 30_000,
}, async (t) => {
  const temp = await mkdtemp(join(process.env.PI_SCRATCH_DIR ?? tmpdir(), "pi-file-preview-wrap-"));
  t.after(() => rm(temp, { recursive: true, force: true, maxRetries: 5 }));
  const styles = await Promise.all(["tokens", "base", "work-panel"].map(name =>
    readFile(new URL(`../src/styles/${name}.css`, import.meta.url), "utf8")));
  await writeFile(join(temp, "fixture.css"), styles.join("\n"));
  await bundleRendererFixture(fixture, join(temp, "fixture.js"));
  await writeFile(join(temp, "index.html"), `<!doctype html><meta charset="utf-8">
    <link rel="stylesheet" href="fixture.css"><div id="root"></div><script type="module" src="fixture.js"></script>`);
  await writeFile(join(temp, "main.cjs"), `
const { app, BrowserWindow } = require("electron");
const { join } = require("node:path");
app.setPath("userData", join(__dirname, "profile"));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  await win.loadFile(join(__dirname, "index.html"));
  const result = await win.webContents.executeJavaScript(\`(async () => {
    const until = async (read, message) => {
      const deadline = performance.now() + 4000;
      for (let value; !(value = read()); ) {
        if (performance.now() > deadline) throw Error(message + ": " + document.body.innerText);
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      return read();
    };
    const link = await until(() => document.querySelector("#chat button"), "No chat file reference");
    const scrollIntoView = Element.prototype.scrollIntoView;
    let target;
    Element.prototype.scrollIntoView = function (...args) {
      if (this.matches(".file-viewer-line")) target = this.dataset.line;
      return scrollIntoView.apply(this, args);
    };
    link.click();
    await until(() => target, "Preview did not scroll to a source line");
    const body = document.querySelector(".file-viewer-body");
    const lines = [...body.querySelectorAll(".file-viewer-line")];
    const text = lines[1].firstChild;
    const visualRows = (start, end) => {
      const range = document.createRange();
      range.setStart(text, start);
      range.setEnd(text, end);
      return range.getClientRects().length;
    };
    const tokenStart = text.length - 240;
    return {
      target, lines: lines.map(line => [line.dataset.line, line.textContent]),
      horizontalOverflow: body.scrollWidth - body.clientWidth,
      sentenceRows: visualRows(0, tokenStart),
      tokenRows: visualRows(tokenStart, text.length),
    };
  })()\`);
  console.log(JSON.stringify(result));
  app.exit(0);
}).catch((error) => { console.error(error); app.exit(1); });
`);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const { stdout } = await promisify(execFile)(resolveElectronBinary().electronBinary, [join(temp, "main.cjs")], {
    env, timeout: 20_000,
  });
  const result = JSON.parse(stdout);
  assert.equal(result.target, "2");
  assert.deepEqual(result.lines, [["1", "Start"], ["2", source], ["3", "End"]]);
  assert.ok(result.horizontalOverflow <= 1, "Preview fits the narrow Work panel");
  assert.ok(result.sentenceRows > 1, "The indented sentence wraps");
  assert.ok(result.tokenRows > 1, "The unbroken token wraps");
});
