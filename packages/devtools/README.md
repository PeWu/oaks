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
| `npx oaks validate --registry --manifest dist/manifest.json` | Validates `dist/manifest.json` against the OAKS v1 schema, verifies the bundle SHA-256, and checks the 3 MB registry size budget. |

## Source checks and release checks

Plain `oaks validate` assembles source defaults and reports inferred fields. It warns on oversized bundles. `oaks validate --artifact --manifest dist/manifest.json` checks the raw manifest and compares its required digest without assembly. `--registry` includes artifact checks and fails above 3 MiB (3,145,728 bytes); it does not check remote availability or every registry policy.

With `--manifest-out`, packing computes relative local URLs from the emitted manifest to the built file. Hosted URLs are preserved; use `--bundle-url` to explicitly choose another deployment layout. Smoke-test the local pair with `oaks dev --no-watch --manifest dist/manifest.json` **before** packing with a hosted URL. Then run `oaks validate --registry --manifest dist/manifest.json --bundle dist/plugin.js` against the release bytes.

## Waiting for plugin updates

Mock host notification helpers yield to the event loop, not a protocol acknowledgement. Register a bounded waiter before changing locale (default timeout: 2 seconds):

```ts
const translated = host.waitForSettingsSchema(schema => schema.sections[0]?.title === 'Widok');
await Promise.all([translated, host.setLocale('pl')]);
```

## Documentation

- [Plugin Tutorial (Step-by-Step)](https://github.com/PeWu/oaks/blob/main/docs/plugin-tutorial.md)
- [Plugin Authoring Guide](https://github.com/PeWu/oaks/blob/main/docs/plugin-authoring.md)
- [OAKS v1 Protocol Specification](https://github.com/PeWu/oaks/blob/main/docs/protocol-v1.md)

## License

Apache-2.0 — see [LICENSE](./LICENSE).
