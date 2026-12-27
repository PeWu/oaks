# @oaksjs/devtools

## 0.3.7

### Patch Changes

- Expand the Dev Shell locale selector to all 15 supported locales (`bg`, `cs`, `de`, `en`, `es`, `fi`, `fr`, `hu`, `it`, `nl`, `pl`, `pt`, `ru`, `sv`, `uk`).
- Updated dependencies: `@oaksjs/plugin@0.1.12`.

## 0.3.6

### Patch Changes

- Return `UNSUPPORTED_METHOD` for unknown RPC methods in `createMockPluginHost()`.
- Rebuild the bundled Dev Shell UI (`dist/ui/app.js`) with `@oaksjs/shell@0.2.10` and `@oaksjs/plugin@0.1.11`.
- Updated dependencies: `@oaksjs/plugin@0.1.11`, `@oaksjs/shell@0.2.10`.

## 0.3.5

### Patch Changes

- Rebuild the bundled Dev Shell UI (`dist/ui/app.js`) with `@oaksjs/datasource@0.2.9` to include the `LINE_RE` backtracking fix.
- Updated dependencies: `@oaksjs/datasource@0.2.9`.

## 0.3.4

### Patch Changes

- Add `--artifact` raw manifest validation and `--registry` 3 MiB bundle budget enforcement to `oaks validate`.
- Rebase relative `bundleUrl` paths when `oaks pack` emits manifests.
- Settle pending lifecycle promises and reject new operations when closing the mock host, and add `host.waitForSettingsSchema()`.
- Add native labels and accessible descriptions for generated Dev Shell settings controls, and query-error retry UI in starters.
- Updated dependencies: `@oaksjs/plugin@0.1.9`, `@oaksjs/shell@0.2.7`, `@oaksjs/datasource@0.2.7`.

## 0.3.3

### Patch Changes

- Allow `oaks validate` (`validateBundleManifest`) to assemble and validate minimal source manifests cleanly.
- Add UX/i18n/CSP parity warnings to `oaks pack` and `oaks validate`: `locales` ↔ `PLUGIN_README.<lang>.md` parity, literal `\n` escapes and line-aware >300-char checks in `CHANGELOG.md`, and `fetch('blob:...')` detection in bundled JS.
- Add optional `allowedQueries` enforcement and `hostShortcuts` recording to `createMockPluginHost`, and add narrow-pane width presets (`320px`, `360px`, `420px`, `100%`) plus full ARIA tab semantics to `oaks dev`.
- Updated dependencies
  - @oaksjs/plugin@0.1.7
  - @oaksjs/shell@0.2.5
  - @oaksjs/datasource@0.2.6

## 0.3.2

### Patch Changes

- Fix `createMockPluginHost`: support `'gedcom'` (`{ records: [] }`) and `'wikitree'` (`{ people: [] }`) default empty payloads, default `init.pluginState` to `null` (matching `PaneSession`), and fix `init.activeFormat` JSDoc.
- Watch `manifestDir` with filename filtering in `startDevServer()` so atomic-save editors reliably trigger rebuilds.
- Updated dependencies
  - @oaksjs/plugin@0.1.6
  - @oaksjs/shell@0.2.4
  - @oaksjs/datasource@0.2.5

## 0.3.1

### Patch Changes

- Add `createMockPluginHost` `MessageChannel`-based protocol test harness (`@oaksjs/devtools/test-harness` and `@oaksjs/devtools`) for Vitest plugin lifecycle testing.

## 0.3.0

### Minor Changes

- Auto-discover sibling `PLUGIN_README.<locale>.md` files during manifest assembly (`oaks pack` / `oaks dev`) to populate `manifest.locales.<locale>.readme` without overriding inline entries, and watch them in `oaks dev`.
- Polish Dev Shell UI copy, CLI messages, and documentation.
- Require `@oaksjs/plugin@^0.1.2` for `manifest.locales` validation support.

## 0.2.1

### Patch Changes

- Updated dependencies
  - @oaksjs/shell@0.2.1
  - @oaksjs/datasource@0.2.1

## 0.2.0

### Minor Changes

- Add piece-based manifest assembly to `@oaksjs/devtools`:

  - New `--manifest-out <path>` option on `oaks pack` to emit an assembled, validated manifest JSON without mutating source `manifest.json`.
  - New `--bundle-url`, `--version`, `--release-date`, `--readme`, and `--changelog` flags on `oaks pack` (plus `--readme` and `--changelog` on `oaks dev`).
  - Automatic fallback to sibling `package.json` (`version`, `license`, `repository`, `homepage`, `author`, `description`), `PLUGIN_README.md`, and Keep-a-Changelog `CHANGELOG.md` (deriving `changelog` entries and `releaseDate`).
  - Exported `assembleManifest`, `parseChangelogMarkdown`, and `normalizeRepositoryUrl` via `@oaksjs/devtools` and `@oaksjs/devtools/manifest`.

## 0.1.1

### Patch Changes

- Validate npm OIDC Trusted Publishing and provenance attestations.
- Updated dependencies
  - @oaksjs/plugin@0.1.1
  - @oaksjs/shell@0.1.1
  - @oaksjs/datasource@0.1.1
