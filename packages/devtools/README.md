# `@oaksjs/devtools`

Developer CLI and testing toolkit for building, bundling, validating, and debugging **OAKS v1** visualization plugins.

## Installation

```bash
npm install -D @oaksjs/devtools
```

## CLI Commands

| Command | Description |
| :--- | :--- |
| `npx oaks dev` | Starts a local sandboxed OAKS Dev Shell with live auto-rebuilds, mock/lazy/fault-injecting datasets, theme/locale controls, and a live `MessagePort` protocol inspector. |
| `npx oaks pack --entry src/index.ts --out dist/plugin.js --manifest manifest.json --update-manifest` | Bundles a plugin into a single offline IIFE JS file (inlining CSS/SVG/images/fonts), validates `manifest.json`, and stamps its exact SHA-256 digest. |
| `npx oaks validate --manifest manifest.json` | Validates `manifest.json` against the OAKS v1 schema, verifies the bundle SHA-256, and checks the 3 MB registry size budget. |

## Documentation

- [Plugin Authoring Guide](https://github.com/PeWu/oaks/blob/main/docs/plugin-authoring.md)
- [OAKS v1 Protocol Specification](https://github.com/PeWu/oaks/blob/main/docs/protocol-v1.md)

## License

Apache-2.0 — see [LICENSE](./LICENSE).
