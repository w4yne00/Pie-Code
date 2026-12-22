/**
 * Longest suggestion text the host keeps, in characters. Longer text is cut;
 * the composer draws it in one line with an ellipsis either way.
 */
export const PLUGIN_COMPOSER_SUGGESTION_MAX_CHARS = 200;
/** Lifetime of one suggestion when `ttlMs` is omitted, in milliseconds. */
export const PLUGIN_COMPOSER_SUGGESTION_TTL_MS = 120_000;
/** Shortest and longest lifetime a caller may ask for, in milliseconds. */
export const PLUGIN_COMPOSER_SUGGESTION_TTL_MIN_MS = 1_000;
export const PLUGIN_COMPOSER_SUGGESTION_TTL_MAX_MS = 600_000;

/**
 * `pi.composer.suggest`: one dismissible line the composer shows in its
 * placeholder layer while the draft is empty (`composer.suggest`).
 */
export type PluginComposerSuggestInput = {
  readonly sessionId: string;
  /** The turn the suggestion belongs to; an older turn that already ran is stale. */
  readonly turnId?: string;
  readonly text: string;
  readonly ttlMs?: number;
};

export const PLUGIN_COMPOSER_SUGGESTION_REFUSALS = [
  "session-not-visible",
  "draft-not-empty",
  "stale-turn",
  "replaced",
  "unsupported",
] as const;

export type PluginComposerSuggestionRefusal =
  (typeof PLUGIN_COMPOSER_SUGGESTION_REFUSALS)[number];

export type PluginComposerSuggestResult =
  | { readonly shown: true }
  | { readonly shown: false; readonly reason: PluginComposerSuggestionRefusal };

/** `pi.composer.clearSuggestion`: drop this plugin's offers, optionally scoped to one session. */
export type PluginComposerClearSuggestionInput = { readonly sessionId?: string };

export type PluginComposerSuggestionTargetInput = {
  sessionId: string;
  turnId: string;
  retainForSession?: boolean;
  replaceRequestId?: string;
};

export type PluginComposerSuggestCandidatesInput = {
  target: string;
  candidates: readonly string[];
  ttlMs?: number;
  controls?: { navigate?: boolean; regenerate?: boolean };
};
