# ADR: Opt-in bounded delegation

- Status: Accepted
- Related: ADR 0062, ADR 0089, ADR 0279, Pie Code #142

## Context

Automatically available delegation and a limit of ten workers can exceed the
capacity of an intranet model. A failed process also cannot safely replay a
queued task that may write files without a fresh request.

## Decision

Delegation is enabled explicitly in settings and limited to two active workers
per session. Accepted excess tasks wait in the runtime's queue. Task lifecycle
controls include both queued and active workers. The existing Task transcript
records `queued`; on restart it is treated as interrupted and becomes eligible
for an explicit resume using the original task brief. Nothing is replayed
automatically. The existing Host permission path and explicit model and
permission selections remain authoritative.

## Consequences

Existing installations must enable delegation before a new prompt can use it.
The limit is per session, so operators still need to consider simultaneous
sessions when sizing a model service. A process failure may interrupt queued
work; the user can request its continuation rather than risk surprise writes.

## Alternatives

Reject excess tasks: this forces callers to retry and does not provide the
requested queue. Automatically replay queued tasks on restart: rejected because
the user may no longer expect their file or model side effects.
