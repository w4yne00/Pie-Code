import type { PluginModelContextInput } from "@pi-desktop/plugin-sdk";

type ContextProvider = {
  pluginId: string;
  eligible: () => boolean;
  read: (input: PluginModelContextInput, signal: AbortSignal) => Promise<string | undefined>;
};

const enhancements = "pi.official-enhancements";

type FrozenTurn = {
  overviewModel: string | undefined;
  turnId: string;
  controller: AbortController;
  context: Promise<{ provider: ContextProvider; text: string; revoked?: boolean }[]>;
};

/** Main owns the snapshot and answers each provider attempt from that snapshot.
 * Never refill it: a plugin enabled mid-turn starts on the next turn only. */
export function createPluginModelContext(deps: {
  isDispatchable: (sessionId: string, turnId: string) => boolean;
  projectFor: (sessionId: string) => string | null | undefined;
  inProject: (pluginId: string, projectPath: string | null) => boolean;
  providers: (inScope: (pluginId: string) => boolean) => ContextProvider[];
  projectId: (projectPath: string) => Promise<string | undefined>;
}) {
  const turns = new Map<string, FrozenTurn>();
  const end = (sessionId: string, turnId: string) => {
    const turn = turns.get(sessionId);
    if (turn?.turnId !== turnId) return;
    turns.delete(sessionId);
    turn.controller.abort();
  };

  const read = async (params: Record<string, unknown>) => {
    const { sessionId, turnId, modelKey } = params;
    if (typeof sessionId !== "string" || typeof turnId !== "string" ||
        !deps.isDispatchable(sessionId, turnId)) return [];
    const projectPath = deps.projectFor(sessionId);
    if (projectPath === undefined) return [];
    let frozen = turns.get(sessionId);
    const target = typeof modelKey === "string" && modelKey.length <= 512 ? modelKey : undefined;
    const retry = frozen?.turnId === turnId;
    if (!frozen || !retry) {
      if (frozen) end(sessionId, frozen.turnId);
      const controller = new AbortController();
      const { signal } = controller;
      const inScope = (pluginId: string) => !signal.aborted &&
        deps.isDispatchable(sessionId, turnId) && deps.projectFor(sessionId) === projectPath &&
        deps.inProject(pluginId, projectPath);
      const providers = deps.providers(inScope);
      const context = (async () => {
        const projectId = providers.length && projectPath ? await deps.projectId(projectPath) : undefined;
        const input: PluginModelContextInput = {
          sessionId, turnId,
          ...(projectId ? { projectId } : {}),
          ...(target !== undefined ? { modelKey: target } : {}),
        };
        const results = await Promise.all(providers.map(async (provider) => {
          const text = await provider.read(input, signal);
          return text && provider.eligible() ? { provider, text } : undefined;
        }));
        return results.filter((entry) => entry !== undefined);
      })();
      frozen = { turnId, controller, context, overviewModel: target };
      turns.set(sessionId, frozen);
    }
    // Invalidate before awaiting capture so a concurrent model switch also
    // excludes the overview from any outstanding read. Never revive it.
    if (target !== frozen.overviewModel) frozen.overviewModel = undefined;
    const results = await frozen.context;
    const overview = results.find(({ provider }) => provider.pluginId === enhancements);
    if (retry && overview && !overview.revoked && frozen.overviewModel && overview.provider.eligible()) {
      // Recheck the exact intranet listing, active session and recall switches.
      // A changed answer can only suppress the original, never replace it.
      const current = await overview.provider.read({ sessionId, turnId, modelKey: target }, frozen.controller.signal);
      if (current !== overview.text) frozen.overviewModel = undefined;
    }
    const allowOverview = Boolean(frozen.overviewModel);
    // A permission or scope loss observed in this turn is irreversible here.
    return results.flatMap((entry) => {
      if (entry.revoked || !entry.provider.eligible() || (entry === overview && !allowOverview)) {
        entry.revoked = true;
        return [];
      }
      return [{ pluginId: entry.provider.pluginId, text: entry.text }];
    });
  };

  return { read, end };
}
