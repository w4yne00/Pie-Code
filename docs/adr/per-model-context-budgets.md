# ADR: Per-model context budgets

- Status: Accepted (Pie Code #137)
- Amends: ADR 0061 and ADR 0064's model-derived-only budget policy

## Context

Intranet gateways can impose a lower practical input limit than the published
model window. A single derived threshold cannot express that limit or a
separate point at which the user wants compaction to begin.

## Decision

Optional token counts on each provider/model binding set the request input
hard limit and the automatic-compaction threshold independently. The existing
derived hard limit remains a ceiling, including output headroom; the threshold
is capped at the effective hard limit. Missing values retain the former derived
defaults, except that a published window smaller than a user-pinned window now
also caps the derived guard, matching the existing output safety ceiling. The
Composer exposes both values and a reset action for editable
providers; switching models uses the selected binding.
The request guard uses local token estimates; generic providers do not expose
an authoritative tokenizer, so their actual input count can differ and may
exceed the configured value. The Composer states this limitation.

## Consequences

Existing JSON remains readable without a database migration. New values survive
restart and are propagated to the runtime with model configuration. An older
application can discard the extra JSON keys when it rewrites the provider;
rollback therefore needs a profile backup. Changes affect future requests;
existing requests keep their existing runtime configuration. An alternative
single global setting was rejected because models and endpoints have different
capacities and it would couple unrelated model choices.
