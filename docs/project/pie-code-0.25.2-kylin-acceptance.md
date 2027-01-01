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

| Check | Result |
| --- | --- |
| Package inspection | Passed. The inspector verified five reviewed plugins, the dated catalog, 523 required ARM64 ELF files at glibc 2.31 or lower, Office interpreters, renderers and notices. Optional microphone variants were reported separately. |
| Offline workbench from extracted DEB | Passed. Verified desktop boot, local release notes in two languages, disabled online updates and scheduling, manual model setup, approved MCP with a visible tool result, and a project Skill. Process-tree strace reported only loopback traffic and four Chromium IPv6 route probes. The checker rejected a separate connection attempt to `192.0.2.1`. |
| Host profile migration and cold recovery | Passed with the Host binaries from both DEBs. Verified v34 relocation retry, settings, project grants and Office scope, first-open interruption, v38 restart, unchanged historical messages and old-session capture exclusion. The restored database matched the v34 backup before opening the old Host. The negative control rejected a v34 Host supplied as the upgrade candidate. |
| Existing custom mode | Passed in both extracted desktops. Created the mode on 0.25.0, edited and ran it in 0.25.2, then reopened the session and completed a second turn after restart. |
| Word, Excel and PDF history | Passed through the candidate Host. Verified the bytes of twelve delivered versions across two sessions, preview, export, restart, ownership, isolated cleanup and preservation of originals and exported copies. |
| Original Office Skills | The extracted candidate desktop passed the Excel Skill scenario with denied and approved Bash, create and save-as, refreshed formula caches and unchanged source data. The available Word and PDF Skill copies lacked the recipes required by the published scenarios. Their full Skill checks remain unverified. |
| Delegation and plugin grants | A macOS loopback fixture reached two workers and one queued task with the inherited model, then recovered after Host restart. The macOS storage relocation test also passed the plugin grant, revocation and restart checks. |
| Long-session comparison | Incomplete. Both extracted builds completed some 21-switch runs and reached the durable stream marker. Both could also lose the fixture tail after it first mounted, leaving the measured reveal waiting until the 8-second timeout. A candidate run also hit a temporary-profile cleanup race. This sample cannot establish a resource or latency conclusion. |

Reproduce the profile checks with `scripts/e2e-kylin-upgrade-0252.mjs` and
the extracted Host binaries. Use `scripts/e2e-session-artifacts.mjs` with
the candidate Host for file history and `scripts/e2e-kylin-mode-upgrade.mjs`
with both extracted desktop and Host binaries for custom modes.
Use `scripts/e2e-pie-code-offline.mjs` and the
[egress trace procedure](../spec/06-delivery/kylin-arm64-offline-install.md)
for the workbench and positive control.

The long-session diagnostic used `scripts/e2e-kylin-long-session-perf.mjs`
with a 1280 × 900 Xvfb display, 12 large sessions, 100 messages per session
and 96 stream chunks. A complete comparison requires three valid paired
runs, together with the peak memory, idle CPU and scrolling evidence in
the [conversation test plan](../spec/06-delivery/e2e/conversation.md).

## Release decision

Publication is pending system-level clean installation, UKUI launcher
verification, package overlay and paired rollback, a valid long-session
comparison, remaining installed feature checks and independent maintainer
review.
