import assert from "node:assert/strict";
import { test } from "node:test";
import { startKylinModeModel } from "./kylin-mode-model.mjs";

const replies = new Map([["First prompt", "First reply"], ["Second prompt", "Second reply"]]);
const instruction = "Edited mode instruction";

async function post(model, body) {
  return fetch(model.baseUrl + "/chat/completions", { method: "POST", body });
}

test("mode fixture uses the latest user prompt and checks its mode instructions", async () => {
  const model = await startKylinModeModel(replies, instruction);
  try {
    const response = await post(model, JSON.stringify({
      model: "fixture",
      messages: [
        { role: "system", content: instruction },
        { role: "user", content: "First prompt" },
        { role: "assistant", content: "First reply" },
        { role: "user", content: "Second prompt" },
      ],
    }));
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Second reply/);
    assert.deepEqual([...model.received], ["Second prompt"]);
    model.assertHealthy();
  } finally {
    await model.close();
  }
});

test("an invalid model request is reported to the test and the server can close", async () => {
  const model = await startKylinModeModel(replies, instruction);
  try {
    const response = await post(model, "{");
    assert.equal(response.status, 400);
    await response.text();
    assert.throws(() => model.assertHealthy(), error =>
      error.message === "Invalid loopback model request" && error.cause instanceof SyntaxError
    );
  } finally {
    await model.close();
  }
});
