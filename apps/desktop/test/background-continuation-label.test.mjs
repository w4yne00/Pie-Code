import assert from "node:assert/strict";
import test from "node:test";
import { register } from "node:module";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { continuationLabel } = await import(
  "../src/features/chat/background-tasks/continuation-label.ts"
);

test("a clean exit in an idle session is not described as waiting for idle", () => {
  assert.equal(
    continuationLabel({ state: "exited", continuation: "pending" }, false),
    "continuationIdleExit",
  );
  assert.equal(
    continuationLabel({ state: "exited", continuation: "pending" }, true),
    "continuationReady",
  );
});

test("a running intent and a failed result keep their own labels", () => {
  assert.equal(
    continuationLabel({ state: "running", continuation: "pending" }, false),
    "continuationpending",
  );
  assert.equal(
    continuationLabel({ state: "failed", continuation: "pending" }, false),
    "continuationReady",
  );
  assert.equal(
    continuationLabel({ state: "stopped", continuation: "cancelled" }, false),
    "continuationcancelled",
  );
  assert.equal(continuationLabel({ state: "exited" }, false), null);
});
