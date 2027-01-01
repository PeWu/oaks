# @oaksjs/datasource

## 1.0.1

### Patch Changes

- Avoid 2-hop over-fetching in `WikiTreeDataSource.getPeople` by not combining `nuclear=1` with `ancestors=1`/`descendants=1`.
- Detect WikiTree `Maximum number of profiles` responses and surface `scope.truncated = true` with `scope.reason` across `getPeople`, `getAncestors`, and `getDescendants`.

## 1.0.0

### Major Changes

- Initial stable 1.0.0 release of the OAKS v1 data source adapters, updating `@oaksjs/plugin` and `@oaksjs/shell` to `^1.0.0` (pre-1.0.0 history is preserved in git).
