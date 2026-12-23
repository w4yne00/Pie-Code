import assert from "node:assert/strict";
import test from "node:test";

import { releaseRemovedProjectSessions } from "../electron/main/session-cleanup.ts";

test("a removed project releases only the valid session ids returned by the Host", () => {
  const forgotten = [];
  releaseRemovedProjectSessions(
    { removed: true, sessionsRemoved: 2, removedSessionIds: ["s1", 7, "s2"] },
    (sessionId) => forgotten.push(sessionId),
  );
  assert.deepEqual(forgotten, ["s1", "s2"]);
});

test("an idempotent or older-Host project removal releases nothing", () => {
  const forgotten = [];
  releaseRemovedProjectSessions(
    { removed: false, sessionsRemoved: 0, removedSessionIds: ["stale"] },
    (sessionId) => forgotten.push(sessionId),
  );
  releaseRemovedProjectSessions(
    { removed: true, sessionsRemoved: 1 },
    (sessionId) => forgotten.push(sessionId),
  );
  assert.deepEqual(forgotten, []);
});
