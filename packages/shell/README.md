# `@oaksjs/shell`

Framework-free **OAKS v1** (*Open Ancestry & Kinship Spec*) host runtime for embedding sandboxed genealogy visualization plugins inside any web application.

## Installation

```bash
npm install @oaksjs/shell
```

## Highlights

- **Browser-enforced zero-egress sandbox:** Mounts plugins inside `<iframe sandbox="allow-scripts">` with strict `srcdoc` Content Security Policy (`default-src 'none'`), per-boot nonces, exact SHA-256 verification (`PluginBundleLoader`), and `frame-src` self-navigation helpers (`buildHostFrameSrcDirective`).
- **Dedicated `MessageChannel` transport:** Multi-pane-ready `PaneSession` with lifecycle management, `AbortSignal` cancellation, and optional protocol inspection (`onProtocolMessage`).
- **Hub-and-Spoke format converters:** Automatic lossless passthrough and bidirectional conversion across `simple`, `hub`, `gedcom`, and `wikitree` (`negotiateFormat`, `convertSubgraph`, `gedcomToHub`, `wikitreeToHub`, `hubToSimple`, `simpleToHub`, `hubToGedcom`, `hubToWikiTree`).
- **Shell-mediated capabilities:** Byte-budgeted `MediaProxy`, normalized `QueryCache` & `RateLimiter`, `HybridPersonSearch`, verified `validateAndOpenPersonLink`, and isolated `printIsolatedHtml` / `exportResultToBlob` exports.

## Documentation

- [Shell & Embedding Guide](https://github.com/PeWu/oaks/blob/main/docs/shell-and-embedding.md)
- [Testing Shells with Adversarial Plugins](https://github.com/PeWu/oaks/blob/main/docs/testing-shells.md)
- [OAKS v1 Protocol Specification](https://github.com/PeWu/oaks/blob/main/docs/protocol-v1.md)

## License

Apache-2.0 — see [LICENSE](./LICENSE).
