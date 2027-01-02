# Pie Code 0.25.2 Kylin ARM64 Office acceptance

This record tracks acceptance of one Office-enabled DEB for offline
deployment in [#145](https://github.com/w4yne00/Pie-Code/issues/145).

## Candidate and baseline

| Input | Revision | Package SHA-256 |
| --- | --- | --- |
| Published 0.25.0 ARM64 DEB, schema 34 | `a850c7bae54e59266653fe8b96eb33aaf7e0c60d` | `98b16becfcc8456afb1c804ac57feb1da0083c7d30fbc3d63d66e4f61948f920` |
| `pie-code_0.25.2_arm64.deb`, schema 38 | `adb4b4c470f331514a6bb22d8cac8ba362b68cdd` | `c97faf44dc74a98e3ef2a418ed70c07b78f7e7968a6dd59e2cdc80eae82dd3f3` |

The candidate source revision was also the `origin/main` base used to build
the package. The builder used Linux ARM64, Rust 1.94.0 on Bullseye, Node
24.11.1, pnpm 12.8.1 and Electron 43.6.0. Host compilation and DEB packaging
ran in containers without network access. The final package run used the
official Linux ARM64 Electron ZIP after checking its published digest.
The [input freeze](kylin-0.25.2-freeze.md) identifies the staged resources.
The corrected 0.25.0 source receipt matches both the public asset and the
Git archive of the release tag.

## Observed results

The target was a disposable copy of Galaxy Kylin Desktop V10 SP1 (2403),
build `20240407/54202`, ARM64, glibc 2.31, four vCPUs and about 8 GiB of RAM. Both DEBs
matched the recorded SHA-256 after transfer. The desktop checks below used
temporary profiles, a loopback-only network and controlled model responses.
The installed workbench and extracted-Host upgrade runs used the scripts
recorded in `0368d1a9f`, verified against the files on the guest. The custom
mode, file history and macOS fixture harnesses came from the build base.

| Check | Result |
| --- | --- |
| Package inspection | Passed. The inspector verified five reviewed plugins, the dated catalog, 523 required ARM64 ELF files at glibc 2.31 or lower, Office interpreters, renderers and notices. Optional microphone variants were reported separately. |
| System clean installation | Passed on the reused QA guest after removal of the existing package, with only loopback up. `dpkg` reported `install ok installed 0.25.2 arm64`. The installed desktop executable, application archive and Host matched the extracted candidate bytes. The install used the guest's existing dependency set. |
| Registered launcher on UKUI | Passed with `gtk-launch pie-code` in the real UKUI X11 session and a separate temporary profile. The installed launcher resolved to `/opt/Pie Code/pie-code`. The Chinese workbench reported v0.25.2, showed the bundled catalog and exited from its confirmation dialog. |
| Installed offline workbench | Passed from `/opt/Pie Code` with a temporary profile. Verified coding on a manually configured model, approved MCP, project Skill, local release notes in two languages and disabled online updates and scheduling. The process trace showed loopback and five Chromium IPv6 route probes. In the same namespace the checker rejected a direct connection to `192.0.2.1`. |
| Offline workbench from extracted DEB | Passed. Verified desktop boot, local release notes in two languages, disabled online updates and scheduling, manual model setup, approved MCP with a visible tool result, and a project Skill. Process-tree strace reported only loopback traffic and four Chromium IPv6 route probes. The checker rejected a separate connection attempt to `192.0.2.1`. |
| Host profile migration and cold recovery | Passed with the Host binaries from both DEBs. Verified v34 relocation retry, settings, project grants and Office scope, first-open interruption, v38 restart, unchanged historical messages and old-session capture exclusion. The restored database matched the v34 backup before opening the old Host. The negative control rejected a v34 Host supplied as the upgrade candidate. |
| System overlay and paired rollback | Passed in a loopback-only namespace with the same package hashes. Seeded and backed up a temporary v34 profile under the installed 0.25.0 Host. Overlaid 0.25.2 with `dpkg -i`, interrupted its first Host open, reopened v38 and checked the old transcript and new delivery. Reverified the cold backup, installed 0.25.0, restored the backup and matched the original v34 database hash before reopening it. The old Host recovered the original profile and excluded the candidate-only session. The first rollback attempt stopped at the profile guard because a separate benchmark Host was still running. The serial retry passed with the guard in place. |
| Existing custom mode | Passed with the extracted 0.25.0 desktop and the installed candidate. Created the mode on 0.25.0, edited and ran it in 0.25.2, then reopened the session and completed a second turn after restart. |
| Word, Excel and PDF history | Passed through the installed candidate Host. Verified the bytes of twelve delivered versions across two sessions, preview, export, restart, ownership, isolated cleanup and preservation of originals and exported copies. |
| Archive and deletion | In the installed desktop, an archived session stayed hidden after restart and retained earlier versions after restoration. The delete dialog showed six saved versions and their size. Cancelling kept the session, and confirming removed it while preserving the other session, the project PDF and the exported copy. The fixture controlled the native dialog responses. |
| Original Office Skills | Passed from the installed candidate. Word used the unmodified upstream Skill at `9d2f1ae187231d8199c64b5b762e1bdf2244733d`, with the unpack, pack and validation scripts. Verified global and project Office scopes, scope after restart, a separate terminal, denied Bash and unchanged sources. The local Excel Skill passed create, save-as and formula readback. The local PDF Skill passed text extraction, ordered merge and Chinese text readback from Word, PowerPoint and Excel exports, with sources preserved. |
| Bundled File Manager | The installed desktop rendered a project-local PDF with a Chinese filename. A saved line selection reached the real Composer and the loopback provider, with unsaved text excluded. The reference survived restart, and moving the source or exceeding the line-size limit blocked sending. Two restarted sessions retained separate historical previews and byte-exact exports. Two open editor tabs kept independent drafts. Find selected the target text, Go to line navigated to line two, and saving one tab left the other draft and original on disk unchanged. |
| Scratch Calculator and plugin copies | The installed desktop kept the opt-in command hidden until enabled. `6 * 7`, the result `42` and its note survived switching between two projects, restart and re-enable. Disabling closed the panel and removed the command. A reviewed installed copy with the same ID could be selected or reverted, with the chosen copy taking effect on restart and preserving the disabled state. Switching from the 0.25.0 File Manager copy to the candidate separately requested consent for listing and reading historical file versions. |
| Delegation | The installed desktop ran two workers with one queued, cancelled the queued task, stopped an individual worker and stopped the remaining worker as a group. The coordinator stayed active, partial output remained visible, all three terminal states persisted, and a same-session follow-up started immediately after Stop. The macOS fixture separately verified inherited model and recovery after Host restart. |
| Shared folders and plugin grants | The installed Edit project dialog started with a new shared folder ungranted, saved access, then revoked it after restart. The installed Host verified exclusive primary roots, independent grants and revocation, allowed and denied Edit moves, and retained access across restart. It rejected a relocation with a missing shared directory, preserved source access, accepted the completed copy on retry, and removed one project's grant and session while retaining the other one's access and all original file digests. The installed storage picker migrated a managed profile on restart and retained the session owner, relocated grant and file bytes. The fixture supplied the native picker response. The macOS storage relocation fixture separately proved plugin grant and revocation behavior. |
| Compaction and usage | The installed sidecar passed five usage and context-window scenarios, including cached usage and model windows that should or should not trigger compaction. Four restoration boundaries passed with two sidecar restarts each. The installed Host recovered the compacted tail and its token count after restart. The sidecar fixture used a controlled provider and recorded Host calls. |
| Composer delivery, answer selection and model budgets | The installed desktop sent a correction immediately while two delegates stayed active and kept the ordinary prompt queued until their reports returned. Both user messages persisted once. The ordinary answer stored the provider's 25-token total. Regenerating produced a second answer and the version controls switched between the two. The model menu rejected a compaction threshold above the request budget and saved separate request and compaction values for the selected model. |
| Late delivery and low space | The installed desktop continued once after the original turn ended. The late file belonged to that turn after switching projects, and its bytes matched after the Host reopened. Cancelling a second continuation let its process exit without a model request. The macOS fixture also verified the follow-up edit's ownership and a single claim across restart. Host lifecycle tests checked missed file names, protection of existing deliveries and resumption after simulated low space. |
| Large tool output | The installed Host paginated a 110,002-line log. Read clipped an overlong Unicode line while retaining the next line, and Grep returned the two expected line anchors. A failing Bash command reported truncation and kept the final Chinese stderr message. |
| Folded search and narrow window | A narrow installed desktop window expanded a folded assistant message to show a Chinese match, and found an older match after loading more history. Chromium IME composition committed Chinese to the Composer without sending a request during composition. The same window size previewed a locally pasted image and showed three reachable authorization actions. Denial was returned to the local model fixture. |
| Long-session comparison | Three controlled pairs completed the switching, streaming and native wheel fixture. See the timings and coverage below. |

The QA guest was reinstalled with the same candidate after the rollback
test. The installed desktop executable, application archive and Host again
matched the inspected candidate and `dpkg -V pie-code` reported no differences.

Reproduce the profile checks with `scripts/e2e-kylin-upgrade-0252.mjs` and
the extracted Host binaries. Use `scripts/e2e-session-artifacts.mjs` with
the candidate Host for file history and `scripts/e2e-kylin-mode-upgrade.mjs`
with the prior and candidate desktop and Host binaries for custom modes.
Use `scripts/e2e-pie-code-offline.mjs` and the
[egress trace procedure](../spec/06-delivery/kylin-arm64-offline-install.md)
for the workbench and positive control.
For packaged desktop checks, pass the installed executable as the first
argument to `scripts/e2e-file-manager-lines.mjs` and
`scripts/e2e-subagent-stop.mjs`, and set `PI_DESKTOP_HOST_BIN` to the installed
Host. The File Manager run used Playwright 1.62.1 from a staged directory
specified by `PI_FILE_MANAGER_QA_DIR` with the Chromium sandbox enabled.
For compaction and usage, pass the
installed `resources/agent-runtime/sidecar.js` with `--bundle` to
`scripts/e2e-context-usage-compaction.mjs` and
`scripts/e2e-compaction-restore-tool-pairs.mjs`.

Type checking, lint, the targeted Office and lifecycle tests and 1,510
Host Core tests passed locally. The native macOS workspace run reported
5,871 desktop tests passed, 32 skipped and two failures. Both failing
fixtures passed when rerun individually. The workspace run stopped at the
desktop failures, so the Host Core result comes from a separate run.
An additional relocation suite on Kylin passed ten tests including the
plugin storage ID collision scenario. It skipped the case-insensitive
filesystem scenario, and the isolated Git session scenario stopped because
the guest's Git 2.25 is below the product's 2.29 requirement for worktrees.

## Long-session measurements

The six raw records are in
`docs/project/pie-code-0.25.2-kylin-arm64-acceptance/long-session.jsonl`.
Both DEBs used the same 1280 × 900 Xvfb display, 12 large sessions, 100
messages per session and 96 stream chunks. The run alternated build order
over three pairs after package operations and other guest tests had
finished. Each run completed 21 switches and persisted the stream marker.

The run used `scripts/e2e-kylin-long-session-perf.mjs` with SHA-256
`9e2b5ce960bb8a3ae0b6cf680638f7db0adea66d46ff28f6b2dfed2f9bfd3f66`.
It dismissed the automatic startup overlays before reading history, sampled
process-tree RSS every 250 ms and summed process CPU ticks over two seconds
after the stream. The wheel metric measures from dispatch to observing
transcript movement after two animation frames. All six runs moved off
the live tail after the first native wheel event.

| Metric | 0.25.0 | 0.25.2 |
| --- | ---: | ---: |
| Median run p95, click to first mounted tail | 119.9 ms | 127.2 ms |
| Median run p95, click to pane reveal | 656.1 ms | 597.4 ms |
| Median peak sampled process-tree RSS | 1,854.6 MiB | 1,816.3 MiB |
| Median run p95, stream frame gap | 16.8 ms | 16.8 ms |
| Median idle CPU sample, as a share of one core | 2.44% | 2.94% |
| Median wheel to observed movement | 71.2 ms | 67.8 ms |
| Tail missing at reveal | 2 of 63 | 4 of 63 |

The idle interval and the number of repetitions limit the CPU comparison.
In [earlier diagnostic samples](https://github.com/w4yne00/Pie-Code/blob/00366505bb1c78365173af844a2d82bf8f61dfc9/docs/project/pie-code-0.25.2-kylin-arm64-acceptance/long-session.jsonl),
the startup guide intercepted the wheel input. The completed pairs above
measure switching, streaming and scrolling. The installed folded process
and search checks are recorded above. See the
[conversation test plan](../spec/06-delivery/e2e/conversation.md).

## Release decision

The recorded Kylin checks used the single candidate DEB listed above. See
the [freeze record](kylin-0.25.2-freeze.md) for included and deferred features.
Publication awaits the separate review and maintainer confirmation required
by #145. The two desktop fixtures that passed only on an individual rerun
and the guest Git limitation remain visible for that review.
