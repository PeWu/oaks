# @oaksjs/shell

## 0.2.1

### Patch Changes

- Replace `parse-gedcom` with a zero-dependency single-pass streaming GEDCOM AST parser and add allocation-free ASCII date parsing fast paths.
- Omit placeholder `WT#<numId>` parent families in `wikitreeToHub` when parents are absent from the subgraph.

## 0.1.1

### Patch Changes

- Validate npm OIDC Trusted Publishing and provenance attestations.
- Updated dependencies
  - @oaksjs/plugin@0.1.1
