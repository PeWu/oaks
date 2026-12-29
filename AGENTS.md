# OAKS — Agent Notes

Open Architecture for Kinship Software (OAKS v1) protocol and TypeScript SDK monorepo (`packages/*`, `fixtures/*`, `examples/*`).

- **Default branch:** `main`
- **Package manager:** `pnpm` (`pnpm@12.23.0`). Always use `pnpm`, not `npm`.
- **Published packages (`packages/*`):** `@oaksjs/plugin`, `@oaksjs/shell`, `@oaksjs/datasource`, `@oaksjs/devtools`.

## Commands

Run after the final edit before opening or pushing a PR:

```bash
pnpm format:check     # Prettier check; fix with `pnpm format` (note: *.md is in .prettierignore)
pnpm build            # builds all 4 @oaksjs/* packages in dependency order
pnpm typecheck        # typechecks all 4 packages
pnpm test             # vitest run
pnpm build:examples   # verifies example plugins and minimal shell (run by CI)
```

Other CI/verification scripts: `pnpm test:consumer` (installed consumer check), `pnpm test:e2e` (Playwright).

## Key Conventions & Gotchas

- **`@oaksjs/devtools` bundles siblings inline:** `devtools` embeds `@oaksjs/datasource` and `@oaksjs/shell` into its UI bundle (`dist/ui/app.js`). When fixing a bug or security issue in `datasource` or `shell`, consider bumping and releasing `@oaksjs/devtools` (and raising its sibling dependency range) even if `packages/devtools/` itself has no diff.
- **Reusable plugin preview workflow:** `.github/workflows/plugin-preview.yml` (`workflow_call`) is called by standalone plugin repos' `.github/workflows/preview.yml`. Keep it backward-compatible, preserve the fork PR guard (`head.repo.full_name == github.repository`), support both `pnpm` (with and without `packageManager`) and `npm`, and do not add a duplicate `release-gh-pages` concurrency group inside the called workflow (callers declare it at top level).
- **Releases:** `.github/workflows/release.yml` runs on `push` to `main` (after `ci.yml`) via `changesets/action@v1` with npm OIDC Trusted Publishing on Node 24. Only bump/release packages with unpublished changes.
- **Docs:** See `docs/protocol-v1.md`, `docs/plugin-authoring.md`, `docs/plugin-tutorial.md`, `docs/shell-and-embedding.md`, `docs/testing-shells.md`, and `docs/agent-prompts.md`.
