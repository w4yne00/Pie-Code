# Scratch Calculator 0.3.4 local qualification

[Issue #129](https://github.com/w4yne00/Pie-Code/issues/129) permits local
static review. Redistribution remains unverified. The ARM64 DEB check rejects
the manifest ID `pi.scratch-calc` even in a renamed directory or with startup
disabled. This check only examines bundled plugins. It leaves installed
copies, grants and settings alone.

## Reproduce the offline preview

Use Node 22.23.1 and Python 3 on POSIX from the repository root. Keep the
archive outside the checkout and all release inputs.

```sh
export PIE_SCRATCH_CALC_ARCHIVE=/private/path/to/pi.scratch-calc-0.3.4.piplug
python3 scripts/inspect-local-scratch-calc.py "$PIE_SCRATCH_CALC_ARCHIVE"
node --test apps/desktop/test/local-scratch-calc.test.mjs apps/desktop/test/log-viewer-qualification.test.mjs
```

The inspector checks the exact archive bytes before reading the ZIP in
memory. It prints a proposed builtin manifest and the panel's storage keys.
It never extracts files, loads plugin code or writes a profile. Without the
archive variable the positive test skips. A skip gives no package evidence.

The original manifest omits `enabledByDefault`. Host builtin discovery
defaults to enabled when it has no stored choice. The preview changes only
that field to `false`. Host retains a user's prior choice on rediscovery.
The plugin declares only `ui.panel`. Activation on startup or on
`scratchCalc.open` registers the command. Invoking it opens the panel.
The entry unregisters the command on unload.

The panel uses the host appearance bridge and browser clipboard writes
for text and images. Drafts use `scratch-calc-drafts.v2`, with migration
from `scratch-calc-history.v1`. Theme uses `scratch-calc-theme.v1`.
None of these keys includes a project ID. Check the effective storage
partition and recovery on project switch and restart before claiming
isolation. The archive contains no native modules. ARM64 execution remains
untested.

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
The archive omits the license file referenced in its header. Preserve the
[upstream notice](https://github.com/lucide-icons/lucide/blob/0.460.0/LICENSE)
below with any future authorized copy and check the Feather attribution.
This notice covers Lucide only.

```text
ISC License

Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
```
