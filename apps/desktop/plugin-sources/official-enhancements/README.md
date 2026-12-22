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
