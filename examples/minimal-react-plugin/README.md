# minimal-react-plugin

Minimal **OAKS v1** visualization plugin starter built with **React** — displays the exact same information as [`minimal-plugin`](../minimal-plugin/) (the root person's name and clickable links to parents and children) using JSX components.

## Files

| File | Purpose |
| :--- | :--- |
| `src/index.tsx` | Entire React plugin: renders `<App />` & `<PersonList />` via `createRoot`, bootstraps with `createPlugin<'simple'>`, fetches `getPeople(..., depth: 1)`, and navigates via `ctx.setRootPerson(id)`. |
| `manifest.json` | OAKS v1 static manifest (`id`, `supportedFormats`, `capabilities`, `networkAccess`, `bundleUrl`, `sha256`). |
| `package.json` | Bundles React + plugin code into a single offline `dist/plugin.js` (`--jsx automatic`) and stamps its SHA-256 into `manifest.json`. |
| `tsconfig.json` | Strict TypeScript config with `"jsx": "react-jsx"`. |

## Build & Typecheck

From the repository root:

```bash
pnpm install
pnpm --filter minimal-react-plugin... build
```

This builds `@oaksjs/plugin` if needed, typechecks `src/index.tsx`, bundles it into `dist/plugin.js`, validates `manifest.json`, and updates `manifest.json#sha256`. (Once dependencies are built, `pnpm build` inside this folder is enough.)

## Try It

From the repository root:

```bash
pnpm dev:examples
```

Then open `http://localhost:3001/?plugin=/examples/minimal-react-plugin/manifest.json`.
