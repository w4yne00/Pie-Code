import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

export async function startKylinModeModel(replies, instruction) {
  let requestError;
  const received = new Set();
  const server = createServer(async (request, response) => {
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
      response.writeHead(404).end();
      return;
    }
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const { model, messages } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const prompt = messages.findLast(message => message.role === "user")?.content;
      const reply = replies.get(prompt);
      assert.ok(reply, "Unexpected user prompt in the mode fixture");
      assert.ok(messages.some(message =>
        ["system", "developer"].includes(message.role) &&
        JSON.stringify(message.content).includes(instruction)
      ), "The model request lost the edited mode instructions");
      received.add(prompt);

      const frame = (delta, finish_reason) => "data: " + JSON.stringify({
        id: "mode-fixture", object: "chat.completion.chunk", created: 1, model,
        choices: [{ index: 0, delta, finish_reason }],
      }) + "\n\n";
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.end(frame({ role: "assistant", content: reply }, null) +
        frame({}, "stop") + "data: [DONE]\n\n");
    } catch (error) {
      requestError ??= new Error("Invalid loopback model request", { cause: error });
      if (!response.headersSent) response.writeHead(400);
      response.end("Invalid mode fixture request");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    received,
    assertHealthy() {
      if (requestError) throw requestError;
    },
    close: () => new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}
