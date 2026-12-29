# Kylin ARM64 qualification of Log Viewer 0.2.1

**Hold for [#128](https://github.com/w4yne00/Pie-Code/issues/128).** Do not
redistribute this candidate, even disabled. No license grant was identified
and the engine does not enforce selected-file access. The ARM64 DEB check
rejects the plugin ID in the extracted builtin directory pending review.
This does not change user installations, grants or settings.

## [#118](https://github.com/w4yne00/Pie-Code/issues/118) viewer acceptance

| Requirement | Status | Evidence and remaining condition |
| --- | --- | --- |
| Source, release and digest | Verified | Tag, commit, nine archive entries, size and SHA-256 checked below. Repeat for any replacement. |
| Redistribution rights | Failed | No grant established. Obtain written rights covering redistribution and any Pie changes, including required notices. |
| ARM64 dependencies | Verified (static only) | JS and built-ins only. Reinspect dependencies and native files on every new artifact. |
| Default off | Failed | Published manifest omits the opt-in flag. Require explicit false and a clean-install check before inclusion. |
| Bundle exclusion | Verified (repository) | Current builtin manifests contain no viewer. Keep the ID blocked until requalification. |
| ARM64 inspection CLI | Simulated | Real checker, synthetic metadata and extraction. A disabled, renamed copy is rejected. The unrelated control reaches the missing archive check. |
| Installed ARM64 DEB | Not run | No local DEB found in the project checkout or worktrees. Inspect the actual Office-enabled candidate and record its SHA-256. |
| Offline startup | Simulated | Plugin command requested a panel. Verify a rendered panel and process-tree egress with a positive control on disconnected Kylin. |
| Chinese filtering | Simulated | All 20 matches returned by the packaged engine. Repeat with the real picker and rendered list. |
| Paging | Simulated | Seven pages without gaps or duplicates. Repeat across chunk boundaries on the target. |
| Follow | Simulated | Appended match observed. Repeat after rotation and access revocation. |
| Deny unselected files | Failed | Engine accepted a sibling in the simulated panel test. Require denial before opening, including after restoring tabs. |
| Self-installed copy, settings, toggle and permissions | Verified (Host fixture) | Real macOS ARM64 Host with a synthetic same-ID install. Two restarts preserved path, source, version, private settings, disabled then enabled state, project scope and clipboard revocation. |
| Installed upgrade and intranet | Not run | Repeat on a disposable 0.25.0 profile and clean Kylin V10 SP1 (2403) ARM64 using the same inspected package. Check settings and grants, offline behavior and rollback. |

Run `node --test apps/desktop/test/log-viewer-qualification.test.mjs scripts/e2e/kylin-upgrade-plugin.test.mjs`
from the repository root on POSIX for the CLI and private-settings checks.
The CLI fixture substitutes only dpkg-deb. Neither case builds a package.
For Host regressions run
`cargo test --offline --locked -p host-core --bin pi-desktop-host-core -- plugins::tests::bundled_ plugins::tests::a_bundled_plugin_keeps plugins::tests::pie_upgrade_preserves plugins::tests::a_plugin_a_build_stops`.
These cover generic registry behavior. For the same-ID check, start with
the candidate builtins in a fresh isolated profile, install an inert
pi.log-viewer fixture, set a private marker and project scope, revoke
clipboard.write while keeping ui.panel, disable and restart. Verify all
fields, enable and restart again. Never load the rejected viewer for this test.

## Provenance

- [Distribution catalog](https://github.com/AIUO-Net/pi-desktop-plugins/blob/main/catalog.json),
  generated 2026-12-27T09:42:45Z, SHA-256
  `354d24e4d436332a9c57efa8874116fae6404a3df4e67b464b8bfdda826b20a6`.
  Community entry, unverified, builder `console-upload@1.0.0`.
- [Actual ZIP](https://raw.githubusercontent.com/AIUO-Net/pi-desktop-plugins/main/packages/pi.log-viewer-0.2.1.piplug)
  matched both catalog values, 165457 bytes and SHA-256
  `38aeba9db46f570cf3933da13da804e9df1c897d23b5373fea33bc3ff1f89a76`.
  Recheck the digest before use. Matching the catalog establishes consistency,
  not independent publisher authentication.
- [Publisher source](https://github.com/Tioit-Wang/pi-plugin-log-viewer/tree/549fb853c67decf645f769f3743e03656584547b)
  matches the catalog commit and GitHub tag v0.2.1. Compare all nine ZIP
  entries to that revision. The entry point matches byte for byte, seven
  text files match after CRLF normalization and the parsed manifest adds
  only top-level safetyNotes. Source tests are omitted from the package.
  Neither tree provides a license, the manifest declares none and GitHub
  returned null repository license and HTTP 404 for the license endpoint.
- Only local scripts, HTML, documentation and manifest ship. Runtime imports
  use local JS, node:path and node:fs/promises. No third-party install,
  native binary or external resource load was identified. The manifest asks
  for ui.panel, clipboard.write and fs.read rooted at userSelected. It omits
  enabledByDefault, which Host registry discovery defaults to true.

## Offline panel contract rehearsal

On macOS ARM64 with Node 22.23.1, use only the digest-checked archive in
isolated scratch with synthetic files. Restrict Node file permissions to
scratch. Stub the plugin data path to null and capture command registration
and panel opening. Load main.js, invoke log-viewer.open and drive
onPanelInvoke with the engine channels. Unload in a finally block.

1. The command requested the Chinese panel title without a service. Generate
   200000 UTF-8 lines with 请求超时 every 10000 lines (12088675 bytes).
   Open the chosen log, filter by that text, request three hits per page
   and advance by scanEndLine. All 20 expected line numbers arrived exactly
   once in seven pages.
2. Enable follow, poll until indexing completes, append one matching Chinese
   line and poll again. The append event and filtered page returned the new
   line.
3. Require permission denial for an unselected synthetic sibling. **Failed**.
   The engine accepted it. main.js forwards panel operations to LogEngine.
   In lib/log-engine.js, openFileInternal opens native paths, openDropped
   shares that implementation, listDir enumerates directly and restoreState
   reopens stored paths. The manifest scope alone cannot demonstrate the
   [host file contract](../../adr/0190-host-gated-large-file-and-drop-access.md).

This exercised the packaged command and engine with a simulated panel.
It did not exercise Electron isolation, real picker gestures, Linux ABI,
network tracing, intranet services or installed Kylin. No upstream code or
archive is vendored.

## Requalification

Obtain documented redistribution rights and review a new pinned artifact.
Require host-mediated reads, exact file selection, fresh grant checks for
restore and follow, no directory fallback, and enabledByDefault false.
Update the exclusion check only after review. Run the
[installed scenario](e2e/plugins-and-extensions.md#e2e-kylin-log-viewer-offline-package-and-selected-file-qualification)
before changing the release decision.
