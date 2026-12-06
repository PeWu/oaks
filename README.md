# OAKS — Open Ancestry & Kinship Spec

**OAKS v1** (`protocolVersion: "1"`) is an open, neutral, read-only protocol and TypeScript SDK that decouples genealogy **Data Sources** (GEDCOM, GEDZIP, WikiTree, Gramps, or custom app backends) from **Visualization Plugins** (trees, fan charts, timelines, biographical pages, maps) inside a browser-enforced zero-egress sandbox.

```
┌─────────────────────────────────────────────────────────────────────────┐
│ Host Application / Shell  (@oaksjs/shell + @oaksjs/datasource or custom)│
│                                                                         │
│  ┌──────────────┐     ┌────────────────────┐     ┌───────────────────┐  │
│  │  DataSource  │◄───►│    PaneSession     │◄───►│ PluginBundleLoader│  │
│  │ (credentials │     │ (format converters,│     │ (manifest schema  │  │
│  │  stay here)  │     │  media/link/export)│     │  + SHA-256 check) │  │
│  └──────────────┘     └─────────┬──────────┘     └───────────────────┘  │
└─────────────────────────────────┼───────────────────────────────────────┘
                                  │ MessageChannel (MessagePort)
┌─────────────────────────────────▼───────────────────────────────────────┐
│ <iframe sandbox="allow-scripts" srcdoc="...">                           │
│   Content Security Policy: default-src 'none'; script-src 'nonce-…' …   │
│   ┌──────────────────────────────────────────────────────────────────┐  │
│   │ Visualization Plugin (@oaksjs/plugin, single-file verified JS)   │  │
│   └──────────────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────────┘
```

## Core Guarantees

- **Zero-egress by default:** Offline plugins (`networkAccess: []`) run inside `<iframe sandbox="allow-scripts">` with a strict `srcdoc` Content Security Policy (CSP) (`default-src 'none'`), verified SHA-256 bundle integrity, and host-level `frame-src` self-navigation defense.
- **Channel isolation:** All post-bootstrap communication flows exclusively over a dedicated `MessageChannel` `MessagePort`.
- **Format negotiation:** Plugins declare preferred data formats (`simple`, `hub`, `gedcom`, `wikitree`); `@oaksjs/shell` automatically negotiates and converts data via its Hub-and-Spoke converter pipeline.
- **Framework-free SDK:** `@oaksjs/plugin` has zero runtime dependencies (< 2 KB gzipped). `@oaksjs/shell` is plain TypeScript with no UI framework or CSS coupling.
- **Self-contained workspace:** This directory includes its own `pnpm-workspace.yaml` and has zero dependencies on any files outside `oaks/`.

---

## Repository Contents

### Packages (`packages/`)

| Package | Description |
| :--- | :--- |
| [`@oaksjs/plugin`](packages/plugin/) | Zero-dependency plugin runtime (`createPlugin`), TypeScript protocol types (`@oaksjs/plugin/types`), runtime manifest validator (`@oaksjs/plugin/manifest`), optional tree-shakeable helpers (`@oaksjs/plugin/helpers`), and JSON Schema (`schemas/manifest.v1.schema.json`). |
| [`@oaksjs/shell`](packages/shell/) | Host runtime: `PaneSession` (with optional `onProtocolMessage` trace hook), `PluginBundleLoader`, `buildPluginCsp` / `buildSrcdocHtml` / `buildHostFrameSrcDirective`, bidirectional Hub-and-Spoke format converters, `MediaProxy`, `QueryCache`, `RateLimiter`, `HybridPersonSearch`, `validateAndOpenPersonLink`, `printIsolatedHtml` / `exportResultToBlob`, and re-exported protocol types. |
| [`@oaksjs/datasource`](packages/datasource/) | Built-in `DataSource` implementations: `GedcomDataSource` (`.ged` and `.gdz` ZIP), `loadGedcomFromUrl`, `LocalTreeStore` (IndexedDB), and `WikiTreeDataSource`. |
| [`@oaksjs/devtools`](packages/devtools/) | Plugin developer CLI (`oaks dev`, `oaks pack`, `oaks validate`), standalone local Dev Shell with live `MessagePort` inspector & fault-injecting lazy mock sources, and single-file bundler. |

### Examples (`examples/`)

| Example | Description |
| :--- | :--- |
| [`examples/minimal-plugin`](examples/minimal-plugin/) | ~70-line vanilla TypeScript starter plugin showing the root person's name and clickable parent/child links. |
| [`examples/minimal-react-plugin`](examples/minimal-react-plugin/) | Minimal React starter plugin rendering the exact same view as `minimal-plugin` with JSX components. |
| [`examples/minimal-shell`](examples/minimal-shell/) | ~85-line zero-chrome host shell with a hardcoded 3-person family that mounts `minimal-plugin` or any valid offline OAKS v1 plugin manifest. |

### Tooling & Test Fixtures

| Path | Description |
| :--- | :--- |
| [`scripts/oaks-pack.mjs`](scripts/oaks-pack.mjs) | Single-file esbuild bundler, manifest schema validator, and SHA-256 stamper for plugins. |
| [`scripts/build-fixtures.mjs`](scripts/build-fixtures.mjs) | Builds the reference, network, and adversarial plugin test fixtures into `fixtures/dist/`. |
| [`fixtures/adversarial-plugins/`](fixtures/adversarial-plugins/) | Adversarial plugins (`egress-probe.ts`, `sandbox-escape-probe.ts`, `hang-plugin.ts`) for verifying shell sandbox & CSP enforcement. |
| [`tests/security-matrix.spec.ts`](tests/security-matrix.spec.ts) | Cross-browser Playwright security test matrix. |

---

## Documentation

1. **[OAKS v1 Protocol Specification](docs/protocol-v1.md)** — Normative wire protocol, manifest schema, data models (`SimpleData`, `HubData`, `GedcomData`, `WikiTreeData`), exact traversal semantics, CSP/sandbox rules, and error codes.
2. **[Plugin Authoring Guide](docs/plugin-authoring.md)** — How to build, develop with HMR, bundle, stamp SHA-256, and test an OAKS v1 visualization plugin.
3. **[Shell & Embedding Guide](docs/shell-and-embedding.md)** — How to build a standalone OAKS shell or embed sandboxed OAKS plugins inside an existing web application (including implementing a custom `DataSource`).
4. **[Testing Shells with Adversarial Plugins](docs/testing-shells.md)** — How shell developers test zero-egress CSP, `frame-src` self-navigation defense, sandbox isolation, `print-html` safety, SHA-256 enforcement, and boot timeouts.
5. **[AI Coding Agent Prompts](docs/agent-prompts.md)** — Ready-to-use, tested prompts for having an AI coding agent create a new OAKS plugin, a new OAKS shell, or an embedded OAKS pane.

---

## Quick Commands

Run from inside `oaks/`:

```bash
# Install dependencies
pnpm install

# Build core packages (@oaksjs/plugin, @oaksjs/shell, @oaksjs/datasource)
pnpm build

# Typecheck all core packages
pnpm typecheck

# Format code with Prettier (or check formatting)
pnpm format
pnpm format:check

# Run unit tests (Vitest)
pnpm test

# Build & run the minimal example plugin + shell (http://localhost:3001/)
pnpm dev:examples

# Build the minimal example plugin & shell for production
pnpm build:examples

# Build adversarial fixtures & run Playwright security matrix
pnpm build:fixtures
pnpm test:e2e
```
