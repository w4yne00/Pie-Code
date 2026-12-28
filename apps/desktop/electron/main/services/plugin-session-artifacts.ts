import type { HostProcess } from "../host-process";
import type { PluginHostServices } from "../plugin-runtime";

export const artifactChannels = ["session.artifacts.list", "session.artifacts.preview", "session.artifacts.reveal", "session.artifacts.saveAs"];

export type ArtifactDependencies = {
  getHost: () => Pick<HostProcess, "call"> | null;
  acceptsSender?: (senderId: number, sessionId: string, pluginId: string) => boolean;
  getSelectionRevision: () => number;
  chooseCopy: (name: string) => Promise<string | undefined>;
  reveal: (path: string) => void;
};

function fail(code: string): never {
  throw Object.assign(new Error(`Session artifact request rejected: ${code}`), { code });
}

export async function invokeArtifact(
  services: PluginHostServices,
  pluginId: string,
  api: string,
  input: unknown,
  checkPermission: (permission: string) => void,
  requestAccess: (permission: string) => Promise<void> | undefined,
  senderId?: number,
) {
  const deps = services.artifacts;
  const host = deps?.getHost();
  if (!deps || !host || !artifactChannels.includes(api)) fail("UNSUPPORTED");
  const revision = deps.getSelectionRevision();
  const sessionId = services.getActiveSession?.()?.sessionId;
  if (!sessionId) fail("STALE_SESSION");
  const checkSelection = () => {
    const selected = services.getActiveSession?.();
    if (selected?.sessionId !== sessionId || revision !== deps.getSelectionRevision() ||
        host !== deps.getHost() || (senderId !== undefined && !deps.acceptsSender?.(senderId, sessionId, pluginId))) {
      fail("STALE_SESSION");
    }
    const project = services.getWorkspacePathForSession?.(sessionId);
    if (!services.isPluginActiveInProject?.(pluginId) ||
        services.pluginActiveInProject?.(pluginId, selected.projectPath) === false ||
        (project && services.pluginActiveInProject?.(pluginId, project) === false)) fail("PERMISSION_DENIED");
  };
  checkSelection();
  if (!input || typeof input !== "object" || Array.isArray(input)) fail("INVALID_PARAMS");
  const { expectedSessionId, ...params } = input as Record<string, unknown>;
  if (expectedSessionId !== sessionId) fail("STALE_SESSION");
  const list = api === "session.artifacts.list";
  const limits = new Map([["limit", 200], ["recentTurns", 1000], ["beforeRevision", Number.MAX_SAFE_INTEGER]]);
  if (list) {
    for (const [key, value] of Object.entries(params)) {
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > (limits.get(key) ?? 0)) fail("INVALID_PARAMS");
    }
  } else if (Object.keys(params).length !== 1 || typeof params.versionId !== "string" ||
      !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(params.versionId)) fail("INVALID_PARAMS");
  const required = ["session.artifacts.read"];
  if (api === "session.artifacts.preview" || api === "session.artifacts.saveAs") required.push("session.artifacts.preview");
  for (const permission of required) {
    const decision = requestAccess(permission);
    if (decision) await decision;
    checkSelection();
    checkPermission(permission);
  }
  const guard = () => {
    checkSelection();
    required.forEach(checkPermission);
  };
  const call = async (method: string, extra?: Record<string, string>) => {
    guard();
    const value = await host.call<Record<string, unknown>>(`sessionArtifacts.${method}`, { ...params, ...extra, sessionId });
    guard();
    return value;
  };
  let result: unknown;
  if (api === "session.artifacts.reveal") {
    const target = await call("target");
    if (typeof target.path !== "string") return { unavailable: "notFound" };
    guard();
    deps.reveal(target.path);
    result = { revealed: true };
  } else if (api === "session.artifacts.saveAs") {
    const metadata = await call("name");
    if (typeof metadata.name !== "string") return { unavailable: "notFound" };
    guard();
    const destination = await deps.chooseCopy(metadata.name);
    guard();
    result = destination ? await call("saveCopy", { destination }) : { saved: false };
  } else {
    result = await call(list ? "list" : "preview");
  }
  guard();
  services.audit?.({ pluginId, api, ok: true, ts: Date.now() });
  return result;
}

export function artifactAnnouncements(
  active: () => { sessionId: string } | null,
  broadcast: (name: string, payload: unknown) => void,
) {
  return (payload: { sessionId: string; revision: number }) => {
    if (payload?.sessionId && payload.sessionId === active()?.sessionId && Number.isSafeInteger(payload.revision) && payload.revision >= 0) {
      broadcast("session:artifactsChanged", { sessionId: payload.sessionId, revision: payload.revision });
    }
  };
}
