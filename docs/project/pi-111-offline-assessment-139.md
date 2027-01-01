# Pi 1.11.0 offline runtime assessment

Issue #139 · 2026-12-31 · Decision: **hold the production rollout pending installed-package checks**.

The corrected 1.11.0 sidecar passed the identity contract and both isolated
Kylin network fixtures. The [corrected candidate](#corrected-candidate-and-replay) supersedes the original experiment below.
The installed 1.11.0 desktop, production DEB and configured intranet model
remain release gates. The assessment uses the same released Host for both
runtimes, independently of storage or unrelated test changes.

## Original candidates and environment

Both original sidecars were built from `1b52a6b8a14fc9c9a96f4c0604c5f343ac120107`,
the `origin/main` revision at the start of this assessment. The baseline uses
the checked-in 1.10.0 lock and patches. The experimental candidate changed
the Pi release-group pins to 1.11.0 in a scratch copy, ported the three patches
for installation, and generated a separate lockfile. Neither the candidate
pins nor its patches are proposed for production in this change.

Tests ran on the same UTM guest: Kylin V10 SP1 (2403), ARM64, Linux
`5.4.18-110-generic`, glibc 2.31, four vCPUs and 8,145,916 KiB memory. The
runtime harness used Node 24.20.0 and the real Host binary extracted from the
released Pie Code 0.25.0 ARM64 DEB, whose SHA-256 is
`98b16becfcc8456afb1c804ac57feb1da0083c7d30fbc3d63d66e4f61948f920`.
The same Host, harness and inputs were used for both sidecars. This is a
runtime comparison using a released Host, not an installed 0.25.2 desktop or
an end-to-end test of a candidate DEB.

| Artifact | SHA-256 |
| --- | --- |
| 1.10.0 sidecar | `35e2cb7dabba9c45b444791bb10bbfbe7be04122c6e525d18ba7f9323f570081` |
| 1.11.0 sidecar | `2e5c490c801633c6b8587a386d31f73731ddff27ac4865d2fc52ca1bda8f03ce` |
| Experimental 1.11.0 lockfile | `9d1f9c2e7562492bc0ee60f9057b9955d60eccb5fdd35637dc9d018c093eac1f` |
| ARM64 Node 24.20.0 archive | `5f4ddab610c1ab2016b3c227cebdbf6d9495161487e4739c7b90090595f465f7` |
| Extracted 0.25.0 Host | `bb298567ab30fada18b52b15adb5cbd738e0d1324a35d3ef88182d74f792284b` |

## Patch and dependency review

| Pie patch | Assessment |
| --- | --- |
| `pi-agent-core` | Forwards hosted-search events and preserves local-request error details. The 1.10.0 patch applied in a text dry run; the experiment regenerated it against 1.11.0. Behavioral compatibility is not established for every provider and error path. |
| `pi-ai` | Covers hosted-search replay and events, request errors, reasoning replay, strictness, identity and token estimation across adapters. Its first Anthropic hunk failed against 1.11.0 because the upstream import changed. The experiment updated that context and regenerated the patch; the identity differences below remain unresolved. |
| `pi-coding-agent` | Covers model-aware context estimation and compaction, hosted-search summaries, image handling and Native telemetry opt-out. A permissive `patch --dry-run` succeeded, but pnpm rejected the original patch against 1.11.0; regeneration against the new package was needed. Applicability alone does not prove the port. |

The scratch patch SHA-256 values were `9e345db6a76a36cf0876be8ee897d7c661c6b436ff0dbbf24345f41d05ae7128`
(`pi-agent-core`), `dfb374ca9a7092792deac7694b8da4be962a1021e7c6a5362a0f73b1be5511af`
(`pi-ai`) and `8529be674c9cc12bb975538be6f854de76828bc3a28bf8593010f92e559f9ab4`
(`pi-coding-agent`).

The experimental lock moves the eight Pi packages to 1.11.0 and changes
`minimatch` 11.0.9 to 11.0.13; it also changes a resolved AWS credential
provider from 3.972.83 to the existing 3.972.82. All three inspected package
manifests retain Node `>=22.19.0`. Both bundled Photon and QuickJS WASM files
have identical hashes across the two builds. On the Kylin guest, Node compiled
both WASM files and each image worker processed a one-pixel PNG. This does not
prove QuickJS execution, the full Linux ARM64 dependency closure, or offline
installation of a 1.11.0 package.

The 1.11.0 npm archives used for the three patched packages have SHA-256:

| Package | SHA-256 |
| --- | --- |
| `pi-agent-core` | `c9e101a69a5046a66857abe37d9f9176d56bab90b47c474f37f8777a429b7ed4` |
| `pi-ai` | `b1ccd2f7bdb787ed8d7ee7255e7354a691f9a0a6108addbc6637ef751453ee01` |
| `pi-coding-agent` | `a8d6a684af4c6744dafc12a72a58e85aa188534f54dee4db03a277e3a9e2638e` |

## Original experiment results

- The `e2e-file-recovery` fixture passed for both sidecars with the same real
  Host and controlled Responses-compatible model. Each run produced nine
  requests, eight tool deliveries and four terminal states: two completed,
  one aborted and one retry-budget error. It exercises responses, approved and
  rejected writes, cancellation, compaction, restart and recovery. It does
  not exercise every model adapter or a real intranet model.
- Process-tree `strace` checks in a loopback-only network namespace passed for
  both runs with `PI_DESKTOP_DISABLE_PLUGIN_MARKET=1`, matching the offline
  desktop's Host configuration. A control attempting `192.0.2.1` was rejected
  by the checker. A second pair used a fixture bound to `10.139.0.1` on a
  dummy interface inside an isolated namespace; the checker allowed only that
  address and loopback, and both runs passed. This is a simulated intranet on
  one guest, not a cross-host network test.
- The first trace pair omitted the offline desktop's market-disable setting.
  Both failed the network checker because the standalone 0.25.0 Host launched
  `curl` for the plugin catalog and attempted DNS; the namespace blocked the
  attempts. The later passing traces use the correct configuration. This
  fixture setup failure is not attributed to the Pi version.
- Five alternating sidecar starts measured process spawn to `sidecar.health`
  and Linux `VmHWM` at health. Median 1.10.0: **154.09 ms / 81,992 KiB**;
  median 1.11.0: **167.55 ms / 82,476 KiB**. This small, uncontrolled sample
  is a startup smoke measurement, not a desktop startup or sustained-resource
  benchmark. A single full fixture run took 4.08 s versus 4.13 s; its
  `/usr/bin/time` maximum RSS was 124,632 versus 134,312 KiB and is not a
  process-tree memory measurement.
- On the macOS ARM64 build host, both sidecars built and passed Agent Runtime
  typechecking. The unchanged 1.10.0 runtime suite passed **2,263 tests**.
  The 1.11.0 experiment passed **2,256** and failed **7**. Five failures were
  solely version-pinned User-Agent expectations; after updating only those
  scratch test expectations to 1.11.0, those five passed. Two failures
  remained: the identity passed to the provider contains an extra
  `client: "pi-agent-core"`, and `getIdentityHeaders` produces a User-Agent
  without the `pi-ai` suffix expected by the existing contract test. The
  loopback Anthropic test still confirms no Pi attribution headers after its
  version expectation is updated. Do not infer a security failure from these
  differences without further wire-level review.
- A follow-up scratch experiment set the desktop identity to
  `{ attribution: null, client: "" }`. With the five version expectations
  updated, all **2,263** runtime tests passed. A direct comparison of identity
  headers for pi.dev, OpenRouter, NVIDIA and OpenCode matched 1.10.0 except
  for the version number. This is an implementation candidate, not a release
  qualification or a change to production dependencies.

Individual startup samples, in execution order within each version:

| Version | Health latency (ms) | Peak RSS at health (KiB) |
| --- | --- | --- |
| 1.10.0 | 153.10, 163.94, 154.09, 150.89, 163.59 | 80,064, 79,968, 81,992, 82,204, 82,332 |
| 1.11.0 | 167.55, 173.46, 157.08, 172.33, 158.93 | 80,168, 81,980, 90,512, 82,688, 82,476 |

## Original evidence

The KylinV10 guest retains the original synthetic reports, traces, startup
samples and measurement scripts alongside the baseline, experimental and
corrected bundles. The archive also includes the extracted Host, Node tarball,
tracer, checkers and replay script. Selected original SHA-256 values:

| Evidence | SHA-256 |
| --- | --- |
| Baseline / candidate loopback traces | `cb555841fdb195cc6c6571e52fad6b4a80ff56cfc3b04d7844145619fa4d3b22` / `fa7188b07cd4ef4dd646007750bf7e02bd9555a82549078e8d7ed38e58788a35` |
| Baseline / candidate simulated-intranet traces | `a524a51b9ac6226aaa7048882142c2f8e45b62cffda1ed48f29f292da7168e0d` / `338c139a25cf89583d424ccd574c3206469649ae183efe72e25e0210caeb9720` |
| Positive-control trace | `4387e4eb2dff725f1e1069ed179a8594a831538b02ef25278057726dc4e6cbd6` |
| Startup samples | `f631dc8037cd6c845ce4b263a6bfef963105b3a8de8237f80c15c5d0207a53f6` |

## Corrected candidate and replay

Base `1b52a6b8a14fc9c9a96f4c0604c5f343ac120107`. The corrected candidate was
committed as `4a69ee38a2313f6940859dd06992bd7b332fb37f` and integrated in
#162 at `f0e568ce262047b05f00884ad0586b869cefd48c`. The integrated build
matches the recorded lockfile and sidecar entry hashes below.
The release group uses
1.11.0 throughout. All three patch ports preserve the 1.10.0 added and removed
lines. The port removes scratch backup files and updates upstream context.
It retains the existing AWS credential provider resolution. Desktop supplies
`{ attribution: null, client: "" }` to suppress the agent-core suffix while
preserving the detailed User-Agent. The native session keeps its own policy.

| Corrected artifact | SHA-256 |
| --- | --- |
| Lockfile | `4178a4a2c7cc85c2103e532d1ba7ac0f531107d34c49f66e5d9047aa37dff37d` |
| Sidecar entry | `ae5c01467bcdb6fd57913e20bc7f641d171c24b0b95a38c45aca96fe4b33411a` |
| Full bundle archive | `64dd89689a50a7590bf9f77b7ad6ed6649ea6b846a573bfd1d250be2f277691b` |
| ARM64 Pi TUI X11 module | `63d4545349a25b5c97e352ea6d254cea50ff3c14161212ad3ddb3fc28022ddb5` |

- On the build host, all 2,263 runtime tests, 21 OAuth tests and nine patch
  checks passed. Both dependency and patch gates passed. On a clean manifest
  copy, pnpm 12.8.1 installed 834 packages from a populated store with
  `pnpm install --offline --frozen-lockfile --ignore-scripts --os=linux --cpu=arm64 --libc=glibc`.
  This checks dependency retrieval. It excludes lifecycle downloads and the
  installed Electron package.
- On Kylin, Node loaded the Linux ARM64 Pi TUI X11 module without accessing
  clipboard contents. The candidate executed a QuickJS assertion. Both
  versions compiled both WASM modules and processed a PNG in the image worker.
- The replay used separate network namespaces with no external route. Both
  versions passed loopback and a dummy interface at `10.139.0.1`. Each of the
  four reports contains nine requests, eight deliveries and the same terminal
  sequence (completed twice, aborted, retry budget exhausted). The trace
  checkers found zero outside destinations. The control rejected `192.0.2.1`.
- Five alternating launches per sidecar measured median health latency and
  peak RSS at health of 157.41 ms / 80,348 KiB for baseline and
  159.12 ms / 80,076 KiB for the corrected candidate. These short samples
  cover sidecar startup only.

### Reproduction on Kylin

The local guest archive is `/var/tmp/pie-139-evidence.G4hh1eWx/qualification.tar.gz`
(SHA-256 `843bda14f9af45ce0069b91dbec0c76d4b9b5c283a7dd7f48b01a704547d2a10`).
It contains synthetic request bodies and syscall records. Access is limited
to the guest administrator. It is a local evidence copy, not a public asset.

On a disposable Kylin ARM64 test guest with network-namespace support, verify
the archive hash against the value above, extract it in a new private directory
and run the following
from that directory as the guest administrator:

```sh
sha256sum -c SHA256SUMS
sha256sum -c SHA256INPUTS
(cd fixed && sha256sum -c SHA256SUMS)
(cd replay.Fg7GikAn && sha256sum -c SHA256SUMS)
(cd replay.fEK9zD3R && sha256sum -c SHA256SUMS)
unshare -n sh replay.sh
```

The script was tested from the archived inputs in `replay.fEK9zD3R`.
The SHA-256 of that run's `SHA256SUMS` is
`c2358112ad613da84bbc4550ea6037c828da97db3c61a8f0949da9b8f8a5f253`. It creates a new
directory per run, verifies the original and corrected inputs, runs the
workers and startup probe, and then records the four real-Host fixture runs.
The fixture enforces request ordering, tool results and terminal states.
Compare outcomes and the allowed destinations. PIDs and timing vary per run.

## Outstanding release checks

Build and inspect the dedicated 0.25.2 ARM64 DEB with the approved staged
Office Runtime and Scratch Calculator archive. Record the reviewed commit
and DEB hash. Repeat the installed desktop comparison, sustained process-tree
measurements, configured intranet model transport and egress tracing on the
target network. Exercise upgrade and rollback with disposable data following
the [Kylin acceptance procedure](../spec/06-delivery/kylin-arm64-offline-install.md).
Keep 1.10.0 available for rollback until those checks pass.
