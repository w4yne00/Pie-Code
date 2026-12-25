import type { StoreApi } from "zustand";
import { api } from "../../lib/api";
import { isRemoteSession } from "../../lib/remote-session-safety";
import type { AppState } from "../app-state";

/** A replacement renderer missed earlier status events, including a queued model.
 * Read only live Desktop turns and never delay startup on a busy Sidecar. */
export function restoreRunningSessionStatuses(store: StoreApi<AppState>, isCurrent: () => boolean) {
  const { sessions, runningSessions, agentStatuses } = store.getState();
  for (const session of sessions) {
    const { id } = session;
    if (!runningSessions[id] || agentStatuses[id] || session.source !== "desktop" ||
        session.remoteWorkspace || isRemoteSession(session)) continue;
    void restoreStatus(store, id, isCurrent);
  }
}

async function restoreStatus(store: StoreApi<AppState>, id: string, isCurrent: () => boolean) {
  // Checking only the final running flag misses a stop immediately followed
  // by another start in the same session. Live events always win this race.
  let superseded = false;
  const unsubscribe = store.subscribe(state => {
    if (!state.runningSessions[id] || state.agentStatuses[id]) superseded = true;
  });
  try {
    const snapshot = await api.getStatus(id).catch(() => undefined);
    const status = snapshot?.status;
    if (superseded || !isCurrent() || !status?.isRunning || status.sessionId !== id ||
        !status.currentTurnId || (status.modelSwitch && status.modelSwitch.turnId !== status.currentTurnId)) return;
    store.setState(state => ({ agentStatuses: { ...state.agentStatuses, [id]: status } }));
  } finally {
    unsubscribe();
  }
}
