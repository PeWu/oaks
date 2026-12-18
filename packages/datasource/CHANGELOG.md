# @oaksjs/datasource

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
