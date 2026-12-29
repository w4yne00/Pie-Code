# ADR: Explicit plugin copy selection in Pie

## Status

Implemented candidate

Amends decision 4 of [ADR 0241](0241-vendored-updatable-file-view-plugin.md#decision) for Pie Code #125.

## Context

A newer bundled release can replace a customized install without the user's
knowledge. Version order also says nothing about Pie-specific functionality.

## Decision

Keep the installed copy by default. Stage a source choice in the existing Host
registry and apply it at startup. A live swap would require coordinating every
loaded view, tool and service with the new permission set.

The active row retains its old shape with optional fields. A bundled row can
hold a dormant installed record which stays inside Host Core. Project scope,
enablement and settings follow the ID. A different filesystem policy cannot
inherit file grants during a switch. Revocations also apply to the dormant
copy. Temporary File Manager consent belongs to the loaded plugin. The
bundled view uses custom messages for local files, so Main checks workspace
read consent before dispatch as well as at the SDK boundary. This leaves the
vendored plugin unchanged and keeps unrelated plugins on their existing API.

## Consequences

This costs a restart and shared settings can still have incompatible meanings
between releases. Switch back through Installed to recover the previous code.
For application downgrade, [restore the matching closed-profile backup and old package](../spec/06-delivery/kylin-arm64-upgrade-0252.md#roll-back-as-a-pair). Older hosts do not retain the new fields.
