import type { BackgroundTaskSummary } from "../../../lib/api";

export function continuationLabel(
  task: Pick<BackgroundTaskSummary, "state" | "continuation">,
  sessionBusy: boolean,
): string | null {
  if (!task.continuation) return null;
  if (task.continuation === "pending" && task.state === "exited" && !sessionBusy) {
    return "continuationIdleExit";
  }
  if (task.continuation === "pending" && task.state !== "running") return "continuationReady";
  return `continuation${task.continuation}`;
}
