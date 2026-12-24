import assert from "node:assert/strict";
import test from "node:test";
import {
  getVisibleRecentSessions,
  nextRecentSessionsLimit,
  RECENT_SESSIONS_INITIAL_COUNT,
  RECENT_SESSIONS_PAGE_SIZE,
  selectRecentSessions,
} from "../src/lib/sidebar-recent-sessions.ts";

const at = (minutes) => new Date(Date.UTC(2026, 0, 1, 0, minutes)).toISOString();

test("recent sessions merge project and temporary chats newest first, without pins", () => {
  const sessions = [
    { id: "project-old", projectPath: "/a", updatedAt: at(1) },
    { id: "temporary-new", projectPath: null, updatedAt: at(9) },
    { id: "project-new", projectPath: "/b", updatedAt: at(5) },
    { id: "pinned", projectPath: "/a", updatedAt: at(10) },
    { id: "undated", projectPath: null },
  ];
  assert.deepEqual(
    selectRecentSessions(sessions, new Set(["pinned"])).map((s) => s.id),
    ["temporary-new", "project-new", "project-old", "undated"],
  );
  assert.deepEqual(sessions[0].id, "project-old", "input order is untouched");
});

test("background activity stays newer than the composing slot", () => {
  const sessions = [
    { id: "a-background", updatedAt: at(9) },
    { id: "b-composing", updatedAt: at(2) },
    { id: "c-other-empty", updatedAt: at(1) },
  ];
  assert.deepEqual(
    selectRecentSessions(sessions, new Set()).map(
      (session) => session.id,
    ),
    ["a-background", "b-composing", "c-other-empty"],
  );
});

test("recent sessions show seven rows, then grow by ten per Load more", () => {
  assert.equal(RECENT_SESSIONS_INITIAL_COUNT, 7);
  assert.equal(RECENT_SESSIONS_PAGE_SIZE, 10);
  const ids = Array.from({ length: 30 }, (_, index) => `s-${index}`);

  let limit = RECENT_SESSIONS_INITIAL_COUNT;
  let page = getVisibleRecentSessions(ids, limit);
  assert.deepEqual(page.visibleSessions, ids.slice(0, 7));
  assert.equal(page.nextPageCount, 10);

  limit = nextRecentSessionsLimit(limit);
  page = getVisibleRecentSessions(ids, limit);
  assert.equal(page.visibleSessions.length, 17);
  assert.equal(page.nextPageCount, 10);

  limit = nextRecentSessionsLimit(nextRecentSessionsLimit(limit));
  page = getVisibleRecentSessions(ids, limit);
  assert.equal(page.visibleSessions.length, 30);
  assert.equal(page.nextPageCount, 0);

  assert.deepEqual(getVisibleRecentSessions(ids.slice(0, 12), 7).nextPageCount, 5);
});

test("a custom page size keeps the first seven sessions and the current browsing order", () => {
  const sessions = Array.from({ length: 18 }, (_, index) => String(index));
  let limit = RECENT_SESSIONS_INITIAL_COUNT;
  for (const [size, count, nextPageCount] of [[5, 7, 5], [5, 12, 5], [10, 17, 1], [10, 18, 0]]) {
    assert.deepEqual(getVisibleRecentSessions(sessions, limit, size),
      { visibleSessions: sessions.slice(0, count), nextPageCount });
    limit = nextRecentSessionsLimit(limit, size);
  }
});

test("recent list height, page size and folding normalize independently", async () => {
  const { normalizeRecentSessionsPreferences: normalize } = await import("../src/lib/sidebar-recent-sessions-settings.ts");
  const defaults = { recentSessionsPageSize: 10, recentSessionsHeight: 10, sidebarRecentSessionsCollapsed: false };
  assert.deepEqual(normalize(null), defaults);
  assert.deepEqual(normalize({ recentSessionsPageSize: Infinity, recentSessionsHeight: 21, sidebarRecentSessionsCollapsed: "true" }), defaults);
  const saved = { recentSessionsPageSize: 5, recentSessionsHeight: 3, sidebarRecentSessionsCollapsed: true };
  assert.deepEqual(normalize(saved), saved);
  assert.deepEqual(normalize({ ...saved, recentSessionsHeight: -1 }), { ...saved, recentSessionsHeight: 10 });
});
