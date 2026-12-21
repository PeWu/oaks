# `@oaksjs/devtools`

Developer CLI and testing toolkit for building, bundling, validating, and debugging **OAKS v1** visualization plugins.

## Installation

```bash
npm install -D @oaksjs/devtools
```

## CLI Commands

| Command | Description |
| :--- | :--- |
| `npx oaks dev` | Starts a local sandboxed OAKS Dev Shell with live auto-rebuilds, mock, lazy, and fault-injecting data sources, theme/locale controls, and a live `MessagePort` protocol inspector. |
| `npx oaks pack --entry src/index.ts --out dist/plugin.js --manifest manifest.json --manifest-out dist/manifest.json` | Bundles a plugin into a single offline IIFE JS file (inlining CSS/SVG/images/fonts), assembles and validates `dist/manifest.json`, and stamps its exact SHA-256 digest. |
| `npx oaks validate --manifest dist/manifest.json` | Validates `dist/manifest.json` against the OAKS v1 schema, verifies the bundle SHA-256, and checks the 3 MB registry size budget. |

## Documentation

- [Plugin Tutorial (Step-by-Step)](https://github.com/PeWu/oaks/blob/main/docs/plugin-tutorial.md)
- [Plugin Authoring Guide](https://github.com/PeWu/oaks/blob/main/docs/plugin-authoring.md)
- [OAKS v1 Protocol Specification](https://github.com/PeWu/oaks/blob/main/docs/protocol-v1.md)

## License

Apache-2.0 — see [LICENSE](./LICENSE).
