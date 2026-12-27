# @oaksjs/plugin

## 0.1.12

### Patch Changes

- Expand `formatSimpleDate`, `formatYear`, and `formatLifespan` qualifier labels to all 15 Topola Viewer locales (`bg`, `cs`, `de`, `en`, `es`, `fi`, `fr`, `hu`, `it`, `nl`, `pl`, `pt`, `ru`, `sv`, `uk`).
- Add suffix qualifier support in `applyQualifier()` for Finnish (`after`, `between`) and Hungarian (`before`, `after`, `between`).

## 0.1.11

### Patch Changes

- Add optional `HostCapabilities` / `PluginRuntimeCapabilities` capability negotiation types and the `UNSUPPORTED_METHOD` error code.
- Reply with `UNSUPPORTED_METHOD` for unknown shell-to-plugin RPC requests, reject `export` before initialization finishes, deduplicate `init`, accept optional `QueryCallOptions` (`signal`) in `openPersonLink()`, and add `forwardHostShortcuts` option to `createPlugin()`.
- Add `strict` option (default `true`) to `validatePluginManifest()` for forward-compatible host parsing, and enforce safe `bundleUrl` patterns in both the runtime validator and `manifest.v1.schema.json`.

## 0.1.10

### Patch Changes

- Add neutral `--oaks-selection`, `--oaks-selection-soft`, and `--oaks-selection-shadow` theme tokens for chart selection highlights while keeping `--oaks-accent` blue for UI controls and links.
- Suppress default mouse-click focus outlines with `:focus:not(:focus-visible) { outline: none; }` in `OAKS_THEME_CSS`.

## 0.1.9

### Patch Changes

- Add optional `HubPerson.parentFamilyLinks` for pedigree metadata and `getAllScope` support.
- Sync `document.documentElement.lang` on init and locale changes.
- Preserve compact date qualifiers in `formatYear` and `formatLifespan`.
- Snapshot FIFO notification tail in `onExport` while respecting `AbortSignal`, and add per-subscriber cancellation in `createMediaCache`.
- Adjust touch toolbar and re-root pill CSS spacing for narrow viewports.

## 0.1.8

### Patch Changes

- Fix `createSvgViewport` pointer capture: defer `setPointerCapture` until the pointer crosses `dragThresholdPx` (or a two-finger pinch starts) so browser clicks and double-clicks on inner SVG elements are never retargeted to the viewport wrapper.
- Add optional `previewImageDark`, `previewIcon`, and `previewIconDark` fields to `PluginManifest` and `validatePluginManifest`.

## 0.1.7

### Patch Changes

- Serialize incoming state notifications (`setTheme`, `setLocale`, `setSettings`, `setRootPerson`, `setSelectedPerson`) until `onInit` resolves so they never race with plugin initialization.
- Forward unhandled host-level keyboard shortcuts (`Escape`, `/`, `Cmd/Ctrl+K`, `Alt+1/2/3`) outside text inputs via the `hostShortcut` notification, and add `'PRIVATE_PROFILE'` to `ErrorCode`.
- Upgrade `createSvgViewport` with `touch-action: none`, `setPointerCapture`/`releasePointerCapture`, two-finger pinch-to-zoom, smooth `deltaY`-scaled wheel zoom, `prefers-reduced-motion` support, optional `onCenter` toolbar button, keyboard pan/zoom, `resetNoticeDismissed()`, and `.oaks-viewport-host` container support.
- Upgrade `OAKS_THEME_CSS` and chrome helpers: add `--oaks-text-secondary` and `--oaks-error-*` tokens, darken light `--oaks-text-muted` to `#475569` for WCAG AA contrast, raise narrow-pane pill stacking to `480px`, add `role="toolbar"` + `pointer: coarse` 44×44px touch targets, add `tone` (`info`/`warn`/`error` with `role="alert"`) to `createNoticeBanner`, and preserve focus on `createSelectionPill` / `createNoticeBanner` updates.
- Fix `mergeSettings` to ignore explicit `undefined` values, prevent invalid calendar day rollover in `formatDateParts`, add `compact` option to `formatSimpleDate`, respect `scope.truncated === false` in `isPartialSubgraph`, enhance `isColorDark()` with named/alpha/percentage-RGB/HSL support, resolve `--oaks-*` CSS variables in `svgToCanvas` / `svgToPngArrayBuffer` (`resolveOaksCssVariables`), and export `wrapPrintHtml()` and `validateSettingsSchema()`.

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
