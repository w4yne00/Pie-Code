import { CATALOG_DEFAULT_CONTEXT_WINDOW, CATALOG_DEFAULT_MAX_TOKENS } from "./model-catalog.js";

/**
 * Tokens held back from the context window for the summary prompt and the
 * model's own output. The default threshold is derived from the active model's
 * window, and this floor reproduces the reserve that
 * used to be the default setting, so the hard safety boundary is unchanged.
 */
export const COMPACTION_RESERVE_FLOOR_TOKENS = 16_384;
/**
 * Retained-tail target as a share of the safe budget, bounded so a 32K window
 * still keeps a usable tail and a 1M window does not carry the whole session
 * forward. A single fixed token count cannot serve both.
 */
export const COMPACTION_KEEP_RECENT_RATIO = 0.2;
export const COMPACTION_MIN_KEEP_RECENT_TOKENS = 8_000;
export const COMPACTION_MAX_KEEP_RECENT_TOKENS = 64_000;
/**
 * Cap on the user messages carried across a compaction boundary, matching
 * Codex's `COMPACT_USER_MESSAGE_MAX_TOKENS`. Clamped against the safe budget so
 * a small model window is not filled by retention alone.
 */
export const COMPACTION_RETAINED_USER_MESSAGE_MAX_TOKENS = 20_000;

/** Context limits derived from the active model's window.
 *
 * `hardLimit` is the safety boundary: the next provider request must not be
 * issued while the context is at or above it. Automatic compaction defaults to
 * 90% of that budget, inline at the next turn boundary; there is no
 * off-critical-path variant.
 */
export type ContextBudget = {
  /** Estimated tokens in the reconstructed model context. */
  tokens: number;
  /** Point where an uncompacted provider request is no longer allowed. */
  hardLimit: number;
  /** Tokens reserved for the request's own prompt and output. */
  requestHeadroom: number;
  /** Approximate recent-context tokens a checkpoint should retain. */
  keepRecentTokens: number;
  /** User-selected automatic compaction point, when configured. */
  autoCompactAt?: number;
};

/** Fraction of the safe request budget that starts automatic compaction. */
export const AUTO_COMPACTION_TRIGGER_RATIO = 0.9;

/**
 * Start compaction before the hard boundary so estimator drift and one-turn
 * growth do not leave the provider request as the first overflow detector.
 */
export function automaticCompactionThresholdFor(
  budget: Pick<ContextBudget, "hardLimit" | "autoCompactAt">,
): number {
  if (budget.autoCompactAt !== undefined) return budget.autoCompactAt;
  return Math.max(1, Math.floor(budget.hardLimit * AUTO_COMPACTION_TRIGGER_RATIO));
}

/**
 * The only model facts the budget depends on. Kept structural and optional so a
 * pi-ai `Model` passes directly, while a catalog entry that never reported a
 * window still falls back to the package defaults instead of producing NaN.
 */
export type ContextBudgetModel = {
  contextWindow?: number;
  catalogContextWindow?: number;
  maxTokens?: number;
  requestBudget?: number;
  compactionThreshold?: number;
};

/** Thresholds only, for callers that already know their own token count. */
export type ContextBudgetLimits = Omit<ContextBudget, "tokens">;

/**
 * Derive the safety thresholds for a model window, without estimating tokens.
 *
 * Headroom is the larger of the reserve floor, the model's own output budget,
 * and 5% of the window: a model that can emit 32K tokens needs at least that
 * much room, and a very large window needs proportionally more than the floor.
 * Every bound is clamped so a pathologically small window still yields a
 * positive limit rather than zero or a negative one.
 */
export function contextBudgetLimitsFor(
  model: ContextBudgetModel,
): ContextBudgetLimits {
  const configuredWindow = Math.max(
    1,
    Math.round(model.contextWindow || CATALOG_DEFAULT_CONTEXT_WINDOW),
  );
  const contextWindow = model.catalogContextWindow && Number.isFinite(model.catalogContextWindow) && model.catalogContextWindow > 0
    ? Math.min(configuredWindow, Math.max(1, Math.round(model.catalogContextWindow)))
    : configuredWindow;
  const modelOutputBudget = Math.min(
    Math.max(1, Math.round(model.maxTokens || CATALOG_DEFAULT_MAX_TOKENS)),
    Math.max(1, Math.floor(contextWindow * 0.25)),
  );
  const reserveFloor = Math.min(
    COMPACTION_RESERVE_FLOOR_TOKENS,
    Math.max(1, Math.floor(contextWindow * 0.5)),
  );
  const requestHeadroom = Math.min(
    contextWindow - 1,
    Math.max(reserveFloor, modelOutputBudget, Math.ceil(contextWindow * 0.05)),
  );
  const safeLimit = Math.max(1, contextWindow - requestHeadroom);
  const hardLimit = model.requestBudget !== undefined && Number.isSafeInteger(model.requestBudget) && model.requestBudget > 0
    ? Math.min(safeLimit, model.requestBudget)
    : safeLimit;
  const keepRecentTokens = Math.min(
    Math.max(
      COMPACTION_MIN_KEEP_RECENT_TOKENS,
      Math.min(
        COMPACTION_MAX_KEEP_RECENT_TOKENS,
        Math.floor(hardLimit * COMPACTION_KEEP_RECENT_RATIO),
      ),
    ),
    // A retained tail wider than half the safe budget would leave the summary
    // no room, so the min/max clamp above never wins on a small window.
    Math.max(1, Math.floor(hardLimit * 0.5)),
  );
  const autoCompactAt = model.compactionThreshold !== undefined && Number.isSafeInteger(model.compactionThreshold) && model.compactionThreshold > 0
    ? Math.min(hardLimit, model.compactionThreshold)
    : undefined;
  return { hardLimit, requestHeadroom, keepRecentTokens, ...(autoCompactAt === undefined ? {} : { autoCompactAt }) };
}
