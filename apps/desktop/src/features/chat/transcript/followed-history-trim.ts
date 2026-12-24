import { TRANSCRIPT_WINDOW_MIN } from "../../../lib/transcript-window";

const statefulContent = [
  "textarea",
  "input:enabled",
  "select",
  '[contenteditable]:not([contenteditable="false"])',
  "iframe",
  "audio",
  "video",
  "canvas",
  "details[open]",
  '[aria-haspopup][aria-expanded="true"]',
  "[data-pi-slot]",
  "[data-gen-ui-url]",
  '[aria-busy="true"]',
].join(",");

/** Whether the offscreen prefix above the steady history window can unmount. */
export function canReleaseFollowedHistoryPrefix(
  scroller: HTMLElement,
  content: HTMLElement,
  mounted: number,
): boolean {
  // An assistant turn can contain many message ids. Count the top-level entries
  // React will remove, excluding the always-mounted tail and status UI.
  const rows = content.querySelectorAll<HTMLElement>(
    ":scope > .message-row, :scope > .transcript-compaction-row",
  );
  const count = mounted - TRANSCRIPT_WINDOW_MIN;
  if (count <= 0 || rows.length !== mounted + 1 ||
    rows[count - 1].getBoundingClientRect().bottom > scroller.getBoundingClientRect().top) {
    return false;
  }
  const { activeElement } = content.ownerDocument;
  const selection = content.ownerDocument.getSelection();
  for (let index = 0; index < count; index++) {
    const row = rows[index];
    if (row.contains(activeElement) ||
      (selection && !selection.isCollapsed && selection.containsNode(row, true)) ||
      row.querySelector(statefulContent)) return false;
  }
  return true;
}
