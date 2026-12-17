# minimal-plugin

Minimal **OAKS v1** visualization plugin starter — a copy-pasteable base for developers and AI coding agents building new OAKS plugins.

It displays only the root person's name (`<h1>`) and clickable links to their parents and children.

## Files

| File | Purpose |
| :--- | :--- |
| `src/index.ts` | Entire plugin (~70 lines): bootstraps via `createPlugin<'simple'>`, fetches `getPeople(..., depth: 1)`, renders name + parent/child links, and navigates with `ctx.setRootPerson(id)`. |
| `manifest.json` | OAKS v1 static manifest (`id`, `supportedFormats`, `capabilities`, `networkAccess`, `bundleUrl`, `sha256`). |
| `package.json` | Zero runtime dependencies beyond `@oaksjs/plugin`; `pnpm build` bundles to `dist/plugin.js` and stamps its SHA-256 into `manifest.json`. |
| `tsconfig.json` | Strict TypeScript config. |

## Build & Typecheck

From the repository root:

```bash
pnpm install
pnpm --filter minimal-plugin... build
```

This builds `@oaksjs/plugin` if needed, typechecks `src/index.ts`, bundles it into `dist/plugin.js`, validates `manifest.json`, and updates `manifest.json#sha256`. (Once dependencies are built, `pnpm build` inside this folder is enough.)

## Try It

From the repository root:

```bash
pnpm dev:examples
```

Then open `http://localhost:3001/`. To test inside any other OAKS v1 host shell, serve this directory with CORS enabled (e.g. `npx serve --cors . -l 4180`) and load `http://localhost:4180/manifest.json`.

## Next Steps

See [Plugin Authoring Guide](../../docs/plugin-authoring.md) and [OAKS v1 Protocol Specification](../../docs/protocol-v1.md) to add:
- Ancestor/descendant queries (`getAncestors`, `getDescendants`, `getAll`)
- Declarative settings UI (`settingsSchema` + `onSettingsChange`)
- Exports (`svg`, `png`, `pdf`, `print-html` via `onExport`)
- Portraits (`ctx.getMediaObjectUrl(mediaId)`) and verified external links (`ctx.openPersonLink(personId, url)`)
