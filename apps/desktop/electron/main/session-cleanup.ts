/** Release Agent Host state for the exact sessions a project delete removed. */
export function releaseRemovedProjectSessions(
  result: unknown,
  forgetSession: (sessionId: string) => void,
): void {
  if (!result || typeof result !== "object") return;
  const { removed, removedSessionIds } = result as {
    removed?: unknown;
    removedSessionIds?: unknown;
  };
  if (removed !== true || !Array.isArray(removedSessionIds)) return;
  for (const sessionId of removedSessionIds) {
    if (typeof sessionId === "string") forgetSession(sessionId);
  }
}
