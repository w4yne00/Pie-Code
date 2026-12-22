# ADR: Bound Official Enhancements data and transport

- Status: Accepted
- Date: 2026-12-22

## Context

Pie Code upgrades its bundled Official Enhancements plugin to 0.14.1. The
release must preserve recorded grants and a readable legacy memory snapshot,
and its background completions must stay on configured intranet models.

## Decision

Keep recorded grants during bundled-plugin reconciliation and require an
explicit grant for permissions introduced on upgrade. Check intranet model
eligibility in the host and pin DNS answers in the completion transport.
Reject public addresses, mixed answers, redirects and adapters whose requests
cannot use this transport.

Read the old memory document until the first successful write to the new
file. Keep pending user proposals separate from active records and require
confirmation. Permit automatic compaction only when AI writes are enabled and
the validated replacement preserves source text verbatim.

## Consequences

An older build can reopen the original snapshot. Each format retains its own
subsequent edits. Existing installations must explicitly grant new trusted
extensions. Intranet completions require a direct route to the configured
endpoint and use normal TLS verification.
