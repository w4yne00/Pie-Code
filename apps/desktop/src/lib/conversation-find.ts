import type { UiMessage } from "@pi-desktop/shared";
import { foldSearchText } from "./session-search";

/** Literal case-insensitive matches among loaded top-level conversation rows. */
export function conversationFindMatches(
  messages: readonly UiMessage[],
  query: string,
): UiMessage[] {
  const needle = foldSearchText(query.trim());
  if (!needle) return [];
  return messages.filter(
    (message) =>
      !message.parentToolCallId &&
      !message.modelSystem &&
      (message.role === "user" || message.role === "assistant") &&
      foldSearchText(message.content).includes(needle),
  );
}

/** Move through matches with wrap-around, starting at the newest hit when unset. */
export function moveConversationFindIndex(
  current: number,
  count: number,
  delta: number,
): number {
  if (count <= 0) return -1;
  const from = current < 0 ? count - 1 : current;
  return (from + delta + count) % count;
}
