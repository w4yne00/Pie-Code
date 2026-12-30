# ADR: Preserve promoted queue delivery until its transcript append persists

- Status: Accepted for the 0.25.2 integration candidate
- Issues: #134, parent #118
- Amends: ADR 0213 (persisted Host-owned turn queue), ADR 0265 (priority block
  and row actions)

## Context

Send now promotes a queued prompt and delivers it through the Host's steering
channel. Removing the queue row when steering accepts loses the input if the
process stops before the user row reaches the transcript, while leaving the
row unmarked can deliver it twice after a crash or duplicate the turn at the
next boundary. The Desktop also never attached restored queues as a
controller, so queued work could stay held after a restart.

Pie Code 0.25.2 keeps immediate steering and archived answer versions. Upstream
0.25.2 removed answer versions and introduced a two-second quiet window; neither
is adopted here.

## Decision

1. Schema v36 adds nullable `turn_queue.steer_attempted` and
   `turn_queue.steering_message_id`, backed up from v35 before migration.
   Promotion mints a UUID steering message id persisted in
   `turn_queue.steering_message_id` (an in-memory store used by isolated hosts
   falls back to a fresh UUID) independent of the queue row id and client
   message id, assigns a missing user message id from the row id, and starts
   `steer_attempted = 0`. `session.queueSteerAttempt` records whether steering
   actually began.
2. Main validates and reuses that steering message id through a trusted
   in-process marker; the renderer cannot supply it. A steering attempt rejected
   before acceptance clears the marker so the row runs at the next boundary. A
   transport failure or accepted steering keeps it, so the row restores
   conservatively.
3. A temporary local alternative — a renderer-only wait list or an
   `answer_versions` side table — is rejected: it moves state out of the Host,
   loses durability across retries, and conflicts with the frozen ownership
   boundary in ADR 0213.
4. The Host keeps a promoted row queued until its steering transcript append
   lands and `user_message_persisted` arrives. The Desktop outbox exposes
   pending-append lookup and a settlement callback to reconcile. A pending
   append blocks attach until it settles; if the append fails, the row stays
   held for manual recovery. A duplicate id or remapped receipt does not
   confirm the delivery; the row stays uncertain until reconciliation.
   Once the runtime accepts a row, the next eligible row can steer into the
   same turn in click order. Each append receipt releases only its own row.
5. Restored promoted rows reconcile on controller attach against
   `session.containsMessage(messageId)`. A known id conflict sets the nullable
   attempt marker to NULL and keeps the minted id. An unrelated transcript
   entry or late receipt under that id cannot resolve the conflict. This reuses
   the manual recovery path without a schema migration. For an attempted
   delivery with no known conflict, a matching row is removed without
   re-running the input. A pre-v36 row has no server-minted identity and stays
   uncertain for manual confirmation. Uncertain rows show Check before resending
   (`chat.sendNowUncertain`), keep Remove available, and hold the session's queue
   until removed; removing the last uncertain row reconciles before resuming.
   The local Desktop attaches the visible chat session when it refreshes its
   queue.
6. Immediate send, steered TaskWait/wake behavior, cancel/abort semantics,
   answer versions and existing FIFO boundary delivery remain unchanged.

## Consequences

- Send now is delivered once or surfaced as uncertain; it is not silently lost
  on a crash between steering acceptance and transcript persistence.
- Queue recovery now requires the local renderer refresh to attach the visible
  chat session as the owner; restored rows no longer stay held forever.
- `session.queueList` exposes `steerAttempted`/`steeringMessageId`, and the
  queue IPC list request accepts `attach`. `QueuedTurnSummary` gains
  `deliveryUncertain`. No RACP protocol version changes.
- The migration is additive and reversible only by restoring the v35 backup.

## Alternatives

- Keep the old remove-on-accept behavior: rejected; it loses accepted steering
  input on a crash and duplicates on retries.
- Treat every restored promoted row as delivered: rejected; it cannot tell a
  crash before persistence from a durable delivery, losing input.
- Adopt upstream's quiet window and answer-version removal: rejected; both are
  explicitly out of scope for Pie Code 0.25.2.
