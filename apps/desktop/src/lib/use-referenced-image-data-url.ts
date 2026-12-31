import { useEffect, useRef, useState } from "react";
import { sessionAllows } from "./remote-session-safety";
import { useSlotSessionId } from "../plugins/renderer-slots/use-slots";
import { api } from "./api";
import { useAppStore } from "../stores/app-store";

/**
 * Module-level cache lets revisited messages display immediately while the
 * file is revalidated. The key includes session, workspace and MIME context
 * so cached bytes stay scoped to the request that produced them.
 */
const dataUrlCache = new Map<string, string>();
const DATA_URL_CACHE_ENTRIES = 50;
const DATA_URL_CACHE_MAX_BYTES = 40 * 1024 * 1024;
let dataUrlCacheBytes = 0;
const imageListeners = new Map<string, Set<(dataUrl: string | null) => void>>();
const latestImageRequests = new Map<string, number>();
let imageRequestSequence = 0;

function cacheKey(workspaceRoot: string | null, ref: string, mimeType?: string): string {
  return `${workspaceRoot ?? ""}\u0000${ref}\u0000${mimeType ?? ""}`;
}

function rememberDataUrl(key: string, dataUrl: string) {
  const existing = dataUrlCache.get(key);
  if (existing !== undefined) {
    dataUrlCacheBytes -= existing.length;
    dataUrlCache.delete(key);
  }
  dataUrlCacheBytes += dataUrl.length;
  dataUrlCache.set(key, dataUrl);
  while (
    dataUrlCache.size > DATA_URL_CACHE_ENTRIES ||
    dataUrlCacheBytes > DATA_URL_CACHE_MAX_BYTES
  ) {
    const oldest = dataUrlCache.keys().next().value;
    if (oldest === undefined) break;
    const value = dataUrlCache.get(oldest);
    if (value !== undefined) dataUrlCacheBytes -= value.length;
    dataUrlCache.delete(oldest);
  }
}

function forgetDataUrl(key: string) {
  const existing = dataUrlCache.get(key);
  if (existing === undefined) return;
  dataUrlCacheBytes -= existing.length;
  dataUrlCache.delete(key);
}

/**
 * Load a contained image ref into a bounded data URL. Host containment
 * (workspace, scratch, attachments) is the gate; failures resolve to null.
 */
export function useReferencedImageDataUrl(
  ref: string | null | undefined,
  mimeType?: string,
): string | null {
  const paneSessionId = useSlotSessionId();
  const sessionId = useAppStore((s) => paneSessionId || s.activeSessionId);
  const paneActive = useAppStore((s) => !paneSessionId || paneSessionId === s.activeSessionId);
  const paneSelecting = useAppStore((s) => Boolean(paneSessionId && s.activeSessionId === paneSessionId && s.selectingSessionId === paneSessionId));
  const localToolsAllowed = useAppStore((s) => {
    const id = paneSessionId || s.activeSessionId;
    return sessionAllows(s.sessions.find((item) => item.id === id) ?? (id?.startsWith("remote:") ? { id } : undefined), "canUseLocalTools");
  });
  const workspaceRoot = useAppStore((s) => localToolsAllowed ? s.workspace?.path ?? null : null);
  const normalizedRef = typeof ref === "string" ? ref.trim() : "";
  const requestedKey = localToolsAllowed && normalizedRef && !/^(?:https?|data|blob):/i.test(normalizedRef)
    ? cacheKey(sessionId ? `${workspaceRoot ?? ""}:${sessionId}` : workspaceRoot, normalizedRef, mimeType)
    : null;
  const [resolved, setResolved] = useState<{ key: string; dataUrl: string | null }>({
    key: "", dataUrl: null,
  });
  const lastRequestedKey = useRef<string | null>(null);
  const wasPaneSelecting = useRef(false);
  useEffect(() => {
    if (!requestedKey) {
      lastRequestedKey.current = null;
      setResolved({ key: "", dataUrl: null });
      return;
    }
    const cached = dataUrlCache.get(requestedKey);
    setResolved({ key: requestedKey, dataUrl: cached ?? null });
    const listeners = imageListeners.get(requestedKey) ?? new Set();
    const update = (dataUrl: string | null) => setResolved({ key: requestedKey, dataUrl });
    listeners.add(update);
    imageListeners.set(requestedKey, listeners);
    return () => {
      listeners.delete(update);
      if (listeners.size === 0) {
        imageListeners.delete(requestedKey);
        latestImageRequests.delete(requestedKey);
      }
    };
  }, [requestedKey]);
  useEffect(() => {
    const selectionFinished = wasPaneSelecting.current && !paneSelecting;
    wasPaneSelecting.current = paneSelecting;
    if (!requestedKey) return;
    if ((!paneActive || selectionFinished) && lastRequestedKey.current === requestedKey) return;
    lastRequestedKey.current = requestedKey;
    const request = ++imageRequestSequence;
    latestImageRequests.set(requestedKey, request);
    const finish = (next: string | null) => {
      if (latestImageRequests.get(requestedKey) !== request) return;
      latestImageRequests.delete(requestedKey);
      if (next) rememberDataUrl(requestedKey, next);
      else forgetDataUrl(requestedKey);
      imageListeners.get(requestedKey)?.forEach((listener) => listener(next));
    };
    void api
      .fsReadImageDataUrl(normalizedRef, mimeType, sessionId)
      .then((result) => {
        const next = result.kind === "image" && result.dataUrl ? result.dataUrl : null;
        finish(next);
      })
      .catch(() => finish(null));
  }, [requestedKey, normalizedRef, mimeType, sessionId, paneActive, paneSelecting]);
  if (!requestedKey) return null;
  const cached = dataUrlCache.get(requestedKey);
  return cached ?? (resolved.key === requestedKey ? resolved.dataUrl : null);
}
