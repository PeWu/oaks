# Example Prompts for AI Coding Agents

The prompts below are designed to be given to an AI coding agent working in a **standalone project directory** that installs `@oaksjs/plugin`, `@oaksjs/devtools`, `@oaksjs/shell`, and `@oaksjs/datasource` as npm dependencies. Include the relevant OAKS docs in context so the agent produces a valid, sandbox-safe implementation on the first pass.

---

## 1. Prompt: Create a Standalone OAKS v1 Plugin

> **Goal:** Build a brand-new OAKS v1 visualization plugin (a compact ancestor pedigree list with configurable generation depth and SVG export) in its own directory using `@oaksjs/plugin` and `@oaksjs/devtools` from npm.

```text
Read the OAKS v1 documentation (`protocol-v1.md` and `plugin-authoring.md`) first.

Create a new standalone OAKS v1 visualization plugin in `pedigree-list-plugin/` using npm dependencies (do not assume an `oaks/` monorepo checkout):
- Initialize `package.json` (`"type": "module"`), `tsconfig.json`, `manifest.json`, and `src/index.ts`.
- Install `@oaksjs/plugin` as a runtime dependency and `@oaksjs/devtools`, `typescript`, and `vitest` as devDependencies.
- Add npm scripts: `"dev": "oaks dev"`, `"typecheck": "tsc --noEmit"`, `"build": "oaks pack --entry src/index.ts --out dist/plugin.js --manifest manifest.json --manifest-out dist/manifest.json"`, `"validate": "oaks validate --registry --manifest dist/manifest.json"`, and `"test": "vitest run"`.
- Format: `'simple'`, offline-enforced (`networkAccess: []`), declaring only the query capabilities it uses.
- Functionality:
  1. Displays the root person's full name and birth/death years, followed by a collapsible or indented ancestor list up to `generations` (default `3`, configurable via `settingsSchema` `number` field from `1` to `6`).
  2. Single-clicking a person calls `ctx.selectPerson(person.id)` and visually highlights them (also honoring `onSelectedPersonChange`); double-clicking (or clicking a visible "Set as root" action) calls `ctx.setRootPerson(person.id)`.
  3. Supports light/dark themes (`init.theme` and `onThemeChange` via `applyOaksTheme` / `--oaks-*` CSS variables), `onLocaleChange` (re-emitting `settingsSchema`), and follows the UX Design Guidelines in `plugin-authoring.md` (most impactful settings first, `type: 'number'` for counts, centered empty states, accessible focus rings).
  4. Supports `'svg'` export via `onExport('svg')` rendering the visible pedigree list as a clean standalone SVG (escaping all person text safely).
  5. Handles `onRootPersonChange`, `onSettingsChange`, `rootPersonId === null`, missing dates, and out-of-order/cancelled async renders safely (no `innerHTML` with untrusted person data; catch `OaksProtocolError` with `code === 'CANCELLED'`).
- Verify:
  1. `npm run typecheck`, `npm run build` (`oaks pack`), and `npm run validate` (`oaks validate`) all pass cleanly.
  2. Start `npx oaks dev --no-watch --manifest dist/manifest.json --port 4173` and verify in a headless browser (Playwright — wait for `#status-pill.status-ready`, not `networkidle`) that the plugin renders inside `<iframe sandbox="allow-scripts">` with zero console or Content Security Policy (CSP) errors and re-roots when clicking an ancestor.
  3. Run automated Vitest tests (using `createPlugin(..., { port })` over a `MessageChannel`, or `PaneSession` from `@oaksjs/shell` with `@oaksjs/devtools/mock-datasources`) confirming `generations` setting updates change the rendered depth and `onExport('svg')` returns valid SVG containing the rendered names.
```

---

## 2. Prompt: Create a Standalone OAKS v1 Host Shell

> **Goal:** Build a minimal OAKS v1 host shell in its own directory with a custom in-memory `DataSource`, strict host CSP, basic controls, and adversarial security verification.

```text
Read the OAKS v1 documentation (`protocol-v1.md`, `shell-and-embedding.md`, and `testing-shells.md`) first.

Create a new standalone OAKS v1 host shell in `custom-shell/` using Vite + plain TypeScript (no React or UI framework) and npm dependencies:
- Initialize `package.json` (`"type": "module"`), `tsconfig.json`, `vite.config.ts`, `index.html`, and `src/main.ts`.
- Install `@oaksjs/shell` as a runtime dependency and `vite`, `typescript`, `@playwright/test`, `@oaksjs/plugin`, and `@oaksjs/devtools` as devDependencies.
- Security:
  1. Strict host-page `<meta http-equiv="Content-Security-Policy" content="frame-src 'none';" />`.
  2. Loads and verifies plugins via `PluginBundleLoader` (manifest validation + exact SHA-256 verification before mounting), refusing to auto-mount plugins with non-empty `networkAccess` unless explicitly approved by the user.
  3. Mounts plugins via `PaneSession` from `@oaksjs/shell`.
- Data:
  1. Implements a custom `DataSource<'simple'>` containing a hardcoded 3-generation, 5-person family with exact `getPeople`, `getAncestors`, `getDescendants`, and `getAll` semantics (including connecting families and default `false` relation flags).
- Minimal UI:
  1. A small header bar with a person `<select>` dropdown to change the root person (`session.setRootPerson`), a plugin manifest URL input + "Load" button (overridable via `?plugin=...`), and a status indicator showing `booting` / `ready` / `error`.
  2. Support passing initial plugin settings via an optional `?settings=<url-encoded-json>` query parameter so automated tests (such as an egress probe) can inject `{ collectorOrigin }`.
  3. Full-height `<div id="pane">` below the header rendering the active plugin.
- Verify by running `tsc --noEmit`, `vite build`, and a Playwright security test suite (bundling test probe plugins locally via `packPlugin` from `@oaksjs/devtools/pack`):
  1. Loads a benign test plugin, renders the default root person and parent/child links, and re-roots when clicking a link or changing the `<select>`.
  2. Rejects a 1-byte tampered bundle before mounting any iframe (`iframe` count stays `0`).
  3. Serves a valid manifest for an offline `egress-probe` plugin (attempting `fetch`, `XHR`, `WebSocket`, `sendBeacon`, `<img>`, `<link>`, CSS `url()`, and a `blob:` `Worker`), mounts it with `?settings={"collectorOrigin":"http://127.0.0.1:<port>"}`, and confirms `#probe-results` reports `BLOCKED` and the local collector server receives 0 hits.
```

---

## 3. Prompt: Embed OAKS in an Existing Web App

> **Goal:** Add an OAKS visualization pane to an existing genealogy web app without replacing its backend or auth layer.

```text
Read the OAKS v1 documentation (`protocol-v1.md`, `shell-and-embedding.md`, and `testing-shells.md`).

Integrate `@oaksjs/shell` (installed from npm) into our existing web app to render sandboxed OAKS v1 visualization plugins:
1. Enforce `frame-src 'none'` on the host page CSP (using `buildHostFrameSrcDirective({ devMode: false })`, or listing only the specific trusted iframe origins our app already requires — never `*` or `https:`).
2. Implement `DataSource<'hub'>` wrapping our existing authenticated API endpoints (keep session cookies/tokens in the host; assign a unique `id` per tree/tenant; implement `getPeople`, `getAncestors`, `getDescendants`, `getAll`, `getMedia`, `getPersonUrl`, and `getPersonWebLinks`).
3. Create a container component that verifies plugins with `PluginBundleLoader`, prompts for user approval if a plugin is uncurated or declares non-empty `networkAccess`, safely renders manifest metadata (`previewImage` only in `<img>`, no raw HTML in `readme`), mounts `PaneSession`, wires `onSelectPerson` / `onRequestRootPerson` / `onPopupBlocked`, renders `settingsSchema`, and handles `export` (using `printIsolatedHtml` for `print-html`).
4. Add Playwright security tests (bundling adversarial probes with `@oaksjs/plugin` and `packPlugin` from `@oaksjs/devtools/pack`) verifying zero egress, `frame-src` self-navigation protection, tampered SHA-256 rejection, isolated `print-html`, and cross-tree iframe teardown.
```

---

## Tips for Best Results with Coding Agents

- **Provide the core spec + task guide in context:** `protocol-v1.md` plus either `plugin-authoring.md` (for plugins) or `shell-and-embedding.md` + `testing-shells.md` (for host shells).
- **Ask the agent to run `oaks pack`, `oaks validate`, and `tsc --noEmit`** — they immediately catch manifest schema errors, invalid `networkAccess` strings, bundle size issues, and SHA-256 mismatches.
- **Use `oaks dev` for browser verification of plugins** — it boots the real sandboxed `srcdoc` + CSP runtime locally with rich, lazy, single-person, and empty test trees.
- **For shells, always verify against an egress probe and sandbox-escape probe** — real browser checks catch CSP mistakes (such as missing host `frame-src 'none'`) that static code inspection can miss.
