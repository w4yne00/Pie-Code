/** Dock label for an opt-in continuation. A clean exit in an idle session is
 * not the same prompt as waiting for a busy session to go idle. */
export function continuationLabel(
  task: { state: string; continuation?: string },
  sessionBusy: boolean,
): string | null {
  if (!task.continuation) return null;
  if (task.continuation === "pending" && task.state === "exited" && !sessionBusy) {
    return "continuationIdleExit";
  }
  if (task.continuation === "pending" && task.state !== "running") return "continuationReady";
  return `continuation${task.continuation}`;
}
