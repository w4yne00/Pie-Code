/**
 * Transcript images open the zoom viewer: the inline images of one assistant
 * message, and the image attachments of one user message, each form one
 * gallery. The real transcript rows render in Electron; only the preload IPC
 * bridge and the remote image host are faked, at their process edges.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { promisify } from "node:util";
import { crc32, deflateSync } from "node:zlib";
import { repositoryRoot, resolveElectronBinary } from "../../../scripts/e2e/boot.mjs";
import { bundleRendererFixture } from "./helpers/renderer-fixture.mjs";

const root = repositoryRoot();
const fileReader = pathToFileURL(join(root, "packages/host-runtime/src/workspace-files.ts")).href;

function pngBase64(width, height) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body) >>> 0, body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const row = Buffer.alloc(1 + width * 3, 160);
  row[0] = 0;
  const pixels = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}

const PNG_BASE64 = pngBase64(500, 500);
const SECOND_PNG_BASE64 = pngBase64(2, 1);

const fixture = `
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { IPC } from "@pi-desktop/shared";
import { catalogs } from "@pi-desktop/i18n";
import { AssistantTurn } from "./features/chat/transcript/AssistantTurn";
import { MessageRow } from "./features/chat/transcript/MessageRow";
import { TranscriptDisclosureProvider } from "./features/chat/transcript/disclosure";
import { SlotSessionProvider } from "./plugins/renderer-slots/use-slots";
import { buildTranscriptEntries } from "./lib/assistant-turns";
import { useAppStore } from "./stores/app-store";

const PNG = "data:image/png;base64,${PNG_BASE64}";
const secondGeneratedPng = "data:image/png;base64,${SECOND_PNG_BASE64}";
const sessionId = "fixture";
const message = (id, role, content, extra = {}) => ({
  id, role, content, status: "complete", createdAt: "2026-12-02T00:00:00.000Z", ...extra,
});
const user = message("user", "user", "Compare these screenshots", { attachments: [
  { kind: "image", name: "before.png", ref: "attachments/" + "a".repeat(64), mimeType: "image/png" },
  { kind: "image", name: "after.png", ref: "attachments/" + "b".repeat(64), mimeType: "image/png" },
] });
const generated = message("generate", "tool", "", {
  toolName: "GenerateImages", toolCallId: "generate", toolStatus: "success",
  toolResult: { details: { kind: "generated-images", results: [
    { status: "succeeded", path: "/fixture/generated/one.png", mimeType: "image/png" },
    { status: "succeeded", path: "/fixture/generated/two.png", mimeType: "image/png" },
  ] } },
});
const answer = message("answer", "assistant", [
  "Here are the charts.",
  "![First chart](</fixture/out/中文 图片.png>)",
  "![Remote cat](https://images.example/cat.png)",
  "[![Second chart](/fixture/out/second.png)](https://destination.example/details)",
  "![Missing chart](/fixture/out/missing.png)",
].join("\\n\\n"));
const messages = [user, generated, answer];
const turn = buildTranscriptEntries(messages).entries.find((entry) => entry.kind === "assistant-turn");
const session = { id: sessionId, title: "Fixture", mode: "agent", projectPath: "/fixture", messages };
const otherSession = { id: "another", title: "Other project", mode: "agent", projectPath: "/other", messages: [] };
const sessions = [session, otherSession];
const workspace = (path) => ({ path, name: path.slice(1) });
const calls = [];
let reactRoot;
let racePath = null;
let raceReads = 0;
let resolveRaceRead;
window.piDesktop = { platform: "darwin", channels: IPC, on() { return () => {}; }, invoke: async (channel, args) => {
  calls.push({ channel, args });
  if (channel === IPC.invoke.fsReadImageDataUrl) {
    if (args.ref === racePath) {
      raceReads++;
      if (raceReads === 1) return await new Promise((resolve) => { resolveRaceRead = resolve; });
    }
    if (args.ref === "/fixture/out/中文 图片.png") {
      return { ok: true, data: await window.fixtureFiles.readImage() };
    }
    return args.ref.includes("missing")
      ? { ok: true, data: { kind: "missing", errorCode: "FILE_NOT_FOUND" } }
      : { ok: true, data: { kind: "image", dataUrl: args.ref.endsWith("/generated/two.png") ? secondGeneratedPng : PNG } };
  }
  if (channel === IPC.invoke.sessionGet) return { ok: true, data: { session: sessions.find((row) => row.id === args.id) ?? null } };
  if (channel === IPC.invoke.projectSet) return { ok: true, data: { workspace: workspace(args) } };
  if (channel === IPC.invoke.plansPending) return { ok: true, data: { plans: [] } };
  if (channel === IPC.invoke.pendingInteractive) return { ok: true, data: { permissions: [], asks: [] } };
  if (channel === IPC.invoke.fsResolveRef) {
    const absolutePath = args.ref.startsWith("/") ? args.ref : "/fixture/" + args.ref;
    return { ok: true, data: { match: {
      root: "external", relativePath: absolutePath.split("/").pop(), absolutePath, matchedBy: "exact",
    } } };
  }
  return { ok: true, data: null };
} };
useAppStore.setState({
  activeSessionId: sessionId, retainedSessionIds: [sessionId], sessions, messages,
  workspace: workspace(session.projectPath), activeProjectPath: session.projectPath,
});

const viewer = () => document.querySelector("dialog.generated-image-viewer[open]");
window.fx = {
  async mount(twice = false) {
    const i18n = createInstance();
    await i18n.init({ lng: "en", resources: { en: { translation: catalogs.en } } });
    reactRoot = createRoot(document.getElementById("root"));
    flushSync(() => reactRoot.render(
      <I18nextProvider i18n={i18n}><SlotSessionProvider sessionId={sessionId}>
        <TranscriptDisclosureProvider sessionId={sessionId}>
          <MessageRow message={user} isRunning={false} />
          <AssistantTurn entry={turn} isActive={false} />
          {twice ? <AssistantTurn entry={turn} isActive={false} /> : null}
        </TranscriptDisclosureProvider>
      </SlotSessionProvider></I18nextProvider>,
    ));
  },
  unmount() { flushSync(() => reactRoot.unmount()); },
  async select(id) {
    let selected;
    flushSync(() => { selected = useAppStore.getState().selectSession(id); });
    await selected;
    const state = useAppStore.getState();
    return { id: state.activeSessionId, workspace: state.workspace?.path };
  },
  armRace(path) { racePath = path; raceReads = 0; },
  endRace() { racePath = null; },
  raceReads() { return raceReads; },
  resolveRace() { resolveRaceRead({ ok: true, data: { kind: "image", dataUrl: PNG } }); },
  viewer() {
    const dialog = viewer();
    if (!dialog) return null;
    const image = dialog.querySelector(".generated-image-viewer-viewport img");
    return {
      heading: dialog.querySelector(".generated-image-viewer-caption strong").textContent,
      position: dialog.querySelector(".generated-image-viewer-caption [role=status]")?.textContent ?? null,
      // Whether previous and next can be used.
      steps: [...dialog.querySelectorAll(".generated-image-viewer-step")].map((item) => !item.disabled),
      actions: [...dialog.querySelectorAll(".generated-image-viewer-actions [aria-label]")]
        .map((item) => item.getAttribute("aria-label")),
      download: dialog.querySelector("a[download]")?.getAttribute("download") ?? null,
      src: image?.getAttribute("src") ?? null,
      loaded: Boolean(image?.complete && image.naturalWidth > 0 && image.hasAttribute("data-sized")),
    };
  },
  focused() {
    const element = document.activeElement;
    return element?.getAttribute("aria-label") ?? element?.className ?? null;
  },
  ipc: (channel) => calls.filter((call) => call.channel === IPC.invoke[channel]).map((call) => call.args),
  tabs: () => useAppStore.getState().workPanelTabs.map((tab) => tab.resource),
  disallowLocalTools() {
    useAppStore.setState({ sessions: [{ ...session, capabilities: { canUseLocalTools: false } }] });
  },
  frames: () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
};
`;

const runner = `
const { app, BrowserWindow, ipcMain, session } = require("electron");
const assert = require("node:assert/strict");
const { join } = require("node:path");
const { rm, writeFile } = require("node:fs/promises");
app.setPath("userData", join(__dirname, "profile"));
const watchdog = setTimeout(() => { console.error("watchdog expired"); app.exit(1); }, 60_000);
app.whenReady().then(async () => {
  const png = Buffer.from(${JSON.stringify(PNG_BASE64)}, "base64");
  // The remote image host: the renderer shows remote images, it never fetches them.
  session.defaultSession.protocol.handle("https", () => new Response(png, { headers: { "content-type": "image/png" } }));
  const imageName = "中文 图片.png";
  const diskImage = join(__dirname, imageName);
  const { readOpenableImage } = await import(${JSON.stringify(fileReader)});
  await writeFile(diskImage, png);
  ipcMain.handle("fixture:read-image", () => readOpenableImage(imageName, __dirname, []));
  const win = new BrowserWindow({ show: false, width: 1000, height: 800, webPreferences: {
    backgroundThrottling: false, preload: join(__dirname, "preload.cjs"),
  } });
  const evaluate = (source) => win.webContents.executeJavaScript(source, true);
  const wait = async (source) => {
    const deadline = Date.now() + 10_000;
    while (!await evaluate(source)) {
      if (Date.now() > deadline) throw Error("Timed out: " + source + "\\n" + await evaluate("document.body.innerText"));
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  // A hidden window takes no OS pointer input, so pointer events are
  // dispatched on the element; keys still travel as real input events.
  const click = (selector, button = "left") => evaluate("(async () => { const el = " + selector
    + "; if (!el) throw Error('Missing ' + " + JSON.stringify(selector) + "); el.scrollIntoView({ block: 'center' });"
    + (button === "right"
      // Drain scrollIntoView's scroll event before it can dismiss the new menu.
      ? " await window.fx.frames(); const r = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true,"
        + " cancelable: true, button: 2, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 }));"
      : " el.click();")
    + " })()");
  const press = (keyCode) => {
    win.webContents.sendInputEvent({ type: "keyDown", keyCode });
    win.webContents.sendInputEvent({ type: "keyUp", keyCode });
  };
  const action = (label) => "document.querySelector('dialog[open] [aria-label=\\"" + label + "\\"]')";
  const state = () => evaluate("window.fx.viewer()");
  const image = (alt) => "document.querySelector('.message-bubble img[alt=\\"" + alt + "\\"]')";

  await win.loadFile(join(__dirname, "index.html"));
  win.webContents.focus();
  await wait("Boolean(window.fx)");
  await evaluate("window.fx.mount()");
  await wait("document.querySelectorAll('.chat-image-local').length === 2 && document.querySelector('.chat-image-chip') && document.querySelector('.generated-image-preview img')");

  // A loaded local image is a named button; a failed one keeps its file chip.
  assert.deepEqual(await evaluate(image("Second chart") + ".getAttribute('role') + ':' + " + image("Second chart") + ".tabIndex"), "button:0");
  assert.equal(await evaluate(image("Second chart") + ".getAttribute('aria-label')"), "Second chart");

  // Pointer: the clicked image is selected among this message's images.
  await click(image("Second chart"));
  await wait("Boolean(window.fx.viewer())");
  let viewer = await state();
  assert.equal(viewer.heading, "Second chart");
  assert.equal(viewer.position, "3 of 3");
  assert.deepEqual(viewer.steps, [true, false]);
  assert.deepEqual(viewer.actions, ["Preview in the side panel", "Show in folder", "Download"]);
  assert.equal(viewer.download, "second.png");
  assert.match(viewer.src, /^data:image\\/png;base64,/);
  assert.deepEqual(await evaluate("window.fx.tabs()"), [], "the side panel stays closed");
  assert.deepEqual(await evaluate("window.fx.ipc('browserOpenExternal')"), [], "clicking the image does not follow its wrapping link");

  // A remote image shows with zoom, and only offers the browser.
  press("Left");
  await wait("window.fx.viewer()?.position === '2 of 3'");
  await wait("window.fx.viewer()?.loaded");
  viewer = await state();
  assert.equal(viewer.heading, "Remote cat");
  assert.equal(viewer.src, "https://images.example/cat.png");
  assert.deepEqual(viewer.actions, ["Open in browser"]);
  assert.equal(viewer.download, null);
  assert.equal(await evaluate("Boolean(document.querySelector('.generated-image-viewer-zoom output'))"), true);
  await click(action("Open in browser"));
  await wait("!window.fx.viewer()");
  assert.deepEqual(await evaluate("window.fx.ipc('browserOpenExternal')"), [{ url: "https://images.example/cat.png" }]);
  assert.equal(await evaluate("window.fx.focused()"), "Second chart", "focus returns to the clicked image");

  // Keyboard: Enter opens, Escape closes and returns focus.
  await evaluate(image("First chart") + ".focus()");
  press("Enter");
  await wait("window.fx.viewer()?.position === '1 of 3'");
  assert.equal((await state()).heading, "First chart");
  press("Escape");
  await wait("!window.fx.viewer()");
  assert.equal(await evaluate("window.fx.focused()"), "First chart");
  await evaluate(image("Remote cat") + ".focus()");
  press("Space");
  await wait("window.fx.viewer()?.position === '2 of 3'");
  press("Escape");
  await wait("!window.fx.viewer()");
  assert.equal(await evaluate("window.fx.focused()"), "Remote cat");

  // Like a lightbox: a click on the image keeps it, a click beside it closes.
  await click(image("First chart"));
  await wait("window.fx.viewer()?.loaded");
  assert.equal(await evaluate("window.fx.viewer() && window.fx.viewer().steps.length"), 2);
  await click("document.querySelector('.generated-image-viewer-viewport img')");
  await evaluate("window.fx.frames()");
  assert.equal((await state()).heading, "First chart");
  const points = await evaluate("(() => {" +
    " const image = document.querySelector('.generated-image-viewer-viewport img');" +
    " const r = image.getBoundingClientRect();" +
    " return { image: { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }," +
    " backdrop: { x: 30, y: 130 } };" +
    " })()");
  const sendPointer = (type, point) =>
    win.webContents.sendInputEvent({ type, ...point, button: "left", clickCount: 1 });
  for (const [from, to] of [[points.image, points.backdrop], [points.backdrop, points.image]]) {
    sendPointer("mouseDown", from);
    sendPointer("mouseMove", to);
    sendPointer("mouseUp", to);
    await evaluate("window.fx.frames()");
    assert.equal((await state())?.heading, "First chart", "Dragging across the backdrop keeps the viewer open");
  }
  sendPointer("mouseDown", points.backdrop);
  sendPointer("mouseUp", points.backdrop);
  await wait("!window.fx.viewer()");
  assert.equal(await evaluate("window.fx.focused()"), "First chart");

  // The side panel and the file manager stay one action away.
  await click(image("First chart"));
  await wait("Boolean(window.fx.viewer())");
  // Zoom in until the image exceeds the room, then drag it, then fit it back.
  await wait("window.fx.viewer()?.loaded");
  const zoomIn = "document.querySelector('dialog[open] [aria-label=\\"Zoom In\\"]')";
  await click(zoomIn);
  await wait("document.querySelector('dialog[open] .generated-image-viewer-zoom output')?.textContent === '125%'");
  await click(zoomIn);
  await wait("document.querySelector('dialog[open] .generated-image-viewer-zoom output')?.textContent === '156%'");
  await wait("document.querySelector('dialog[open] .generated-image-viewer-viewport img')?.hasAttribute('data-pannable')");
  await evaluate("(() => {" +
    " const img = document.querySelector('dialog[open] .generated-image-viewer-viewport img');" +
    " img.setPointerCapture = () => {};" +
    " img.hasPointerCapture = () => false;" +
    " img.releasePointerCapture = () => {};" +
    " const fire = (type, x, y) => img.dispatchEvent(new PointerEvent(type, {" +
    "   bubbles: true, cancelable: true, pointerId: 7, isPrimary: true, button: 0, clientX: x, clientY: y," +
    " }));" +
    " fire('pointerdown', 100, 100);" +
    " fire('pointermove', 140, 120);" +
    " fire('pointerup', 140, 120);" +
    " })()");
  await wait("document.querySelector('dialog[open] .generated-image-viewer-viewport img')?.style.transform.includes('translate(40px, 20px)')");
  await click("[...document.querySelectorAll('dialog[open] .generated-image-viewer-zoom button')].find((b) => b.textContent === 'Fit')");
  await wait("document.querySelector('dialog[open] .generated-image-viewer-zoom output')?.textContent === '100%'");
  assert.equal(await evaluate("document.querySelector('dialog[open] .generated-image-viewer-viewport img')?.style.transform"), "translate(-50%, -50%) translate(0px, 0px)");
  await click(action("Show in folder"));
  await wait("window.fx.ipc('fsReveal').length === 1");
  assert.equal(await evaluate("window.fx.ipc('fsReveal')[0].path"), "/fixture/out/中文 图片.png");
  await click(action("Preview in the side panel"));
  await wait("!window.fx.viewer() && window.fx.tabs().includes('/fixture/out/中文 图片.png')");

  // An image that cannot be shown keeps the chip, which opens the file.
  await click("document.querySelector('.chat-image-chip')");
  await wait("window.fx.tabs().includes('/fixture/out/missing.png')");
  assert.equal(await state(), null);

  // The right-click menu still offers the file's own actions, not the viewer.
  await click(image("Second chart"), "right");
  await wait("document.querySelector('[role=menu]')");
  assert.equal(await state(), null);
  press("Escape");
  await wait("!document.querySelector('[role=menu]')");

  // A user message's attachments form their own gallery.
  await click("document.querySelectorAll('.message-attachment-image-chip button')[1]");
  await wait("window.fx.viewer()?.position === '2 of 2'");
  viewer = await state();
  assert.equal(viewer.heading, "after.png");
  assert.equal(viewer.download, "after.png", "Download preserves the attachment's original filename");
  assert.deepEqual(viewer.steps, [true, false]);
  assert.deepEqual(viewer.actions, ["Preview in the side panel", "Show in folder", "Download"]);
  await click(action("Preview in the side panel"));
  await wait("!window.fx.viewer() && window.fx.tabs().includes('/fixture/attachments/" + "b".repeat(64) + "')");

  // The generated-image gallery keeps its own labels and file names.
  await click("document.querySelector('.generated-image-preview')");
  await wait("Boolean(window.fx.viewer())");
  viewer = await state();
  assert.equal(viewer.heading, "Generated image 1");
  assert.equal(viewer.position, "1 of 2");
  assert.deepEqual(viewer.steps, [false, true]);
  assert.deepEqual(viewer.actions, ["Preview in the side panel", "Show in folder", "Download"]);
  assert.equal(viewer.download, "generated-image-1.png");
  const previews = "document.querySelectorAll('dialog[open] .generated-image-viewer-thumb')";
  await wait(previews + ".length === 2 && " + previews + "[1].querySelector('img')?.naturalWidth === 2");
  await evaluate("(() => { const next = " + previews + "[1].querySelector('img');"
    + " const decode = next.decode.bind(next);"
    + " next.decode = () => new Promise((resolve) => { window.fx.finishThumbnail = () => decode().then(resolve); });"
    + " })()");
  await click(previews + "[1]");
  await wait("typeof window.fx.finishThumbnail === 'function'");
  assert.equal((await state()).heading, "Generated image 1", "keep the current image while the target decodes");
  await click(previews + "[0]");
  await evaluate("window.fx.finishThumbnail(); window.fx.frames()");
  assert.equal((await state()).heading, "Generated image 1", "reselecting the current image cancels the pending move");
  await evaluate("delete " + previews + "[1].querySelector('img').decode");
  await click(previews + "[1]");
  await wait("window.fx.viewer()?.position === '2 of 2'");
  assert.equal((await state()).download, "generated-image-2.png");
  assert.equal(await evaluate(previews + "[1].getAttribute('aria-current')"), "true");
  assert.equal(await evaluate("document.querySelector('dialog[open] .generated-image-viewer-viewport img')?.dataset.sized"), "true");
  win.setContentSize(600, 700);
  await wait("innerWidth === 600");
  const narrow = await evaluate("(() => {"
    + " const strip = document.querySelector('.generated-image-viewer-thumbs');"
    + " const footer = document.querySelector('.generated-image-viewer-footer');"
    + " const bounds = strip.getBoundingClientRect();"
    + " const label = footer.querySelector('strong');"
    + " return { stripLeft: bounds.left, stripRight: bounds.right, stripBottom: bounds.bottom,"
    + " viewportWidth: innerWidth, footerTop: footer.getBoundingClientRect().top,"
    + " labelWidth: label.clientWidth, labelScrollWidth: label.scrollWidth };"
    + " })()");
  assert.ok(narrow.stripLeft >= 0 && narrow.stripRight <= narrow.viewportWidth, JSON.stringify(narrow));
  assert.ok(narrow.stripBottom <= narrow.footerTop, JSON.stringify(narrow));
  assert.ok(narrow.labelScrollWidth <= narrow.labelWidth, JSON.stringify(narrow));
  press("Escape");
  await wait("!window.fx.viewer()");
  assert.equal(await evaluate("document.activeElement.classList.contains('generated-image-preview')"), true);

  // Reopening a session rechecks a previously loaded local image.
  const path = "/fixture/out/中文 图片.png";
  const readsBeforeReopen = (await evaluate("window.fx.ipc('fsReadImageDataUrl')"))
    .filter((call) => call.ref === path).length;
  assert.ok(readsBeforeReopen > 0, "the Chinese path with spaces was read");
  await evaluate("window.fx.unmount(); window.fx.mount()");
  await wait("window.fx.ipc('fsReadImageDataUrl').filter(call => call.ref === " + JSON.stringify(path) + ").length > " + readsBeforeReopen);
  await wait("Boolean(" + image("First chart") + ")");
  const readsBeforeRemoval = (await evaluate("window.fx.ipc('fsReadImageDataUrl')"))
    .filter((call) => call.ref === path).length;
  assert.deepEqual(await evaluate("window.fx.select('another')"), { id: "another", workspace: "/other" });
  await evaluate("window.fx.frames()");
  const readsWhileHidden = (await evaluate("window.fx.ipc('fsReadImageDataUrl')"))
    .filter((call) => call.ref === path).length;
  assert.equal(readsWhileHidden, readsBeforeRemoval, "switching projects must not re-read hidden images");
  await rm(diskImage);
  assert.deepEqual(await evaluate("window.fx.select('fixture')"), { id: "fixture", workspace: "/fixture" });
  await wait("window.fx.ipc('fsReadImageDataUrl').filter(call => call.ref === " + JSON.stringify(path) + ").length > " + readsBeforeRemoval);
  await wait("[...document.querySelectorAll('.chat-image-chip')].some(el => el.textContent.includes('First chart'))");
  assert.equal(await evaluate("Boolean(" + image("First chart") + ")"), false, "a missing image must not keep showing cached bytes");

  // An older successful read must not overwrite a newer missing result.
  await evaluate("window.fx.unmount(); window.fx.armRace(" + JSON.stringify(path) + "); window.fx.mount(true)");
  await wait("window.fx.raceReads() >= 2");
  await evaluate("window.fx.resolveRace(); window.fx.frames()");
  assert.equal(await evaluate("document.querySelectorAll('img[alt=\\\"First chart\\\"]').length"), 0,
    "a late successful read must not restore a missing image");
  await writeFile(diskImage, png);
  await evaluate("window.fx.unmount(); window.fx.armRace(" + JSON.stringify(path) + "); window.fx.mount(true)");
  await wait("window.fx.raceReads() >= 2 && document.querySelectorAll('img[alt=\\\"First chart\\\"]').length === 2");
  await evaluate("window.fx.resolveRace(); window.fx.frames()");
  assert.equal(await evaluate("document.querySelectorAll('img[alt=\\\"First chart\\\"]').length"), 2,
    "all viewers must receive the latest successful read");
  await rm(diskImage);
  await evaluate("window.fx.endRace(); window.fx.select('fixture')");
  await wait("document.querySelectorAll('img[alt=\\\"First chart\\\"]').length === 0");

  // Without local tools a remote image stays inert, as before.
  const opened = (await evaluate("window.fx.ipc('browserOpenExternal')")).length;
  await evaluate("window.fx.disallowLocalTools()");
  await wait("!" + image("Remote cat") + ".hasAttribute('role')");
  await click(image("Remote cat"));
  await evaluate("window.fx.frames()");
  assert.equal(await state(), null);
  assert.equal((await evaluate("window.fx.ipc('browserOpenExternal')")).length, opened);

  console.log("PASS transcript image viewer");
  clearTimeout(watchdog);
  app.exit(0);
}).catch((error) => { clearTimeout(watchdog); console.error(error); app.exit(1); });
`;

test("transcript images open the zoom viewer over their message's images", {
  timeout: 90_000,
  skip: process.platform === "linux" && !process.env.DISPLAY ? "Electron requires a display" : false,
}, async () => {
  const temp = await mkdtemp(join(process.env.PI_SCRATCH_DIR ?? tmpdir(), "pi-transcript-image-viewer-"));
  try {
    const styles = await Promise.all(["tokens", "base", "generated-images"].map((name) =>
      readFile(join(root, `apps/desktop/src/styles/${name}.css`), "utf8")));
    await writeFile(join(temp, "fixture.css"), styles.join("\n"));
    await bundleRendererFixture(fixture, join(temp, "fixture.js"));
    await writeFile(join(temp, "index.html"), `<!doctype html>
      <meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: https:">
      <link rel="stylesheet" href="fixture.css">
      <div id="root"></div><script type="module" src="fixture.js"></script>`);
    await writeFile(join(temp, "main.cjs"), runner);
    await writeFile(join(temp, "preload.cjs"), [
      'const { contextBridge, ipcRenderer } = require("electron");',
      'contextBridge.exposeInMainWorld("fixtureFiles", { readImage: () => ipcRenderer.invoke("fixture:read-image") });',
    ].join("\n"));
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const result = await promisify(execFile)(resolveElectronBinary(root).electronBinary, [join(temp, "main.cjs")], {
      env, timeout: 75_000,
    });
    assert.match(result.stdout, /PASS transcript image viewer/, result.stderr);
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 5 });
  }
});
