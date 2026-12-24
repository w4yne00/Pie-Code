/**
 * Malformed Markdown stays local to its own message: CLI placeholders render
 * literally, a parser failure shows the inert source beside healthy messages,
 * and the next source change restores rich formatting.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { repositoryRoot, resolveElectronBinary } from "../../../scripts/e2e/boot.mjs";

const root = repositoryRoot();
const { build } = createRequire(join(root, "packages/agent-runtime/package.json"))("esbuild");

const fixture = `
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { catalogs } from "@pi-desktop/i18n";
import { Markdown } from "./components/Markdown";
import { useAppStore } from "./stores/app-store";

window.piDesktop = { platform: "darwin", on: () => () => {}, invoke: async () => ({ ok: true, data: null }) };
useAppStore.setState({ activeSessionId: null, sessions: [] });
const i18n = createInstance();
await i18n.init({ lng: "en", resources: { en: { translation: catalogs.en } } });
const view = createRoot(document.getElementById("root"));
function App({ source }) {
  return <div id="transcript">
    <div id="healthy"><strong>Healthy sibling</strong></div>
    <div id="subject"><Markdown source={source} /></div>
  </div>;
}
const render = (source) => flushSync(() => view.render(<I18nextProvider i18n={i18n}><App source={source} /></I18nextProvider>));
render("");
window.fx = {
  i18n,
  show: render,
  subject: () => document.getElementById("subject"),
  healthy: () => document.getElementById("healthy")?.querySelector("strong")?.textContent ?? null,
  fallback: () => {
    const element = document.querySelector("#subject .markdown-plain-fallback");
    if (!element) return null;
    return {
      notice: element.querySelector('[role="status"]')?.textContent ?? null,
      source: element.querySelector("pre")?.textContent ?? null,
      start: element.dataset.sourceStart,
      end: element.dataset.sourceEnd,
    };
  },
  command: () => document.querySelector("#subject")?.textContent ?? "",
  inputs: () => [...document.querySelectorAll("#subject input")].map((input) => ({
    type: input.getAttribute("type"),
    disabled: input.disabled,
    checked: input.checked,
  })),
  media: () => ({
    forbidden: Boolean(document.querySelector("#subject video, #subject audio, #subject img, #subject source, #subject script")),
    text: document.querySelector("#subject")?.textContent ?? "",
  }),
  recovered: () => document.querySelector("#subject strong")?.textContent ?? null,
};
`;

const runner = `
const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const { join } = require("node:path");
app.setPath("userData", join(__dirname, "profile"));
const watchdog = setTimeout(() => { console.error("watchdog expired"); app.exit(1); }, 60_000);
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1000, height: 800, webPreferences: { backgroundThrottling: false } });
  const evaluate = (source) => win.webContents.executeJavaScript(source, true);
  const wait = async (source) => {
    const deadline = Date.now() + 10_000;
    while (!await evaluate(source)) {
      if (Date.now() > deadline) throw Error("Timed out: " + source + "\\n" + await evaluate("document.body.innerText"));
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  await win.loadFile(join(__dirname, "index.html"));
  await wait("Boolean(window.fx)");

  const command = "node scripts/pi-ui-demo.mjs <input.json> <output-directory> [--html-only] [--browser <path>]";
  const report = ["<summary>Done</summary>", "<changes>", "\`" + command + "\`", "</changes>", "", "- [x] Verified", "- [ ] Publish"].join("\\n");
  await evaluate("window.fx.show(" + JSON.stringify(report) + ")");
  assert.ok((await evaluate("window.fx.command()")).includes(command), "The command keeps its placeholder arguments");
  const inputs = await evaluate("window.fx.inputs()");
  assert.equal(inputs.length, 2, "Only the real task renders checkboxes");
  assert.deepEqual(inputs.map((input) => input.type), ["checkbox", "checkbox"]);
  assert.deepEqual(inputs.map((input) => input.disabled), [true, true]);
  assert.deepEqual(inputs.map((input) => input.checked), [true, false]);
  assert.equal(await evaluate("window.fx.healthy()"), "Healthy sibling");

  const deep = "<changes>\\n" + "<b>".repeat(10_000) + "still readable";
  await evaluate("window.fx.show(" + JSON.stringify(deep) + ")");
  await wait("Boolean(window.fx.fallback())");
  const fallback = await evaluate("window.fx.fallback()");
  assert.equal(fallback.notice, await evaluate("window.fx.i18n.t('chat.markdownRenderFailed')"));
  assert.equal(fallback.source, deep, "The fallback shows the complete original source as inert text");
  assert.equal(fallback.start, "0");
  assert.equal(fallback.end, String(deep.length));
  assert.equal(await evaluate("window.fx.healthy()"), "Healthy sibling", "Healthy neighbouring content survives the failure");

  await evaluate("window.fx.show('**Recovered**')");
  await wait("window.fx.recovered() === 'Recovered'");
  assert.equal(await evaluate("window.fx.fallback()"), null, "Rich rendering returns after the source changes");

  const media = "<changes>\\n<video.mp4> video tail <audio#file> audio tail <img.jpg> image tail <source.wav> source tail\\n</changes>";
  await evaluate("window.fx.show(" + JSON.stringify(media) + ")");
  const result = await evaluate("window.fx.media()");
  assert.equal(result.forbidden, false, "Suppressed media never activates embedded content");
  for (const tail of ["video tail", "audio tail", "image tail", "source tail"]) {
    assert.ok(result.text.includes(tail), "Suppressed media kept its following text: " + tail);
  }
  assert.ok(result.text.includes("<video.mp4>"), "Placeholder names stay readable");

  console.log("PASS markdown render isolation");
  clearTimeout(watchdog);
  app.exit(0);
}).catch((error) => { clearTimeout(watchdog); console.error(error); app.exit(1); });
`;

test("malformed Markdown stays local and recovers on the next source", {
  timeout: 90_000,
  skip: process.platform === "linux" && !process.env.DISPLAY ? "Electron requires a display" : false,
}, async () => {
  const temp = await mkdtemp(join(process.env.PI_SCRATCH_DIR ?? tmpdir(), "pi-markdown-isolation-"));
  try {
    await build({
      stdin: { contents: fixture, resolveDir: join(root, "apps/desktop/src"), loader: "tsx" },
      bundle: true, jsx: "automatic", format: "esm", outfile: join(temp, "fixture.js"),
      define: { "process.env.NODE_ENV": '"production"', "import.meta.env": '{"DEV":false,"MODE":"production"}' },
      loader: { ".css": "empty", ".woff": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "dataurl" },
      alias: {
        "@pi-desktop/i18n": join(root, "packages/i18n/src"),
        "@pi-desktop/shared": join(root, "packages/shared/src"),
        react: join(root, "apps/desktop/node_modules/react"),
        "react-dom": join(root, "apps/desktop/node_modules/react-dom"),
      },
      nodePaths: [join(root, "apps/desktop/node_modules")],
    });
    await writeFile(join(temp, "index.html"), '<!doctype html><meta charset="utf-8"><title>Markdown render isolation</title><div id="root"></div><script type="module" src="fixture.js"></script>');
    await writeFile(join(temp, "main.cjs"), runner);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const result = await promisify(execFile)(resolveElectronBinary(root).electronBinary, [join(temp, "main.cjs")], {
      env, timeout: 75_000,
    }).catch((error) => error);
    assert.match(result.stdout ?? "", /PASS markdown render isolation/, `${result.stdout ?? ""}\n${result.stderr ?? ""}`);
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 5 });
  }
});
