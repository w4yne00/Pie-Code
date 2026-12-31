# Pi 1.11.0 offline runtime assessment

Issue #139 · 2026-12-31 · Decision: **defer the upgrade**.

The isolated 1.11.0 experiment exercised the same basic runtime workflow as
1.10.0, but the existing identity contract tests do not all pass. The
experimental patch port and dependency graph have not been qualified for
release, and no 1.11.0 offline DEB was built. Keep production on 1.10.0 until
those differences and the remaining installed-package checks are resolved.

## Candidates and environment

Both sidecars were built from `1b52a6b8a14fc9c9a96f4c0604c5f343ac120107`,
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

## Results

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

## Evidence and remaining release gates

Raw synthetic reports, traces, experimental patches and measurement scripts
were retained temporarily on the guest and build host. They have not been
archived as durable release artifacts. Selected SHA-256 values:

| Evidence | SHA-256 |
| --- | --- |
| Baseline / candidate loopback traces | `cb555841fdb195cc6c6571e52fad6b4a80ff56cfc3b04d7844145619fa4d3b22` / `fa7188b07cd4ef4dd646007750bf7e02bd9555a82549078e8d7ed38e58788a35` |
| Baseline / candidate simulated-intranet traces | `a524a51b9ac6226aaa7048882142c2f8e45b62cffda1ed48f29f292da7168e0d` / `338c139a25cf89583d424ccd574c3206469649ae183efe72e25e0210caeb9720` |
| Positive-control trace | `4387e4eb2dff725f1e1069ed179a8594a831538b02ef25278057726dc4e6cbd6` |
| Startup samples | `f631dc8037cd6c845ce4b263a6bfef963105b3a8de8237f80c15c5d0207a53f6` |

Before reconsidering adoption, review and test all three patch ports and the
identity changes; freeze and audit the full ARM64 dependency graph and build
an inspected offline 1.11.0 DEB. Run the installed desktop comparison,
including actual startup and sustained resources, configured intranet model
transport, public-egress tracing, and upgrade/rollback on Kylin. Record the
actual candidate revision, DEB hash, environment and durable raw evidence.

## Implementation path

1. Port the three checked-in patches to the 1.11.0 package contents, review
   each functional hunk, pin the entire Pi release group, and regenerate the
   lockfile. Verify a clean frozen-lockfile installation from the audited
   offline ARM64 dependency set.
2. Set the desktop agent identity to `{ attribution: null, client: "" }` and
   update version-specific expectations. Add regression coverage for both
   first-party and third-party request headers, and verify that the native
   session's separate attribution policy remains unchanged.
3. Build the production ARM64 package and repeat the actual installed-desktop,
   model-transport, egress, upgrade and rollback checks above. Keep the existing
   1.10.0 release available until those gates and patch reviews pass.
