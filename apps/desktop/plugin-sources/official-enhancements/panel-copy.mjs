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

// React selects show the first option when the stored key has no match.
// Keep the missing key visible without adding it to the eligible models.
function replaceOnce(before, after) {
  if (updated.split(after).length === 2) return;
  const parts = updated.split(before);
  if (parts.length !== 2) throw new Error("Review panel selector before updating: " + before);
  updated = parts.join(after);
}
for (const [model, hint, label] of [
  ["Compaction model", "Enable an intranet model in Settings and check the connection.", "Unavailable"],
  ["压缩模型", "请在设置中启用内网模型并检查连接。", "不可用"],
]) {
  for (const field of ["compactionModel:" + encode(model), "noModels:" + encode(hint)]) {
    replaceOnce(field, field + ",modelUnavailable:" + encode(label));
  }
}
replaceOnce("disabled:u||!t.length,onChange:v=>f({modelKey:",
  "disabled:u||(!t.length&&!o),onChange:v=>f({modelKey:");
replaceOnce('value:""},i),t.map(v=>y.default.createElement("option"',
  'value:""},i),o&&!p?y.default.createElement("option",{value:o,disabled:true},l.modelUnavailable," · ",o):null,t.map(v=>y.default.createElement("option"');
replaceOnce("disabled:j||!Wa.length,value:F.compactionModelKey",
  "disabled:j||(!Wa.length&&!F.compactionModelKey),value:F.compactionModelKey");
replaceOnce("o.compactionModelFollow),Wa.map(",
  'o.compactionModelFollow),F.compactionModelKey&&!Wa.some(E=>E.key===F.compactionModelKey)?b.default.createElement("option",{value:F.compactionModelKey,disabled:true},o.modelUnavailable," · ",F.compactionModelKey):null,Wa.map(');
if (original !== updated) await writeFile(panel, updated);
