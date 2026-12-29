# Bundled Official Enhancements

The source of truth is the separate `Tioit-Wang/pi-plugin-official-enhancements`
repository. The historical panel snapshot in this directory predates memory
and grouped suggestions. Do not use its local build script to overwrite the
bundled panel.

Desktop ships the CommonJS runtime and built panel from
`apps/desktop/resources/plugins/pi.official-enhancements`. The bundled defaults
live in the runtime entry: automatic titles, suggestions, and prompt enhancement
start disabled, and persisted settings win. Optional features keep their
manifest grants but do not run model-backed work or expose memory actions while
disabled.

The Pie Code 0.25 bundle is synced from upstream plugin source
`Tioit-Wang/pi-plugin-official-enhancements` commit `11c71a7` through Desktop PR
#2965 (merge `6f5bc60767da6892f650d665b37a5b2fb3ff69cf`). Build and test in the
upstream checkout with `node build.mjs` and `node --test scripts/*.test.mjs`.
Sync the reviewed runtime (`main.js`, `agent/`, `memory/`, `manifest.json`),
`views/index.html`, notices and docs. Keep `enabledByDefault: true` in the
bundled manifest, keep the three model-backed capabilities opt-in in the
bundled runtime and README, and never copy local settings or memory data. Then
run from the Desktop repository root:

```sh
node --test apps/desktop/test/bundled-official-enhancements.test.mjs
node scripts/e2e-plugin-ui-slots.mjs --enhancements
```

Apply `memory-proposals.patch` from this directory with
`git apply --unidiff-zero` in the pinned upstream checkout before building
the panel. The patch restores the pending proposal review controls.

Commit the generated panel with any source changes. Keep the upstream license
and dependency notices with the runtime and update notices when changing
bundled dependencies.

## Pie 0.25.2 selection

Use a Pie adaptation of the 0.15.0 bundle in
[PI-Desktop v0.25.2](https://github.com/vastsa/PI-Desktop/tree/b24bb2ab77b6e69bc15be2bae28c7218ed73fe8e/apps/desktop/resources/plugins/pi.official-enhancements).
This is a source port onto the 0.14.1 base above. No marketplace binary,
new dependencies or native modules are imported. The upstream license
(LGPL v3 text) and third-party notices match the existing files.

Reviewed upstream inputs (SHA-256 before adaptation):

| File | SHA-256 |
| --- | --- |
| manifest.json | 91d450a177014527df312e1a8699db7ab73181772855a1e71acd1c598c164fdd |
| main.js | 036d758981b44d1905d49e4fd56d3518dab6941bb5c69a503059506d0e8cb6d2 |
| memory/model.js | 6ded2f66b9aa77cfb0f5e827ced61e1570704b455c217880f4329fe916885e5f |
| memory/service.js | af4940bad1037fede4314a3ae218889329ec661c6577bf04231474720347f891 |

Port the overview formatter and service read guard. Use Pie's per-turn
`modelContext` hook with the new `agent.modelContext` permission in place
of upstream `sessionContext`. Keep Pie's active-session checks, opt-in titles,
proposal review, storage and lossless compaction. Retain the Pie title
normalizer and trusted extension. Do not import upstream session cache keys
or replace the reviewed panel. After the base panel build, run
`node apps/desktop/plugin-sources/official-enhancements/panel-copy.mjs`
from the repository root for the localized recall and intranet hints and the
missing-model options. The script checks the generated selectors against
the reviewed panel and can be applied again without changing the output.
Rollback restores the previous bundle with its matching profile backup.
