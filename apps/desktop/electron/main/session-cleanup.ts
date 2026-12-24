import type { AgentSidecar } from "./agent-sidecar";
import type { Logger } from "./logger";

export async function disposeDeletedSessionRuntime(
  sidecar: AgentSidecar | null,
  sessionId: string,
  logger: Pick<Logger, "app">,
): Promise<void> {
  if (!sidecar) return;
  sidecar.clearProjectInstructionRoot(sessionId);
  sidecar.clearVendorAuthBindings(sessionId);
  try {
    await sidecar.call("agent.disposeSession", { sessionId });
  } catch (error) {
    logger.app("session", "warn", "deleted session runtime cleanup failed", { sessionId, data: String(error) });
  }
}
