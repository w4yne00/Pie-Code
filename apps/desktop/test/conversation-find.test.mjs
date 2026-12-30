import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { conversationFindMatches, moveConversationFindIndex } = await import(
  "../src/lib/conversation-find.ts"
);
const { resolveTranscriptSearchTarget } = await import(
  "../src/lib/transcript-search-target.ts"
);

const at = "2026-09-13T00:00:00Z";
const message = (id, content, extra = {}) => ({
  id,
  role: "user",
  content,
  createdAt: at,
  ...extra,
});
const signal = (phase) => JSON.stringify({ v: 1, id: `msg_${phase}`, phase });
const commentaryMessage = (id, commentary, answer) => ({
  id,
  role: "assistant",
  content: commentary + answer,
  createdAt: at,
  providerReplay: {
    version: 1,
    blocks: [
      { type: "text", length: commentary.length, signature: signal("commentary") },
      { type: "text", length: answer.length, signature: signal("final_answer") },
    ],
  },
});

test("conversation find matches Chinese and English user and assistant text case-insensitively", () => {
  const messages = [
    message("early", "早期决定：记录中文关键词「架构评审」"),
    message("answer", "The NEEDLE is in the answer", { role: "assistant" }),
    message("tool", "needle tool output", { role: "tool", toolName: "Read" }),
    message("delegate", "needle delegate answer", { role: "assistant", parentToolCallId: "call" }),
    message("system", "needle system note", { role: "system", modelSystem: true }),
  ];
  assert.deepEqual(
    conversationFindMatches(messages, "架构评审").map((row) => row.id),
    ["early"],
  );
  assert.deepEqual(
    conversationFindMatches(messages, "needle").map((row) => row.id),
    ["answer"],
  );
  assert.deepEqual(conversationFindMatches(messages, "   "), []);
  assert.deepEqual(conversationFindMatches(messages, "missing"), []);
});

test("conversation find preserves literal whitespace", () => {
  const rows = [message("a", "foobar"), message("b", "a FOO b")];
  assert.deepEqual(conversationFindMatches(rows, " foo "), [rows[1]]);
  assert.deepEqual(conversationFindMatches(rows, " "), [rows[1]]);
  assert.deepEqual(conversationFindMatches(rows, ""), []);
});

test("conversation find starts at the newest hit and wraps in both directions", () => {
  assert.equal(moveConversationFindIndex(-1, 0, 1), -1);
  const count = 3;
  const newest = moveConversationFindIndex(-1, count, 0);
  assert.equal(newest, 2);
  assert.equal(moveConversationFindIndex(newest, count, 1), 0);
  assert.equal(moveConversationFindIndex(newest, count, -1), 1);
  assert.equal(moveConversationFindIndex(0, count, -1), 2);
});

test("search targets resolve folded commentary to its own rendered anchor and source", () => {
  const commentary = "Checking 检查折叠过程 before answering.";
  const answer = "The final answer is ready.";
  const assistant = commentaryMessage("turn", commentary, answer);
  const user = message("prompt", "请搜索这段中文");
  const messages = [user, assistant];

  assert.deepEqual(
    resolveTranscriptSearchTarget(
      { sessionId: "s", messageId: user.id, query: "中文", requestId: 1 },
      messages,
    ),
    {
      sessionId: "s",
      messageId: "prompt",
      query: "中文",
      requestId: 1,
      anchorId: "prompt",
      source: user.content,
    },
  );

  assert.deepEqual(
    resolveTranscriptSearchTarget(
      { sessionId: "s", messageId: assistant.id, query: "检查折叠", requestId: 2 },
      messages,
    ),
    {
      sessionId: "s",
      messageId: "turn",
      query: "检查折叠",
      requestId: 2,
      anchorId: "turn:commentary:0",
      source: commentary,
    },
  );

  assert.deepEqual(
    resolveTranscriptSearchTarget(
      { sessionId: "s", messageId: assistant.id, query: "FINAL ANSWER", requestId: 3 },
      messages,
    ),
    {
      sessionId: "s",
      messageId: "turn",
      query: "FINAL ANSWER",
      requestId: 3,
      anchorId: "turn",
      source: answer,
    },
  );

  const sameWord = commentaryMessage("spaces", " a foo b ", "foobar");
  const spaced = resolveTranscriptSearchTarget(
    { sessionId: "s", messageId: "spaces", query: " foo ", requestId: 5 },
    [sameWord],
  );
  assert.equal(spaced.anchorId, "spaces:commentary:0");

  const missing = { sessionId: "s", messageId: "gone", query: "x", requestId: 4 };
  assert.equal(resolveTranscriptSearchTarget(missing, messages), missing);
  assert.equal(resolveTranscriptSearchTarget(null, messages), null);
});
