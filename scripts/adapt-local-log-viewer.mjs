// Local use only. No network, installation, packaging or registry changes.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const digest = "38aeba9db46f570cf3933da13da804e9df1c897d23b5373fea33bc3ff1f89a76";
const [, , input, output] = process.argv;
if (!input || !output) throw new Error("Expected local 0.2.1 archive and a new output directory");
const bytes = readFileSync(input);
if (createHash("sha256").update(bytes).digest("hex") !== digest) throw new Error("SHA-256 mismatch");

// All anchors refer to the single pinned revision. Refuse incomplete rewrites.
function splice(text, start, end, replacement) {
  const a = text.indexOf(start);
  const b = text.indexOf(end, a + start.length);
  if (a < 0 || b < 0) throw new Error("Missing anchor: " + start);
  return text.slice(0, a) + replacement + text.slice(b);
}

function engine(text) {
  // Keep indexing, filters, pagination and follow. Bind every FileHandle to
  // its original grant, including reads from background jobs and truncation.
  let code = splice(text, "/*", "const path =", `
function hostHandle(file, grantId) {
  if (typeof grantId !== "string" || !grantId) throw new Error("Access denied");
  // Host stat exposes no inode. Compare bounded windows at the beginning
  // and previous end on poll, so a replacement can outgrow the old log.
  let windows = [];
  const sample = async (start, length) =>
    Buffer.from((await pi.fs.readRange(file, start, length, grantId)).bytes);
  return {
    stat: () => pi.fs.stat(file, grantId),
    async checkpoint(size) {
      let changed = false;
      for (const { start, bytes } of windows) {
        if (start + bytes.length > size || !bytes.equals(await sample(start, bytes.length))) {
          changed = true;
          break;
        }
      }
      const width = Math.min(4096, size);
      const next = [];
      for (const start of new Set([0, size - width])) {
        if (width) next.push({ start, bytes: await sample(start, width) });
      }
      windows = next;
      return changed;
    },
    async read(buffer, offset, length, position) {
      const { bytes } = await pi.fs.readRange(file, position, length, grantId);
      buffer.set(bytes, offset);
      return { bytesRead: bytes.length };
    },
    async close() {},
  };
}
`);
  // Cached lines and completed search jobs also require live access.
  code = splice(code, "  async handle(", '        case "page":', `  async handle(channel, p) {
    switch (channel) {
      case "ping": return { ok: true };
      case "restoreState": return { tabs: [], active: 0 };
      case "saveState": return { ok: false };
      case "openDropped": return this.openFileInternal(p.path, p.grantId);
      case "close": return this.closeFile(p);
      case "searchCancel": return this.searchCancel(p);
      case "openFile":
      case "setRoot":
      case "listDir": throw new ApiError("PERMISSION_DENIED", "Access denied");
    }
    const file = ["searchStatus", "searchMatches"].includes(channel)
      ? this.jobOf(p).file : this.fileOf(p);
    await file.handle.stat();
    const result = await this.dispatch(channel, p);
    await file.handle.stat();
    return result;
  }

  async dispatch(channel, p) {
    try {
      switch (channel) {
`);
  code = splice(code, "  /** Kept for compatibility", "    for (const f of this.files.values())", `  async openFileInternal(abs, grantId) {
    const handle = hostHandle(abs, grantId);
    const st = await handle.stat();
    await handle.checkpoint(st.size);
`);
  code = splice(code, "    let handle;", "    const id = this.nextFileId++", "");
  code = splice(code, "  async openFile(", "  snapshot(f)", "");
  code = splice(code, "    const replaced =", "    if (replaced)", `    const replaced = await f.handle.checkpoint(st.size);
`);
  code = code.replace('await fsp.open(f.path, "r").catch(() => null)', "f.handle");
  code = splice(code, "  stateFile()", "  dispose()", "");
  if (/fsp\.|node:fs/.test(code)) throw new Error("Native I/O remains");
  return code;
}

function panel(text) {
  let code = splice(text, "function filterLogEntries", "function openDemoLog", `function openFilesFlow() {
  toast("请直接拖入 .log / .txt 文件，仅本次会话可读");
}

`);
  code = splice(code, "    open: (path)", "\n", "");
  code = splice(code, "    listDir: (path)", "\n", "");
  code = splice(code, '  $("dirOpen").addEventListener', "\n", "");
  code = splice(code, "    const res = await invoke(\"engine.openFile\"", "    const existing", `    const { grantId } = await bridge.invoke("fs.registerDropped", { path });
    const res = await invoke("engine.openDropped", { path, grantId });
`);
  code = splice(code, "  const key = `${file.name}:", "  if (!isLogFileName(file.name))", "");
  return code.replace("dropKey: key", "dropKey: path")
    .replace("，请使用「打开日志」选择目录", "");
}

const scratch = mkdtempSync(join(tmpdir(), "pie-adapt-"));
try {
  // Extract from the verified bytes, never reopen the caller's path.
  const zip = join(scratch, "input.zip");
  writeFileSync(zip, bytes);
  const read = (name) => execFileSync("unzip", ["-p", zip, name], {
    encoding: "utf8", env: { PATH: process.env.PATH },
  }).replaceAll("\r\n", "\n");
  const manifest = JSON.parse(read("manifest.json"));
  manifest.enabledByDefault = false;
  const files = {
    "main.js": splice(read("main.js"), "  let dataPath", "  await pi.commands.register", "  engine = new LogEngine();\n"),
    "lib/log-engine.js": engine(read("lib/log-engine.js")),
    "renderer/app.js": panel(read("renderer/app.js")),
    "renderer/index.html": read("renderer/index.html")
      .replace(/<input type="file"[^>]*>/, "")
      .replaceAll("选择日志文件", "拖入说明")
      .replace("打开日志", "拖入说明")
      .replace("或将 .log", "将 .log"),
    "renderer/level.js": read("renderer/level.js"),
    "renderer/query.js": read("renderer/query.js"),
    "README.md": read("README.md"),
    "docs/host-api-proposals.md": read("docs/host-api-proposals.md"),
    // Discovery must never see a partial plugin.
    "manifest.json": JSON.stringify(manifest, null, 2) + "\n",
  };
  mkdirSync(output, { mode: 0o700 });
  for (const dir of ["lib", "renderer", "docs"]) mkdirSync(join(output, dir));
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(output, name), content, { flag: "wx" });
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
