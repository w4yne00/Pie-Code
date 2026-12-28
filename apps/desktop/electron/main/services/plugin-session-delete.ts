import { IPC } from "@pi-desktop/shared";
import type { HostProcess } from "../host-process";

export function createPluginSessionDelete({
  getHost,
  confirmDelete,
  acquireSessionOperation,
  closeSessionView,
  onSessionDeleted,
  sendToRenderer,
}: {
  confirmDelete: (host: Pick<HostProcess, "call">, id: string, title: string) => Promise<number | null>;
  getHost: () => Pick<HostProcess, "call"> | null;
  acquireSessionOperation: (sessionId: string) => Promise<() => void>;
  closeSessionView: (sessionId: string) => void;
  onSessionDeleted: (sessionId: string) => Promise<void>;
  sendToRenderer: (channel: string, payload: unknown) => void;
}) {
  return async (pluginId: string, input: Record<string, unknown>): Promise<unknown> => {
    const sessionId = typeof input.sessionId === "string" ? input.sessionId.trim() : undefined;
    const release = await acquireSessionOperation(sessionId ?? "");
    try {
      const host = getHost();
      if (!host) {
        throw Object.assign(new Error("host unavailable"), { code: "UNSUPPORTED" });
      }
      const request = { ...input };
      delete request.artifactRevision;
      const remove = (approval: { artifactRevision?: number }) =>
        host.call<{ deleted?: boolean; reviewTitle?: string }>("plugin.session.delete", { ...request, pluginId, ...approval });
      let result = await remove({});
      if (result.reviewTitle !== undefined) {
        if (!sessionId || host !== getHost()) return { deleted: false };
        const artifactRevision = await confirmDelete(host, sessionId, result.reviewTitle);
        if (artifactRevision === null || host !== getHost()) return { deleted: false };
        result = await remove({ artifactRevision });
      }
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
