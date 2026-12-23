# @oaksjs/datasource

## 0.2.9

### Patch Changes

- Eliminate catastrophic regex backtracking in `LINE_RE` inside `parseGedcomRecords()` when scanning long malformed/non-standard GEDCOM lines (preserving leading-zero level fallback matching).

## 0.2.8

### Patch Changes

- Index `http(s)` GEDCOM `EXID` URIs in `GedcomDataSource.getPersonWebLinks()` (deduplicated against `WWW`) so `validateAndOpenPersonLink()` permits opening them.
- Updated dependencies: `@oaksjs/shell@0.2.9`.

## 0.2.7

### Patch Changes

- Reject failed Gramps reads instead of caching empty branches, canonicalize family handles, preserve event roles, expose `parentFamilyLinks`, and avoid leaking session URLs.
- Fix WikiTree depth-two frontier expansion and numeric-only parent handling, and prevent displayed spouses from suppressing descendant branches.
- Add GEDCOM 7 `SNOTE` indexing/scoped inclusion, case-sensitive GEDZIP media indexing, and `GedcomDataSource.getBundledMedia()` (without falling back to remote URLs).
- Reject empty same-name tree replacements before opening write transactions in `LocalTreeStore` and `MemoryTreeStore`.
- Opt `GedcomDataSource` into dataset-scoped `getAllScope` caching.
- Updated dependencies: `@oaksjs/plugin@0.1.9`, `@oaksjs/shell@0.2.7`.

## 0.2.6

### Patch Changes

- Leave unnamed GEDCOM individuals with `name: ''` in `GedcomDataSource` search candidates instead of substituting raw xref IDs, and skip unnamed isolated stubs in `getDefaultRootPersonId()`.
- Surface `PRIVATE_PROFILE` and `NOT_FOUND` errors for redacted/invalid roots in `WikiTreeDataSource` queries and populate `scope.truncated` accurately so complete small neighborhoods are not flagged as partial.
- Add a default 30s fetch timeout (`timeoutMs`) and HTML-response guard (`Content-Type` + buffer sniff) to `loadGedcomFromUrl()`.
- Updated dependencies
  - @oaksjs/plugin@0.1.7
  - @oaksjs/shell@0.2.5

## 0.2.5

### Patch Changes

- Harden `GedcomDataSource`: enforce GEDZIP uncompressed size (256 MB) and entry count (10,000) caps during extraction, use a null-prototype `mediaIndex`, recursively resolve shared `NOTE`/`SOUR`/`OBJE`/`REPO` records in `buildSubgraph()`, and reject `text/html` responses in remote `getMedia()`.
- Upgrade `LocalTreeStore` IndexedDB schema to v2 splitting `trees_meta` and `trees_payload` (with automatic v1 migration) so listing trees and storage usage never load media blobs into RAM; export `TreeStore` interface and reusable `MemoryTreeStore`.
- Harden `WikiTreeDataSource`: cap `profileCache` with an LRU bound (2,000 entries), restrict CORS proxy fallback to network/CORS `TypeError`s, and validate `PhotoData.url` via `new URL()` requiring `https:` (or localhost `http:`).
- Preserve leading spaces beyond the single delimiter space on GEDCOM 5.5.1 `CONC`/`CONT` lines in `parseGedcomRecords()`.
- Updated dependencies
  - @oaksjs/plugin@0.1.6
  - @oaksjs/shell@0.2.4

## 0.2.4

### Patch Changes

- Decode GEDCOM 5.5.1 and 7.0 escaped `@` characters in `GedcomDataSource` (search candidates, web links, media paths) and propagate `gedcomVersion` on returned `GedcomData` payloads.
- Updated dependencies
  - @oaksjs/plugin@0.1.3
  - @oaksjs/shell@0.2.2

## 0.2.3

### Patch Changes

- Handle redacted private and invalid/missing WikiTree profiles cleanly in `WikiTreeDataSource.validateRoot()` with structured error codes (`PRIVATE_PROFILE`, `NOT_FOUND`), and filter nameless redacted stubs out of `fetchPeopleApi()`.

## 0.2.2

### Patch Changes

- Include children and siblings in `WikiTreeDataSource.getPeople()` from flat WikiTree `action=getPeople` responses by indexing profiles on `Father`/`Mother` numeric IDs.

## 0.2.1

### Patch Changes

- Replace `parse-gedcom` with a zero-dependency single-pass streaming GEDCOM AST parser and add allocation-free ASCII date parsing fast paths.
- Updated dependencies
  - @oaksjs/shell@0.2.1

## 0.1.1

### Patch Changes

- Validate npm OIDC Trusted Publishing and provenance attestations.
- Updated dependencies
  - @oaksjs/plugin@0.1.1
  - @oaksjs/shell@0.1.1
