import { IPC } from "@pi-desktop/shared";
import type { HostProcess } from "../host-process";

export function createPluginSessionDelete({
  getHost,
  acquireSessionOperation,
  closeSessionView,
  onSessionDeleted,
  sendToRenderer,
}: {
  getHost: () => Pick<HostProcess, "call"> | null;
  acquireSessionOperation: (sessionId: string) => Promise<() => void>;
  closeSessionView: (sessionId: string) => void;
  onSessionDeleted: (sessionId: string) => Promise<void>;
  sendToRenderer: (channel: string, payload: unknown) => void;
}) {
  return async (pluginId: string, input: Record<string, unknown>): Promise<unknown> => {
    const sessionId = typeof input.sessionId === "string" ? input.sessionId : undefined;
    const release = await acquireSessionOperation(sessionId ?? "");
    try {
      const host = getHost();
      if (!host) {
        throw Object.assign(new Error("host unavailable"), { code: "UNSUPPORTED" });
      }
      const result = await host.call<{ deleted?: boolean }>("plugin.session.delete", { ...input, pluginId });
      if (result?.deleted === true) {
        if (sessionId) {
          closeSessionView(sessionId);
          await onSessionDeleted(sessionId);
        }
        sendToRenderer(IPC.event.sessionsChanged, { reason: "plugin.session.delete", pluginId, ...(sessionId ? { sessionId } : {}) });
      }
      return result;
    } finally {
      release();
    }
  };
}
