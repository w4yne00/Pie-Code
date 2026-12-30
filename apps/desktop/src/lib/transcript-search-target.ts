import type { UiMessage } from "@pi-desktop/shared";
import { projectAssistantCommentary } from "./assistant-commentary";
import { foldSearchText } from "./session-search";
import type { TranscriptSearchTarget } from "./transcript-reading";

/**
 * Map a source row to the rendered part and text the match actually appears in.
 *
 * Assistant commentary renders inside the folded turn process under its own
 * synthetic anchor, so a query found only there must highlight that part, not
 * the reply row outside the disclosure.
 */
export function resolveTranscriptSearchTarget(
  target: TranscriptSearchTarget | null,
  messages: readonly UiMessage[],
): TranscriptSearchTarget | null {
  if (!target) return null;
  const message = messages.find((candidate) => candidate.id === target.messageId);
  if (!message) return target;
  const projection =
    message.role === "assistant" ? projectAssistantCommentary(message) : undefined;
  if (!projection) {
    return { ...target, anchorId: message.id, source: message.content };
  }
  const needle = foldSearchText(target.query.trim());
  const reply = projection.reply.message;
  if (!needle || foldSearchText(reply.content).includes(needle)) {
    return { ...target, anchorId: reply.id, source: reply.content };
  }
  const progress = projection.progress.find((part) =>
    foldSearchText(part.message.content).includes(needle),
  );
  if (progress) {
    return {
      ...target,
      anchorId: progress.message.id,
      source: progress.message.content,
    };
  }
  return { ...target, anchorId: reply.id, source: reply.content };
}
