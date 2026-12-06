# `@oaksjs/datasource`

Built-in genealogy `DataSource` adapters for **OAKS v1** (`@oaksjs/shell`) host applications.

## Installation

```bash
npm install @oaksjs/datasource @oaksjs/shell
```

## Included DataSources

- **`GedcomDataSource`** — In-memory parser and query engine for GEDCOM 5.5.1 / 7.0 (`.ged`) and GEDZIP (`.gdz`) archives with embedded media extraction.
- **`loadGedcomFromUrl`** — Fetches remote `.ged` / `.gdz` files over HTTPS with optional caller-supplied CORS proxy fallback.
- **`LocalTreeStore`** — Browser IndexedDB persistence for user-uploaded GEDCOM/GEDZIP trees and media.
- **`WikiTreeDataSource`** — Lazy remote adapter for the public WikiTree API with rate limiting, ancestor/descendant/relative queries, and portrait proxying.

## Documentation

- [Shell & Embedding Guide](https://github.com/PeWu/oaks/blob/main/docs/shell-and-embedding.md)
- [OAKS v1 Protocol Specification](https://github.com/PeWu/oaks/blob/main/docs/protocol-v1.md)

## License

Apache-2.0 — see [LICENSE](./LICENSE).
