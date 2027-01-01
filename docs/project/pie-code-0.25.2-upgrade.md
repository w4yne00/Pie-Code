# Issue #119 local recovery evidence

2026-12-28 · [Offline overlay and rollback procedure](../spec/06-delivery/kylin-arm64-upgrade-0252.md)

Base and old Host source: `a850c7bae54e59266653fe8b96eb33aaf7e0c60d`
(Pie 0.25.0, schema 34). Local debug Host SHA-256:
`74bfdf65400538d926ecf1b23bd0878a0e6e21b94f19e6d1638705d8bbdedef2`.
Darwin arm64, Node 26.15.0, Python 3.9.6. The scripts ran from the
uncommitted task worktree. All profiles and projects were synthetic.
No provider requests or real user profiles were needed.

## Reproduce the historical v35 rehearsal

Use the repository toolchain and shared dependencies at `6081e294b`.
Save a separate v34 Host executable before building the integrated v35
Host. Set `OLD_HOST` and `NEW_HOST` to their absolute paths on the test
platform. The [0.25.2 acceptance record](pie-code-0.25.2-kylin-acceptance.md)
covers the newer v38 candidate.

```bash
pnpm --filter @pi-desktop/shared build
python3 -B scripts/e2e/test_kylin_profile.py
node --test apps/desktop/test/renderer-branding.test.mjs apps/desktop/test/fonts.test.mjs apps/desktop/test/sidebar-recent-sessions.test.mjs scripts/e2e/kylin-upgrade-plugin.test.mjs
PI_DESKTOP_HOST_BIN="$OLD_HOST" node scripts/e2e-storage-migration.mjs
node scripts/e2e-kylin-upgrade-0252.mjs "$OLD_HOST" --rehearse-v34
# Integrated candidate
node scripts/e2e-kylin-upgrade-0252.mjs "$OLD_HOST" "$NEW_HOST"
```

| Check | Observed locally |
| --- | --- |
| Cold profile tests | 6 passed. Includes failed staging, interruption after moving a live tree aside, retry, preservation of newer files, backup tampering, locks, WAL, wrong schema, unfinished migration and overlapping paths. |
| Renderer and plugin tests | 17 passed. Covers Pie branding, font fallback and preferences, recent-session ordering and pagination, plugin private data. |
| Existing storage migration | Passed conflict rejection, verified copy, Rust relocation, restart and source preservation. |
| v34-only rehearsal | Passed. Real Host RPC seeded a model, synthetic credential, project session and message pair, user plugin with a revoked grant, project-restricted Skill and bundled Office plugin. The storage copier stopped before relocation and retried the same job. After a forced Host exit following handshake, restart preserved the settings, scopes, mode file, browser marker, message rows and project file. A fresh session survived restart. Restore matched the cold database SHA-256 before reopening with the old Host, excluded the new session and left the original pre-relocation database unchanged. |
| Negative control | Supplying v34 as both binaries without rehearsal mode failed the expected-v35 assertion. |
| Integrated v35 rehearsal | Passed on Darwin arm64 with the old Host above and debug Host SHA-256 `7bde60b800ae77965ddacb433d57de8aa680dc5faab97054e67e0d3a903775b2`. Verified relocated storage, recovery after process termination, old messages, continued old-session exclusion, new-session delivery and cold v34 restore. |
| Failed schema transaction | Passed. Injected a conflicting object at the last DDL step, checked rollback, removed the conflict and retried successfully. |

## Open release gates

Record the committed candidate and base with the PR validation results.
The forced exit occurs after handshake, outside the schema transaction.
A browser file marker and a custom mode document prove byte retention only.

The isolated ARM64 UTM guest booted Kylin Desktop V10 SP1 2403 into UKUI
with glibc 2.31. The official 0.25.0 package matched the #84 SHA-256
before and after transfer to read-only media. Record actual package
installation, UKUI, overlay, rollback, Office and egress evidence separately
from the cross-version Host rehearsal.
