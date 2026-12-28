# Pie Code File Manager

Desktop ships an MIT build from [File Manager](https://github.com/Tioit-Wang/pi-desktop-plugin-file-manager)
with local Pie changes. The GitHub release API returned HTTP 404 for this
tag on 2026-12-28. The annotated Git tag and its peeled commit were available.
No marketplace package is claimed.

| Input | Pin |
| --- | --- |
| Annotated tag | `v0.17.0` at `9ca409046f1e29844ed89f76e2433e8ea3e72482` |
| Source commit | `5fbfd67465e52f0f7d7634a418ae660eb9458e06` |
| Git tree | `5e3ffc49bf4303b9cb0a432ab0219520f64746a9` |
| Bundled version | `0.17.0-pi.1` |
| View lockfile SHA-256 | `d8acc5261530a9b890697bd196008195dd563949b49d7b4c068d8067ed1ac22d` |
| Source patch SHA-256 | `3c4426169b73f03e54959c8d526b9b2a7ff969b4283e54ec4bb9accc9621a6ad` |
| Local DevKit package SHA-256 | `e4d775826c7e06306491cb9dbd0ab35d491dc44580afe540a3625619ae590233` |

## Scope and permissions

The manifest retains `ui.view` and workspace `fs.read`. Desktop gates
`shell.openExternal`, `session.artifacts.read` and `session.artifacts.preview`
separately. The upstream history context card is omitted. Denying artifact
access leaves Explorer available. A list response with `eligible: false`
identifies an older conversation. Missing eligibility retains compatibility.
Read and preview refusals explain how to grant access after restarting Pie
Code. Desktop remembers each answer for the lifetime of the loaded plugin. Markdown links go through the host
destination policy. Remote workspaces remain read-only.

Local Node file operations and user-initiated Git operations run in the
plugin process. Git synchronization can contact configured remotes. Pie
blocks environment files, checks each session page's folder, uses the
primary project identity, rejects trailing dots and bounds Git waits
even with inherited child pipes. An inactive page cannot adopt the
foreground session's directory.

The source patch adapts Desktop's position, runtime and project-primary
fixes from `vastsa/PI-Desktop` commit `b24bb2ab77b6e69bc15be2bae28c7218ed73fe8e`.
Pie rejects stale coordinates, keeps size, mtime and SHA-256 in saved-line
references and leaves clipboard copying as plain text. Search theming,
GFM and directory browsing are upstream. Office previews use bounded,
read-only parsing of authorized bytes. DOCX shows body text, XLSX shows
cell values and PDF uses offline PDF.js. Save As delegates the retained
version ID to Desktop.

## Rebuild

1. Export the pinned commit as LF files. From the plugin root apply
   `git apply /path/to/Pie-Code/patches/file-manager-0.17.0-pie.patch`.
   This patch replaces the six patches for the 0.9.1 line.
2. In `views-src`, use Node 26.15.0 and pnpm 12.8.1. Run
   `pnpm install --frozen-lockfile --ignore-scripts`, `pnpm typecheck`,
   `pnpm build` and `pnpm verify`. Vite 5.4.21 builds the shipped IIFE.
3. From the plugin root run `node scripts/prepare-package.mjs`, then
   `pi-plugin check dist/runtime` and `pi-plugin pack dist/runtime`.
   Compare every packaged file with the resource directory. Keep Desktop's
   MIT `LICENSE`, CommonJS `package.json` and the PDF.js notices.
4. With Electron 43.6.0 and Playwright 1.62.1 in the plugin QA directory,
   point `PDF_PLUGIN_DIR` at the shipped directory. Run the upstream Electron
   checks for doc-tabs, file-lines, tab-navigation, explorer, markdown and pdf.
   In Pie Code, set `PI_FILE_MANAGER_QA_DIR` to that absolute QA directory
   and run `node scripts/e2e-file-manager-artifacts.mjs` and
   `node scripts/e2e-remote-file-manager.mjs`. Run the Desktop bundled
   plugin, mutation, Git timeout, directory, theme and session tests.
   The artifact fixture models host grants and the dialog. Verify the
   native dialog and real session capture on the integrated build.

## Shipped checksums

| File | Bytes | SHA-256 |
| --- | --- | --- |
| `CHANGELOG.md` | 42783 | `3d942cf408b9c302959a368e37d4e2433053c9e19137eb2d6470b2aba5fe72ca` |
| `LICENSE` | 1067 | `ebaec3ae096498a39f6b86e3ac8017e39818fb5aaff80b452349f94bc275ec0d` |
| `README.md` | 53430 | `9a6c2564c51a0ffcc1b666120277e944fb06b3ff33b8ee5249c411c04396d9af` |
| `git-batch.js` | 2229 | `6fa41b09313a2e7c2140ad6c2dabfc356b5ba8a6392069a410fbb9268e5f4107` |
| `git-history.js` | 17128 | `1c99225cf3d9abb24ec9dbe125c34e7f6df6f0b69533c28331a4bac395ea8154` |
| `git-sync.js` | 22038 | `7d77d52cd75c52c6b5820c01227dd86e4b77c481eaa85988f359aeb91b7fb256` |
| `main.js` | 181103 | `ed37280f1df67a5954609419afddcbf4c4d126355e297a738d3e435cbf455644` |
| `manifest.json` | 6269 | `c21893428ccb0fc9a93f1629665fbe57892233c3b411196bef5b72b0fc128eb5` |
| `package.json` | 25 | `8005a3491db7d92f36ac66369861589f9c47123d3a7c71e643fc2c06168cd45a` |
| `remote-workspace.js` | 4092 | `824659ef3bf66a91b80519edf33c4d4b6c6df7055083e683750783c32ea8c484` |
| `views/assets/index.js` | 6961386 | `daa3eb6bf014f2776eee0025a9befa45b77a2d9d2aa5a81ebb3b5ad249249744` |
| `views/assets/pdfjs-LICENSES.txt` | 61789 | `a8b04e2e9022721482079ee5c85b9f05ae129e6a2cfd59ea67f2629a3fc23640` |
| `views/index.html` | 345 | `771fd3d8afdea7fca75ed1f1918c1ce93ad1c87babdb321cfb85e910465cd2c1` |
