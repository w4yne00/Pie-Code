import { catalogs, resolveLocale } from "@pi-desktop/i18n";
import type { BrowserWindow, Dialog, MessageBoxOptions } from "electron";
import { formatHistorySize } from "../../../file-history";
import type { HostProcess } from "../host-process";

type Host = Pick<HostProcess, "call">;
type Usage = { hasWorktree?: boolean; count: number; bytes: number; revision: number; missed: string[]; missedTurns?: (number | null)[]; paused: boolean };


export function desktopHistory(
  getHost: () => Host | null,
  getLocale: () => string,
  getWindow: () => BrowserWindow | null,
  dialog: Pick<Dialog, "showMessageBox">,
) {
  return createSessionHistory({
    getHost, getLocale,
    ask: async options => {
      const parent = getWindow();
      if (!parent || parent.isDestroyed()) return 0;
      return (await dialog.showMessageBox(parent, options)).response;
    },
  });
}

export function createSessionHistory(deps: {
  getHost: () => Host | null;
  getLocale: () => string;
  ask: (options: MessageBoxOptions) => Promise<number>;
}) {
  async function review(host: Host, sessionId: string, deleting: boolean, purgeTitle?: string) {
    if (typeof sessionId !== "string" || !sessionId.trim() || sessionId.startsWith("native-pi:")) {
      throw new Error("Invalid local session");
    }
    const usage = await host.call<Usage>("sessionArtifacts.usage", { sessionId });
    if (![usage.count, usage.bytes, usage.revision].every(n => Number.isSafeInteger(n) && n >= 0)) {
      throw new Error("Invalid file history usage");
    }
    // The sidebar already warns on isolated deletion. A plugin purge has
    // no sidebar dialog and may target a trashed session without metadata.
    const canConfirm = usage.count > 0 || (purgeTitle !== undefined && usage.hasWorktree === true);
    if (deleting && !canConfirm) return usage.revision;
    const { session } = purgeTitle !== undefined
      ? { session: { title: purgeTitle } }
      : await host.call<{ session: { title: string; worktree?: unknown } | null }>("session.getMetadata", { id: sessionId });
    if (!session || deps.getHost() !== host) return null;
    const locale = resolveLocale(deps.getLocale());
    const { common, nav } = catalogs[locale];
    const missed = usage.missed.map((name, index) => {
      const turn = usage.missedTurns?.[index];
      return turn ? `#${turn} · ${name}` : name;
    });
    const paragraphs = [
      nav.historyUsage.replace("{count}", String(usage.count)).replace("{size}", formatHistorySize(usage.bytes, locale)),
      usage.paused && nav.historyPaused,
      missed.length && nav.historyMissed.replace("{files}", () => missed.join("\n")),
      !deleting && usage.count && nav.historyPreserved,
      deleting && (usage.hasWorktree || session.worktree) && catalogs[locale].project.deleteWorktrees,
    ];
    const response = await deps.ask({
      type: canConfirm ? "warning" : "info",
      message: (deleting ? nav.historyDelete : nav.historyManage) + " · " + (session.title || sessionId),
      detail: paragraphs.filter(Boolean).join("\n\n"),
      buttons: canConfirm ? [common.cancel, deleting ? nav.deleteTask : nav.historyClear] : [common.close],
      cancelId: 0, defaultId: 0, noLink: true,
    });
    return response === 1 && canConfirm && deps.getHost() === host ? usage.revision : null;
  }

  return {
    confirmDelete: (host: Host, sessionId: string, purgeTitle?: string) => review(host, sessionId, true, purgeTitle),
    async manage(sessionId: string) {
      const host = deps.getHost();
      if (!host) throw new Error("host unavailable");
      const revision = await review(host, sessionId, false);
      if (revision === null || deps.getHost() !== host) return { cleared: false };
      const result = await host.call<{ cleared: boolean }>("sessionArtifacts.clear", { sessionId, revision });
      if (!result.cleared) throw new Error(catalogs[resolveLocale(deps.getLocale())].nav.historyChanged);
      return result;
    },
  };
}
