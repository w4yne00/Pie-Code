# Scratch Calculator 0.3.4 in the Kylin ARM64 DEB

For [#129](https://github.com/w4yne00/Pie-Code/issues/129), the user confirmed
permission to redistribute this version with Pie Code. This records that
confirmation only. It makes no claim about standalone redistribution,
other versions or a public source license.

Keep the original archive outside Git. Supply it to the [dedicated build](kylin-arm64-offline-install.md)
as a local input. The Linux ARM64 DEB build with the staged Office Runtime
requires this archive and a single DEB target. Generic builds skip staging.
The build copies seven runtime files unchanged, adds notices and sets
`enabledByDefault` to false in the manifest. It refuses an existing destination.
The DEB checker verifies the full staged file set by digest and rejects
renamed copies. The Log Viewer exclusion remains in force.

## Reproduce the lightweight checks

Use Node 22.23.1 and Python 3 on POSIX from the repository root.

```sh
export PIE_SCRATCH_CALC_ARCHIVE=/private/path/to/pi.scratch-calc-0.3.4.piplug
python3 scripts/inspect-local-scratch-calc.py "$PIE_SCRATCH_CALC_ARCHIVE"
node --test apps/desktop/test/local-scratch-calc.test.mjs apps/desktop/test/log-viewer-qualification.test.mjs
```

The inspector verifies size, SHA-256 and ZIP integrity before staging.
With no destination it only previews the manifest. Run the tests with the
archive set. Skipped archive tests provide no qualification evidence.
The test runs the pinned command and inline panel logic with synthetic
DOM and storage. A fresh panel reads the saved line. This does not test
Electron persistence, project changes, network isolation or ARM64 execution.
Run the [desktop scenario](e2e/plugins-and-extensions.md#e2e-kylin-scratch-calc)
before acceptance.

The original manifest omits `enabledByDefault`. Host builtin discovery
defaults to enabled when it has no stored choice. The build changes only
that field to `false`. Host retains a user's prior choice on rediscovery.
The plugin declares only `ui.panel`. Activation on startup or on
`scratchCalc.open` registers the command. Invoking it opens the panel.
The entry unregisters the command on unload.

The panel uses the host appearance bridge and browser clipboard writes
for text and images. Drafts use `scratch-calc-drafts.v2`, with migration
from `scratch-calc-history.v1`. Theme uses `scratch-calc-theme.v1`.
The host uses a persisted partition keyed by plugin ID. Drafts are local
to the profile and shared across authorized projects. Only committed lines
are covered by recovery. The archive has no native modules or external
runtime dependencies. No changes to existing grants or installed copies
are required.

## Evidence for the pinned input

- The [market catalog](https://plugins.aiuo.net/catalog.json) and the
  [distribution catalog](https://github.com/AIUO-Net/pi-desktop-plugins/blob/main/catalog.json)
  agreed on the following [archive](https://github.com/AIUO-Net/pi-desktop-plugins/blob/main/packages/pi.scratch-calc-0.3.4.piplug).
  The market origin returned a 1,626-byte HTML page for the relative path.
  The distribution archive is a 444,471-byte store-only ZIP with SHA-256
  `21c759a0caf1f776a77342ae5aa8b20dfed4418ed18b484dbe184e2ef04effb6`.
  Community publisher verification was false. No independent signature was verified.
- [Source at v0.3.4](https://github.com/Tioit-Wang/pi-desktop-plugin-scratch-calc/tree/a3438a0cce7c6cae00920858cae5726764e948ab)
  matched all ten paths. Two files matched byte for byte and eight differed
  only in line endings. The README example still names 0.3.3. Neither the
  tagged source nor the package provided a plugin license grant.

## Third-party notice for the reviewed copy

`renderer/lucide.min.js` identifies Lucide 0.460.0. The SHA-256 of the file
as stored in the 0.3.4 `.piplug` archive, with CRLF line endings intact, is
`328743d74b3305fe489ecd6f5b4db6113877ffad434e262381c2c188caefa4bb`.
The archive omits the license referenced in its header. The bundled
[NOTICE.txt](../../../scripts/scratch-calc-NOTICE.txt) includes the
[Lucide ISC notice](https://github.com/lucide-icons/lucide/blob/0.460.0/LICENSE)
and [Feather MIT notice](https://github.com/feathericons/feather/blob/v4.29.2/LICENSE).
