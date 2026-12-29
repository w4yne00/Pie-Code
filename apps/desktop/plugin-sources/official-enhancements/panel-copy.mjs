// Apply after the proposal-enabled panel build. Refuse drift in the pinned copy.
import { readFile, writeFile } from "node:fs/promises";

const panel = new URL("../../resources/plugins/pi.official-enhancements/views/index.html", import.meta.url);
const changes = [
  ["Used only when a level reaches its limit and the plugin has to compact. A model that is disabled or gone falls back to the conversation's.",
    "Used when a memory level fills up. If the selected intranet model is unavailable, choose another or free space manually."],
  ["仅在某一级别达到上限、需要压缩时使用。所选模型被禁用或已不存在时，回退到当前对话的模型。",
    "仅在记忆达到容量上限时用于压缩。指定内网模型不可用时，请改选模型或手动释放空间。"],
  ["No model is enabled yet; add one in Settings.", "Enable an intranet model in Settings and check the connection."],
  ["尚未启用模型，请先在设置中添加。", "请在设置中启用内网模型并检查连接。"],
  ["No model is available.", "No intranet model is available. Check model settings and the intranet connection."],
  ["没有可用的模型。", "没有可用的内网模型。请检查模型设置和内网连接。"],
  ["Let the assistant look up relevant memories when needed.",
    "Allow recall on demand. With model context permission, each turn can also send a brief overview to the intranet conversation model."],
  ["允许助手按需检索相关记忆。", "允许助手按需检索记忆。授予模型上下文权限后，每轮还可向内网对话模型发送记忆概览。"],
];
const encode = (value) => JSON.stringify(value).replace(/[^\x00-\x7F]/g,
  (char) => "\\u" + char.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0"));
const original = await readFile(panel, "utf8");
let updated = original;
for (const [before, after] of changes) {
  const parts = updated.split(encode(before));
  if (parts.length === 1 && updated.includes(encode(after))) continue;
  if (parts.length !== 2) throw new Error("Review panel copy before updating: " + before);
  updated = parts.join(encode(after));
}
if (original !== updated) await writeFile(panel, updated);
