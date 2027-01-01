# ADR: Project-scoped grants for shared secondary folders

- Status: Implemented candidate (Pie Code #143)
- Amends: [ADR 0249](0249-chatgpt-style-logical-project-groups.md)

## Context

A local folder may contain files that several projects need without owning
any of their conversations. Assigning a second owner to a path would make
session lookup, project removal, and project memory ambiguous. Upstream
[PR 2847](https://github.com/vastsa/PI-Desktop/pull/2847) separates primary
ownership from membership in a project's workspace. It also allows a primary
to be borrowed and gives a registered secondary folder workspace access.
Pie requires exclusive project folders and a separate consent decision in
each participating project.

## Decision

Store shared folder registrations and their allow or deny state in each
Host-owned project group, separate from its ordered exclusive roots. A shared
folder neither owns a project row nor becomes a session's own workspace.
Prevent overlap with exclusive roots or with different shared paths. File tools
resolve grants from the originating session's group. Missing and revoked grants
reject access to registered shared folders before normal external permissions.

Keep the existing path-bound session and delete contracts. Project removal
clears its grants and file history while preserving other groups and workspace
files. Profile relocation moves grants with the project group and checks that
remapped folders preserve their identities. Use Pie schema v38 to fence older
builds that cannot enforce shared grant decisions.

## Consequences

Existing group and session IDs stay valid. Projects can share working files
while preserving independent histories and instructions. Existing files must
be in a dedicated folder outside exclusive project roots. Grants are local
file tool permissions. Plugin capabilities, remote workspaces and arbitrary
shell execution keep their own permission rules.
