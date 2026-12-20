# @oaksjs/shell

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
