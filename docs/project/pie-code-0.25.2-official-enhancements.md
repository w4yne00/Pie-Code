# Official Enhancements qualification for #126

2026-12-29 · Darwin arm64 · Node 22.23.1 · synthetic profiles only

Base `91de8ee309fd13025dd473051ea2ebbc69d948f0` contains the prior bundled
0.14.1 plugin. Review of `1008ffe954d3f70705e917e9d4a5715ccbbd3bb1` led
to the corrections below. Record the tested HEAD and base alongside the
candidate logs. This record covers local qualification before #125 integration.

## Reproduction

Use the built worktree, its debug host-core, and the local Git object for the
base above. The upgrade test uses the same host executable for both plugins.
The connection refusal exercises the real retry budget and takes about a minute.

```sh
git rev-parse HEAD origin/main
node --test apps/desktop/test/plugin-turn-observation-context.test.mjs apps/desktop/test/plugin-complete.test.mjs apps/desktop/test/bundled-official-enhancements.test.mjs apps/desktop/test/official-enhancements-*.test.mjs apps/desktop/test/plugin-panel-invoker.test.mjs apps/desktop/test/plugin-runtime-risk.test.mjs
node --test scripts/e2e-official-enhancements.mjs
HOME="$(mktemp -d)" apps/desktop/node_modules/.bin/electron scripts/e2e-enhancements-panel.cjs
node scripts/e2e-plugin-ui-slots.mjs --enhancements
node scripts/e2e-plugin-ui-slots.mjs --enhancements --memory-off
```

## Local observations

The initial outgoing message for B contained A's overview. A missing pin
also sent the draft to a different available model. After those fixes a
closed socket reproduced a separate 30-second panel timeout. The panel now
allows the original completion retry policy to finish. The local Electron
runs suppress window activation and use a loopback Chat Completions fixture.

| Item | Evidence and result |
| --- | --- |
| Version choice | See the [0.15.0 adaptation decision](../adr/official-enhancements-upgrade-boundaries.md) and the pinned inputs in `apps/desktop/plugin-sources/official-enhancements/README.md`. Pie retains its local proposal, persistence and opt-in behavior. |
| Bundled upgrade | The upgrade harness extracts 0.14.1 from Git, runs its real plugin process, writes settings and memory, then restarts Rust registration on 0.15.0. It checks builtin source, path, version, settings, prior title revocation, no automatic new grant and persistence after explicit consent. |
| Title and suggestions | The restored settings direct title generation to receiver A and grouped suggestions to B. The host receives the generated title and candidates. The Electron scenario checks session switching, regeneration and draft-only acceptance. |
| Rewrite and model test | Both reach B. The Composer gets the rewritten draft. A missing pin with A still available causes no request. Closing B gives a localized intranet hint without redirecting to A. The settings test also checks Chinese copy with an empty model list. |
| Settings panel | With B missing, the old suggestion selector displayed follow despite the saved B key. Hidden Electron runs the bundled React panel, built preload and plugin handlers with fixture host APIs. All four selectors identify B, save follow or A, and restore the choice on reload. With no models, clearing B still works. |
| Compaction | The memory marker reaches A only in the requested compaction input. A missing compaction pin refuses the write without sending it to B or A. |
| Model context | The initial A request and A retry contain the tagged marker. B and the return to A omit it. Revocation, regrant within the turn and recall disablement omit it. Separate tests cover pending capture, unknown keys, changed text, other projects and unchanged third-party snapshot behavior. |
| Write disabled | The memory test observes real file operations with a positive control. User and project AI creates, updates and deletions are refused at capacity. No proposal, temporary write, replacement, deletion or compaction occurs. Explicit manual management remains available. |
| Network boundary | Each loopback receiver logs its own port, operation, model and marker presence. Plugin completions use the host completion bridge with fixture provider resolution. Turn tests pass host contributions through the runtime message builder and real one-shot transport. They simulate a mid-turn switch at that boundary. The agent-runtime intranet tests separately check DNS filtering, origin pinning and redirect refusal. |

## Outstanding release checks

| Owner | Gap and impact | Interim coverage and exit condition |
| --- | --- | --- |
| #125 then #126 integration | A user-installed copy can still lose selection on the current base. Do not land this candidate alone. | Builtin-only upgrade here. After #125 lands, repeat with older, equal and newer installed versions and verify source, path, settings, revocations and restart. Revalidate the integrated candidate. |
| #118 | No Kylin ARM64 package, offline overlay, UI consent or rollback qualification here. | Repeat on the inspected DEB and disposable v34 profile, grant and revoke in the panel, verify restored settings and follow the [paired rollback procedure](../spec/06-delivery/kylin-arm64-upgrade-0252.md). |
| #118 | Local receivers do not establish network-wide absence of egress or real intranet reliability. | Trace destinations with a positive control on the approved network. Repeat model switching through the desktop during tool execution, test the unreachable endpoint and verify the visible hint. Record package hash and traces without user content. |

Until those gates pass, keep the previous release available. Disable AI recall
or revoke model context access to stop further overviews. Already transmitted
requests cannot be recalled. A model change permanently omits this turn's
overview. A future eligible turn may capture a new one.
