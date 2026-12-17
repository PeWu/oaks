# minimal-shell

Minimal **OAKS v1** host shell — a bare-bones reference and starter for developers and AI coding agents embedding OAKS visualization plugins.

It has no shell chrome or UI framework: just a full-viewport `<div id="pane">`, a hardcoded 3-person family (`Alex Smith` + parents `John Smith` and `Jane Doe`), and a single plugin manifest URL that can be swapped to any valid OAKS v1 plugin.

## Files

| File | Purpose |
| :--- | :--- |
| `src/main.ts` | Entire shell (~55 lines): creates `GedcomDataSource`, verifies a plugin bundle via `PluginBundleLoader`, and mounts it in a sandboxed `PaneSession`. |
| `index.html` | Host page with strict `frame-src 'none'` Content Security Policy (CSP) and full-viewport `#pane`. |
| `vite.config.ts` | Serves sibling `examples/*` at `/examples/*` for zero-setup local testing. |

## Run

From the repository root:

```bash
pnpm install
pnpm dev:examples
```

Open `http://localhost:3001/`. (`pnpm dev:examples` builds the core packages, `@oaksjs/devtools`, `minimal-plugin`, and `minimal-react-plugin`, then starts the Vite dev server.)

## Swap the Plugin

Edit `PLUGIN_MANIFEST_URL` in `src/main.ts` or pass `?plugin=<manifest-url>` in the query string:

- `http://localhost:3001/` → `minimal-plugin` (default)
- `http://localhost:3001/?plugin=/examples/minimal-react-plugin/manifest.json` → `minimal-react-plugin` (React equivalent)
- `http://localhost:3001/?plugin=https://example.com/my-plugin/manifest.json` → Any CORS-enabled OAKS v1 plugin

> **Security note:** Production shells MUST display an explicit user approval gate before executing any uncurated plugin or any plugin declaring non-empty `networkAccess`. See [Shell & Embedding Guide](../../docs/shell-and-embedding.md) and [Testing Shells with Adversarial Plugins](../../docs/testing-shells.md).
