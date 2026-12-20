# @oaksjs/plugin

## 0.1.6

### Patch Changes

- Fix `createSvgViewport` pointer tracking (`activePointerId`) and timer-cleared click suppression so out-of-pane drag releases never swallow subsequent clicks.
- Add `--oaks-surface-solid` light/dark token, responsive `flex-wrap: wrap` narrow-pane selection pill styling, inline variant for `createNoticeBanner`, optional 4th center button (`⌖`) on `createCanvasToolbar`, and `role="status"` + `aria-live="polite"` on `createEmptyState`.
- Add `autoMountPlugin`, `formatPersonDisplayName`, `sanitizeSex`, `sanitizeCssColor`, `isColorDark`, `wrapSvgPrintHtml`, and `svgToCanvas` helpers to `@oaksjs/plugin/helpers`.
- Preserve `OaksProtocolError.code` in `onExport` error responses, wire shell-initiated `cancelRequest` to an `AbortController` map passed to `onExport`, and remove `attachPort` from `window.__OAKS_PORT_CALLBACKS__` in `destroy()`.
- Sync `manifest.v1.schema.json` `previewImage` and `screenshots[].url` patterns with `manifest-validator.ts`.

## 0.1.5

### Patch Changes

- Add shared `createSvgViewport`, `isPartialSubgraph`, and `mergeSettings` helpers to `@oaksjs/plugin/helpers`, and include dark-mode pill hover and narrow-pane stacking in `OAKS_THEME_CSS`.

## 0.1.4

### Patch Changes

- Add optional `--oaks-*` light/dark theme tokens (`OAKS_THEME_CSS`, `applyOaksTheme`) and consistent UI chrome helpers (`createCanvasToolbar`, `createSelectionPill`, `createNoticeBanner`, `createEmptyState`) to `@oaksjs/plugin/helpers`.

## 0.1.3

### Patch Changes

- Add optional `gedcomVersion` field on `GedcomData` to preserve GEDCOM version semantics on partial subgraphs.

## 0.1.2

### Patch Changes

- Add optional `manifest.locales` for localized catalog metadata (`title`, `description`, `readme`) with validation and `resolveLocalizedManifestMetadata` helper.

## 0.1.1

### Patch Changes

- Validate npm OIDC Trusted Publishing and provenance attestations.
