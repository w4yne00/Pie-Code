import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { canReleaseFollowedHistoryPrefix } = await import(
  "../src/features/chat/transcript/followed-history-trim.ts"
);
const { TRANSCRIPT_WINDOW_MIN } = await import("../src/lib/transcript-window.ts");

function harness({ mounted, boundaryBottom, protectedIndex }) {
  const scroller = { getBoundingClientRect: () => ({ top: 100, bottom: 800 }) };
  const rows = Array.from({ length: mounted + 1 }, (_, index) => ({
    contains: (element) => element?.index === index,
    querySelector: (selector) => index === protectedIndex && selector.includes("textarea")
      ? { tag: "textarea" }
      : null,
    getBoundingClientRect: () => ({
      bottom: index === mounted - TRANSCRIPT_WINDOW_MIN - 1 ? boundaryBottom : 0,
    }),
  }));
  const content = {
    querySelectorAll: () => rows,
    ownerDocument: {
      activeElement: protectedIndex === "focus" ? { index: 0 } : null,
      getSelection: () => protectedIndex === "selection"
        ? { isCollapsed: false, containsNode: (row) => row === rows[0] }
        : null,
    },
  };
  return { scroller, content };
}

test("settled follow releases only an offscreen unprotected history prefix", () => {
  const mounted = TRANSCRIPT_WINDOW_MIN + 12;
  const safe = harness({ mounted, boundaryBottom: 40 });
  assert.equal(canReleaseFollowedHistoryPrefix(safe.scroller, safe.content, mounted), true);

  const visible = harness({ mounted, boundaryBottom: 140 });
  assert.equal(canReleaseFollowedHistoryPrefix(visible.scroller, visible.content, mounted), false);

  const editing = harness({ mounted, boundaryBottom: 40, protectedIndex: 3 });
  assert.equal(canReleaseFollowedHistoryPrefix(editing.scroller, editing.content, mounted), false);

  const focused = harness({ mounted, boundaryBottom: 40, protectedIndex: "focus" });
  assert.equal(canReleaseFollowedHistoryPrefix(focused.scroller, focused.content, mounted), false);

  const selected = harness({ mounted, boundaryBottom: 40, protectedIndex: "selection" });
  assert.equal(canReleaseFollowedHistoryPrefix(selected.scroller, selected.content, mounted), false);

  const mismatched = harness({ mounted, boundaryBottom: 40 });
  mismatched.content.querySelectorAll = () => [];
  assert.equal(canReleaseFollowedHistoryPrefix(mismatched.scroller, mismatched.content, mounted), false);
  assert.equal(canReleaseFollowedHistoryPrefix(safe.scroller, safe.content, TRANSCRIPT_WINDOW_MIN), false);
});
