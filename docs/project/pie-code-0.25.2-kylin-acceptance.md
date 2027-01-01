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
| Existing custom mode | Passed in both extracted desktops. Created the mode on 0.25.0, edited and ran it in 0.25.2, then reopened the session and completed a second turn after restart. |
| Word, Excel and PDF history | Passed through the candidate Host. Verified the bytes of twelve delivered versions across two sessions, preview, export, restart, ownership, isolated cleanup and preservation of originals and exported copies. |
| Original Office Skills | Passed in the extracted candidate desktop. Word used the unmodified upstream Skill at `9d2f1ae187231d8199c64b5b762e1bdf2244733d`, with the unpack, pack and validation scripts. Verified global and project Office scopes, scope after restart, a separate terminal, denied Bash and unchanged sources. The local Excel Skill passed create, save-as and formula readback. The local PDF Skill passed text extraction, ordered merge and Chinese text readback from Word, PowerPoint and Excel exports, with sources preserved. |
| Local PDF preview | The extracted desktop's bundled File Manager opened a project-local PDF with a Chinese filename and rendered the page contents in its viewer. |
| Scratch Calculator | The extracted candidate desktop kept the opt-in command hidden until enabled. The calculator saved `6 * 7`, the result `42` and a note across restart and re-enable. Disabling closed the panel and removed the command. Project switching and the installed copy path remain unverified. |
| Delegation and plugin grants | A macOS loopback fixture reached two workers and one queued task with the inherited model, then recovered after Host restart. The macOS storage relocation test also passed the plugin grant, revocation and restart checks. |
| Long-session comparison | Incomplete. In the first six diagnostic runs, two out of three samples per build completed all 21 switches and reached the durable stream marker. A baseline run reached the reveal timeout after first mounting the tail. A candidate run hit a temporary-profile cleanup race. A later rehearsal on both builds also hit reveal timeouts. These samples cannot establish a resource or latency conclusion. |

Reproduce the profile checks with `scripts/e2e-kylin-upgrade-0252.mjs` and
the extracted Host binaries. Use `scripts/e2e-session-artifacts.mjs` with
the candidate Host for file history and `scripts/e2e-kylin-mode-upgrade.mjs`
with both extracted desktop and Host binaries for custom modes.
Use `scripts/e2e-pie-code-offline.mjs` and the
[egress trace procedure](../spec/06-delivery/kylin-arm64-offline-install.md)
for the workbench and positive control.

Type checking, lint, the targeted Office and lifecycle tests and 1,510
Host Core tests passed locally. The native macOS workspace run reported
5,871 desktop tests passed, 32 skipped and two failures. Both failing
fixtures passed when rerun individually. The workspace run stopped at the
desktop failures, so the Host Core result comes from a separate run.

The long-session diagnostic used `scripts/e2e-kylin-long-session-perf.mjs`
with a 1280 × 900 Xvfb display, 12 large sessions, 100 messages per session
and 96 stream chunks. The revised probe at `8473f4f49` completed 21 switches
per build in a diagnostic pair. At reveal time the tail was unmounted for
two switches in each build. Both builds subsequently persisted the stream
marker. The diagnostic overlapped with package work on the guest. A complete
comparison requires three controlled pairs, together with the peak memory,
idle CPU and scrolling evidence in the
[conversation test plan](../spec/06-delivery/e2e/conversation.md).

## Release decision

Publication is pending the following checks and independent maintainer
review.

- Repeat the Office Skill, scope and local PDF preview checks at the
  installed package path.
- Cover installed plugin copy selection, calculator project switching and
  File Manager draft, search and positioning behavior. See the
  [freeze record](kylin-0.25.2-freeze.md) for included and deferred plugins.
- Verify late delivery ownership, archive, deletion confirmation, low disk
  and recovery in the [session delivery scenario](../spec/06-delivery/e2e/tools-and-workspace.md#e2e-pie-session-deliveries).
- Complete the long-session comparison and installed checks for large tool
  output, folded search, Chinese input and narrow layouts.
- Verify installed composer delivery, answer selection, compaction, context
  budgets and usage accounting. Exercise delegation cancellation and shared
  folder removal and revocation on the installed candidate.
