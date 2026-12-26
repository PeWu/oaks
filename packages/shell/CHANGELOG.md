# @oaksjs/shell

## 0.2.10

### Patch Changes

- Emit default `hostCapabilities` (configurable via `PaneSessionOptions.hostCapabilities`) and add `maxConcurrentRequests` limiting in `PaneSession`.
- Harden runtime message handling in `PaneSession` and `buildSrcdocHtml` (validate `protocolVersion`, `requestId`, response payloads, `selectPerson`, and `updateSettingsSchema`; leave `rootPersonId` unchanged until host confirms).
- Add `strictManifest` option (default `false`) to `PluginBundleLoader` for forward-compatible manifest validation.
- Updated dependencies: `@oaksjs/plugin@0.1.11`.

## 0.2.9

### Patch Changes

- Add `resolveGedcomExid()` helper and resolve GEDCOM `EXID` entries in `gedcomToHub()`: `http(s)` `TYPE` URIs map to `externalLinks` (deduplicated against `WWW`), and non-`http(s)`, malformed, or typeless `EXID`s map to `attributes` (`type: 'EXID'`).

## 0.2.8

### Patch Changes

- Add neutral `--oaks-selection`, `--oaks-selection-soft`, and `--oaks-selection-shadow` tokens and `:focus:not(:focus-visible) { outline: none; }` to the iframe base stylesheet.
- Updated dependencies: `@oaksjs/plugin@0.1.10`.

## 0.2.7

### Patch Changes

- Guard `MediaProxy` with generation counters so late reads cannot refill cleared caches.
- Make `validateAndOpenPersonLink` abort-aware and switch `defaultWindowOpener` to an isolated `noopener,noreferrer` anchor click.
- Handle late `oaks:dev-ready` via `devCandidate` port tracking.
- Reserve imported GEDCOM IDs before allocating synthetic IDs, add GEDCOM 7 `SNOTE` support, fix Gramps `Occupation` projection, preserve open periods, and select parent families atomically with pedigree/date-status round-trips.
- Bound `HybridPersonSearch` results and guard against stale indexing.
- Updated dependencies: `@oaksjs/plugin@0.1.9`.

## 0.2.6

### Patch Changes

- Add pure-JS SHA-256 fallback in `sha256Hex()` when `crypto.subtle` is unavailable (enabling plugin SHA-256 verification on plain LAN HTTP self-hosted origins).

## 0.2.5

### Patch Changes

- Fix `validateAndOpenPersonLink` false `popup_blocked` in browsers by opening default links via a detached `<a target="_blank" rel="noopener noreferrer">` click (avoiding WHATWG `window.open(..., 'noopener')` always returning `null`) while preserving custom `windowOpener` hooks.
- Eliminate dark-mode white iframe flash by accepting `theme` and `locale` in `buildSrcdocHtml()` and syncing the new `--oaks-text-secondary`, `--oaks-text-muted`, and `--oaks-error-*` tokens with `@oaksjs/plugin/helpers`.
- Leave unnamed GEDCOM individuals with empty `full: ''` in `gedcomToHub()` and `PaneSession` instead of substituting raw xref IDs (`"I42"`).
- Set localized `iframe.title` in `mountBundle` and `mountDevMode`, forward `hostShortcut` notifications to `PaneSessionCallbacks.onHostShortcut`, tear down the iframe on post-ready `fatalError`, avoid posting state notifications before `init` is sent during `booting`, classify `PRIVATE_PROFILE` in `classifyErrorCode`, and clean up `printIsolatedHtml` via `afterprint` with a 60s fallback and 800×600 hidden frame.
- Updated dependencies
  - @oaksjs/plugin@0.1.7

## 0.2.4

### Patch Changes

- Fix `buildPrintHtmlDocument()` CSP bypass by parsing via `DOMParser` (or stripping comments and unconditionally prepending a host-owned `<head>` with `PRINT_HTML_CSP`) instead of regex-injecting into untrusted HTML.
- Enforce `manifest.capabilities.queries` in `PaneSession` (`srcdoc` mode rejects undeclared query methods with `FORBIDDEN`) and validate plugin RPC `params` shapes (`INVALID_PARAMS` on malformed inputs).
- Add optional `{ timeoutMs, signal }` cancellation controls to `PaneSession.export()`, and sanitize exported filenames and validate MIME types per format in `exportResultToBlob()`.
- Support Unicode non-Latin scripts in `HybridPersonSearch` tokenization (`/[^\p{L}\p{N}]+/u`) and sync `--oaks-surface-solid` theme tokens in `buildSrcdocHtml()` with `@oaksjs/plugin/helpers`.
- Updated dependencies
  - @oaksjs/plugin@0.1.6

## 0.2.3

### Patch Changes

- Inject baseline light/dark `--oaks-*` CSS custom properties and `color-scheme` into `buildSrcdocHtml()` so all sandboxed plugin iframes share consistent theme tokens.
- Updated dependencies
  - @oaksjs/plugin@0.1.4

## 0.2.2

### Patch Changes

- Decode GEDCOM 5.5.1 and 7.0 escaped `@` characters in `gedcomToHub()` and export `isGedcom7Version`, `getGedcomVersion`, `isGedcom7`, and `unescapeGedcomText` helpers.
- Updated dependencies
  - @oaksjs/plugin@0.1.3

## 0.2.1

### Patch Changes

- Replace `parse-gedcom` with a zero-dependency single-pass streaming GEDCOM AST parser and add allocation-free ASCII date parsing fast paths.
- Omit placeholder `WT#<numId>` parent families in `wikitreeToHub` when parents are absent from the subgraph.

## 0.1.1

### Patch Changes

- Validate npm OIDC Trusted Publishing and provenance attestations.
- Updated dependencies
  - @oaksjs/plugin@0.1.1
