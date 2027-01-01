# Pie Code 0.25.2 · Kylin ARM64 Office input freeze (#144)

Review base `f5f91a599`. The `docs/project/kylin-0.25.2.lock.json` records the five
staged plugins, their manifest permissions, first-discovery defaults and
SHA-256, plus build inputs. The host retains installed copies, choices and
revocations. A new permission needs consent. See [#125](../adr/plugin-copy-selection.md).
An inclusion here selects a build candidate. [#145](../spec/06-delivery/kylin-arm64-upgrade-0252.md)
owns installed acceptance and the release decision.

## Distribution check

Checked the [distribution catalog](https://github.com/AIUO-Net/pi-desktop-plugins/blob/91e7e313ce441cc8180c9dd0fc057b6806c87297/catalog.json)
on 2027-01-01. Downloaded the following ZIPs from its `packages/` directory
outside the checkout. All four passed ZIP CRC, manifest ID/version, byte count
and catalog SHA-256 checks. No plugin code was executed for comparison.
Only the calculator ZIP enters staging. The reviewed upstream desktop reference
is v0.25.2 at `b24bb2ab77b6e69bc15be2bae28c7218ed73fe8e`.

| Archive | Bytes | SHA-256 |
| --- | ---: | --- |
| pi.file-manager-0.17.0.piplug | 7349387 | `1deed45a463b974235b7a70455bcd7f1a55659e8140b3f4d4210b98d50a5d886` |
| pi.official-enhancements-0.14.1.piplug | 425635 | `222bdd66e89494abf70f2bae7fe6a04d9493b7d898d85a0a13f34f2138e829d6` |
| pi.scratch-calc-0.3.4.piplug | 444471 | `21c759a0caf1f776a77342ae5aa8b20dfed4418ed18b484dbe184e2ef04effb6` |
| pi.log-viewer-0.2.1.piplug | 165457 | `38aeba9db46f570cf3933da13da804e9df1c897d23b5373fea33bc3ff1f89a76` |

The review used the first non-yanked version for each catalog ID. The
File Manager ZIP omits the top-level license and requests ui.contextCards.
Use the tagged MIT source and Pie grants. Official Enhancements 0.14.1
requests agent.prompt.inject, while the adapted 0.15.0 uses agent.modelContext.
The staged permissions and defaults take precedence over market metadata.

## Reviewed payloads

The lock hashes the delivered files, including local notices, manifests,
panels and executable entries. A marketplace checksum alone cannot identify
a Pie adaptation. Inspect each manifest for filesystem scope and contributions
in addition to the permission array in the lock.

| Plugin | Source, rights, changes and access |
| --- | --- |
| File Manager 0.17.0-pi.1 | #120–125. Market 0.17.0 is newer than Desktop 0.16.0-pi.2. The [reviewed source build](https://github.com/w4yne00/Pie-Code/blob/f5f91a5994618e5c7f1f8b5ea2a98051f8a38c2a/apps/desktop/resources/plugins/pi.file-manager/UPSTREAM.md) pins tag, commit, DevKit and patch. Retain MIT and PDF.js notices. Pie adds version-bound artifact access and positioning, bounded previews, project and Git guards. Review local Node filesystem operations in addition to declared grants. Keep preview and read independent. |
| Official Enhancements 0.15.0 | #126. Market stops at 0.14.1. Use the [upstream 0.15.0 source port](https://github.com/w4yne00/Pie-Code/blob/f5f91a5994618e5c7f1f8b5ea2a98051f8a38c2a/apps/desktop/plugin-sources/official-enhancements/README.md) with LGPL v3 text and third-party notices. Retain Pie opt-ins, proposal review and intranet transport. Require explicit model-context consent. [Upgrade, settings and disabled writes](pie-code-0.25.2-official-enhancements.md). |
| Browser 1.0.0 | #127. No matching market ID. Retain the Pie 0.25.0 tree `3367b1c84130aee7ef45924e0b6a4a4f690cdd98`, covered by the repository LGPL v3 license. Upstream has the same version and different chrome. Keep the existing CDP and [origin policy](../adr/browser-deployment-origins.md). [Defer element references and opener-preserving login windows](../spec/06-delivery/e2e/tools-and-workspace.md#e2e-059-intranet-browser-element-reference-qualification-pie-127) pending end-to-end delivery and isolation. |
| Scratch Calculator 0.3.4 | #129. [Pinned archive, publisher source, permission and notices](../spec/06-delivery/kylin-scratch-calc.md). Permission covers bundling this version with Pie only. Copy seven runtime files, add the third-party notice and disable initial discovery. Only ui.panel. No project read grant. |
| Office Runtime 1.0.0 | Pie source tree `94b253569a3a0da31bf2c710464c6907b07c6670`, repository LGPL v3. Disabled, no manifest permissions, selected local project scope only. The separate ARM64 1.0.2 runtime requires its own [licenses, source metadata and staged dependencies](../spec/06-delivery/kylin-arm64-offline-install.md#office-runtime-and-a-self-installed-word-skill). Supply user Skills separately. |

## Candidate decisions

| Candidate | Disposition and evidence |
| --- | --- |
| #128 Log Viewer 0.2.1 | Exclude even disabled. [No distribution grant and selected-file isolation failed](../spec/06-delivery/kylin-log-viewer.md). Local drop-only adaptation stays outside the kit. |
| #139 Pi | Include 1.11.0 with the three lockfile patch ports. [Controlled offline transport and ARM64 evidence](pi-111-offline-assessment-139.md) covers the corrected sidecar. Retain 1.10.0 rollback. Installed intranet and resource measurements remain open. |
| #140–141 experts | Preserve custom modes. Defer session experts and each of Chinese Expert Studio 1.0.0, Release Guard 1.2.0 and Rust Auditor Suite 2.0.0. [Migration and individual reviews](../spec/06-delivery/e2e/plans-goals-automation.md#pie-0252-session-experts-qualification) document custom-mode loss, missing compatibility evidence and demonstration-only tools. |
| #142 multi-agent | Include [explicit opt-in](../adr/opt-in-bounded-delegation.md), two active workers per session, queue, cancellation and explicit recovery. Run `scripts/e2e-subagent-capacity.mjs` with its fixture. Measure approved intranet capacity before operational use. |
| #143 shared folders | Include [project-specific grants](../adr/project-shared-folder-grants.md). Exclusive primary roots, independent secondary grants and revocation. Repeat the [move, removal and recovery checks](../spec/06-delivery/e2e/tools-and-workspace.md#e2e-pie-shared-secondary-roots-pie-143-qualification). |

Review [session deliveries](../spec/06-delivery/e2e/tools-and-workspace.md#e2e-pie-session-deliveries) and installed-copy behavior together. #130–138 are application changes, including
host recovery, bounded tool output and rendering, session search, immediate
send, continuation recovery, context budgets, provider search and narrow
layout. They require no additional marketplace downloads.

## Reuse the same kit

Use a clean checkout of the reviewed revision, Node 22.23.1, Python 3 and
case-sensitive Linux. Obtain the Pie Code 0.25.0 ARM64 DEB from the
[qualified release](https://github.com/w4yne00/Pie-Code/releases/tag/pie-code-v0.25.0)
and all four associated source and notice archives. Obtain the calculator
through the approved channel. Keep the historical notices,
runtime sources and native Office sources with the candidate. Do not commit
any of these artifacts. Verify the historical DEB, four source and notice
archives, and calculator with `kylin-0.25.2.SHA256SUMS`. After extraction,
verify the dated snapshot and four Office metadata files with
`kylin-0.25.2.resources.sha256`. The calculator requires its own
distribution permission. The historical Office interpreter layer comes from
`office-runtime`, **not** the older `plugins` directory or an active profile.

The historical source archive in the receipt matches the published 0.25.0
asset and `git archive --prefix=pie-code-0.25.0/ pie-code-v0.25.0`. The
pre-merge 0.25.0 acceptance commit has a different Office test harness and
produces a different archive digest.

Set `kit` to the absolute kit directory and `work` to a fresh absolute
directory. Run the following in Bash from the repository root with the
approved, previously downloaded files. Keep the pnpm store, Cargo sources,
Electron and builder caches with the toolchain versions for the same runner.

```sh
set -euo pipefail
receipt="$PWD/docs/project/kylin-0.25.2.SHA256SUMS"
(cd "$kit" && sha256sum --strict -c "$receipt")
dpkg-deb -x "$kit/pie-code_0.25.0_arm64.deb" "$work/previous"
resources="$work/previous/opt/Pie Code/resources"
export PI_CODE_OFFICE_RUNTIME_DIR="$resources/office-runtime"
export PIE_MODELS_DEV_SNAPSHOT="$resources/models.dev/api.json"
export PIE_SCRATCH_CALC_ARCHIVE="$kit/pi.scratch-calc-0.3.4.piplug"
node scripts/kylin-freeze.mjs
node scripts/kylin-freeze.mjs --print > "$work/replay.json"
cmp docs/project/kylin-0.25.2.lock.json "$work/replay.json"
(cd apps/desktop && node --test test/kylin-freeze.test.mjs test/local-scratch-calc.test.mjs test/offline-office.test.mjs test/models-dev-catalog.test.mjs)
```

The verifier stages only the plugins in temporary storage. No Office
binaries, marketplace, or build cache are required for that check. File
digests use SHA-256. Directory digests concatenate each sorted relative
file name (UTF-8, slash separators), NUL and the raw 32-byte file digest into
SHA-256. Links and special files fail the plugin check. Review changes to
`--print` output before explicitly replacing a lock. Keep the old lock with
the old release.

The approved snapshot was fetched on 2026-12-25 at 09:23:25.927 UTC and
contains 330 provider keys. The checked-in baseline has no fetch date.
The ARM64 offline path preserves the dated bytes. Generic Linux builds
continue to fetch by default. Confirm the extracted runtime and catalog
before each run. Use a fresh extraction for each pass.

During connected preparation on the ARM64 builder, cache the image and
locked Linux sources for this revision. Transfer the image and the resulting
`registry/cache` and `registry/index` directories to the offline builder
under the same Cargo home. Keep credentials and host configuration out of
the kit.

```sh
docker pull --platform linux/arm64 rust:1.94.0-bullseye
CARGO_HOME="$PWD/target/kylin-linux-arm64/cargo" cargo fetch --locked --target aarch64-unknown-linux-gnu
```

For the disconnected replay, the ARM64 Office build mounts
`target/kylin-linux-arm64` at `/build`, sets `CARGO_HOME=/build/cargo`,
disables image pulls and container networking, and builds with Cargo
`--locked --offline`. Start with only the prepared Cargo cache in that
directory so a previous compilation cannot satisfy the check.

```sh
set -euo pipefail
(cd "$resources" && sha256sum --strict -c "$OLDPWD/docs/project/kylin-0.25.2.resources.sha256")
pnpm install --offline --frozen-lockfile
CARGO_HOME="$PWD/target/kylin-linux-arm64/cargo" cargo fetch --target aarch64-unknown-linux-gnu --locked --offline
pnpm --filter @pi-desktop/desktop run dist:kylin
candidate=apps/desktop/release/kylin-offline-office/pie-code_0.25.2_arm64.deb
node scripts/check-linux-deb.mjs arm64 "$candidate" --with-offline-office
```

Run on the prepared builder with public egress blocked. Save the commit,
input receipt, inspection log, and DEB SHA-256. Compare the extracted snapshot
to the staged bytes. The DEB inspector checks all five digests from
`kylin-0.25.2.resources.sha256`, including native package provenance.
Both afterPack and the extracted DEB check enforce the
five reviewed payloads. Record any cache miss as a failed rehearsal. Use the
same inspected DEB on both #145 profiles. This lock covers inputs and plugin
content, not deterministic DEB timestamps, signatures or installed behavior.

## Replay evidence

On macOS ARM64, Node 22.23.1 and Python 3, the reviewed calculator produced
the same lock on two clean stagings. A mutation of Browser failed afterPack.
A loopback #142 run reached two active workers, one queued task, inherited
fixture model and explicit recovery after Host restart.

In a separate Linux ARM64 replay on macOS ARM64, the local
`rust:1.94.0-bullseye` image built the release Host with glibc 2.31, image
pulls disabled and `--network none`. The target directory initially held
only the registry index and crate archives. The resulting AArch64 ELF
started in a second disconnected container. An empty Cargo home and empty
target directory failed offline resolution for `anyhow` (exit 101).

On Galaxy Kylin V10 SP1 (2403), build 20240407, aarch64, glibc 2.31, the
approved 0.25.0 DEB was extracted under a fresh temporary directory. The
existing installation and profiles were not used. Both passes ran under
`unshare -Urn` without a route using Node 24.11.1 from the extracted runtime.
The models.dev parser and its workspace dependencies were bundled with esbuild
for the guest. The original afterPack hook, Office selector, archive inspector
and plugin verifier ran on the guest. Each pass copied the three reviewed
builtin trees, skills and generated UI assets, staged Office and the calculator,
reused the dated catalog and called `smokeTestOfflineOffice(resources)`.
The smoke check constructs Word and PowerPoint documents, imports the approved
Python packages and starts headless LibreOffice and pdftoppm.

From each fresh `resources` directory, with GNU tar 1.30, run:

```sh
tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner --format=gnu -cf - . | sha256sum
```

Both staged resource trees produced
`ccbdb515a7495bf26bebd81886fad3459594ad914265738efa3669cc17710f30`.
This comparison includes the runtime and notices, plugins, skills, generated
UI and catalog. The desktop archive, icon, native Host, sidecar and final DEB
are outside this resource rehearsal. Keep the [glibc and installed package
checks](../spec/06-delivery/kylin-arm64-offline-install.md) for #145.
