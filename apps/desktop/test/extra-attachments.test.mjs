import assert from "node:assert/strict";
import test from "node:test";
import { getExtraMessageAttachments } from "../src/features/chat/transcript/extra-attachments.ts";

const attachments = [
  { kind: "file", name: "file.ts", ref: "docs/file.ts" },
  { kind: "image", name: "image.png", ref: "assets/image.png" },
  { kind: "session", name: "Session", ref: "session-1" },
];

test("long user text still deduplicates a later inline file against attachments", () => {
  const content = `${"a".repeat(80_000)} docs/file.ts`;
  assert.deepEqual(getExtraMessageAttachments(content, attachments, "/workspace"), [
    attachments[1],
  ]);
});

test("budgeted scanning preserves unresolved attachments instead of dropping them", () => {
  const content = `${"a".repeat(140_000)} docs/file.ts`;
  assert.deepEqual(
    getExtraMessageAttachments(content, attachments, "/workspace"),
    [attachments[0], attachments[1]],
  );
});

test("editing one range marker keeps other selections from the same file visible", () => {
  const ref = "/workspace/file.ts";
  const ranges = [1, 12].map((start) => ({
    kind: "file", name: "file.ts", ref, inlinePath: `${ref} (${start}:${start + 1})`,
    lineRange: { start, end: start + 1, size: 240, mtimeMs: 1, selectionSha256: "a".repeat(64) },
  }));
  const extra = (text) => getExtraMessageAttachments(text, ranges, "/workspace");
  assert.deepEqual(extra(ranges.map((item) => item.inlinePath).join(" ")), []);
  assert.deepEqual(extra(ranges[0].inlinePath), [ranges[1]]);
  assert.deepEqual(extra(ranges[1].inlinePath), [ranges[0]]);
  assert.deepEqual(extra(`Review ${ref}`), ranges);
});
