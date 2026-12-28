# ADR: Keep delivered versions with their originating Pie Code session

- Status: Accepted for the 0.25.2 integration candidate

Related decisions cover
[review snapshots](0043-message-owned-review-snapshots-and-rollback.md),
[background continuations](opt-in-background-job-continuation.md) and
[File Manager session ownership](session-owned-file-manager-pages.md).

## Context

A project can be shared by unrelated conversations. Neither a directory
scan nor the last tool to mention a path establishes which bytes a user
received. Review has a different lifetime and may roll back an edit.
Importing the upstream schema sequence would also bring unrelated changes
to a fork whose existing users have schema 34.

## Decision

Adapt the session artifacts implementation from PI-Desktop v0.25.2
(`b24bb2ab77b6e69bc15be2bae28c7218ed73fe8e`, including the original
capture work in `81c33ca40` and continuation fix in `ae95961b1`).
Upgrade directly from Pie v34 to v35. The Host enrolls sessions on insert
and leaves historical transcripts and eligibility untouched. It owns
metadata, immutable objects and the per-command output directory.

The approved local tool invocation pins the physical turn, user request
and call. Main forwards the trusted background request identity at turn
admission. Native edits use a verified Review postimage. A command can
deliver through its own output directory, or the agent can explicitly
present an authorized file. Inferring writes from command text or stdout
would attribute files without proof.

The public bridge checks the selected session, project, sender and read
grant. Preview and export also need a separate grant for retained bytes.
Main owns file selection and confirmation dialogs. The File Manager can
still browse project files if the user declines history access. Preserve
an independently installed File Manager even when the bundled build is
newer, since an upgrade must not replace that choice or transfer consent.

## Consequences

A session retains independent versions across overwrites, archival and
restart. Objects with identical bytes share space only within that session.
Manual cleanup costs a confirmation and a revision check. A session may
use additional disk until the user clears history or deletes the session.
No quota silently expires retained versions. A 16 MiB per-object safety
bound and a 2 MiB bridge preview bound limit memory. The managed output
location remains distinct from the retained copy. Unmanaged shell writes,
remote tools and ordinary reads are outside automatic collection.

A cold backup and the matched old package are required for rollback.
See the [upgrade procedure](../spec/06-delivery/kylin-arm64-upgrade-0252.md).
