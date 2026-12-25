# OAKS v1 Plugin Authoring Guide

This guide explains everything a developer or AI coding agent needs to build, develop, bundle, and test a standalone **OAKS v1** visualization plugin in its own project directory using `@oaksjs/plugin` and `@oaksjs/devtools` from npm.

> **New to OAKS plugins?** Start with the step-by-step **[Plugin Tutorial](plugin-tutorial.md)** (create, develop, debug, and publish end-to-end).
> **Minimal reference:** The OAKS repository includes a runnable starter at `examples/minimal-plugin/` (~70 lines of TypeScript, zero extra runtime dependencies).

---

## 1. Project Layout & Setup

Create a standalone directory for your plugin with four required files (and two optional catalog files):

```
my-oaks-plugin/
├── package.json       # version, license, repository; uses @oaksjs/devtools (`oaks`)
├── tsconfig.json      # strict ES2022 + DOM TypeScript config
├── manifest.json      # source OAKS v1 metadata (no sha256 or inline readme/changelog needed)
├── PLUGIN_README.md   # optional user-facing About markdown (auto-embedded into manifest.readme; add PLUGIN_README.<locale>.md for translations)
├── CHANGELOG.md       # optional Keep-a-Changelog file (auto-parsed into manifest.changelog & releaseDate)
└── src/
    └── index.ts       # plugin entrypoint calling createPlugin(...)
```

### Install Dependencies

```bash
mkdir my-oaks-plugin && cd my-oaks-plugin
npm init -y
npm install @oaksjs/plugin
npm install -D @oaksjs/devtools typescript
# (or with pnpm: pnpm add @oaksjs/plugin && pnpm add -D @oaksjs/devtools typescript)
```

`@oaksjs/plugin` has **zero runtime dependencies** and adds **< 2 KB gzipped** to your bundle. `@oaksjs/devtools` is a dev-only toolkit providing the `oaks` CLI (`oaks dev`, `oaks pack`, `oaks validate`) and built-in mock data sources.

### `package.json`

```json
{
  "name": "my-oaks-plugin",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "oaks dev",
    "typecheck": "tsc --noEmit",
    "build": "oaks pack --entry src/index.ts --out dist/plugin.js --manifest manifest.json --manifest-out dist/manifest.json",
    "validate": "oaks validate --registry --manifest dist/manifest.json --bundle dist/plugin.js"
  },
  "dependencies": {
    "@oaksjs/plugin": "^0.1.6"
  },
  "devDependencies": {
    "@oaksjs/devtools": "^0.3.2",
    "typescript": "^5.8.3"
  }
}
```

### `tsconfig.json`

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "strict": true,
    "skipLibCheck": true,
    "noEmit": true
  },
  "include": ["src/**/*.ts"]
}
```

### `manifest.json` (source)

```json
{
  "id": "my-oaks-plugin",
  "title": "My OAKS Plugin",
  "description": "Concise summary of what this visualization displays.",
  "author": "Your Name",
  "protocolVersion": "1",
  "networkAccess": [],
  "supportedFormats": ["simple"],
  "capabilities": {
    "queries": ["getPeople"],
    "requiresCompleteDataset": false
  }
}
```

- `id` must match `^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$`.
- `capabilities.queries` should list the query RPCs your plugin calls (`getPeople`, `getAncestors`, `getDescendants`, `getAll`).
- When emitting a built manifest via `oaks pack --manifest-out dist/manifest.json` (or during `oaks dev`), `@oaksjs/devtools` automatically assembles:
  - `sha256` from the built bundle and `bundleUrl` relative to `--manifest-out` (or overridden with `--bundle-url` in release CI)
  - `version`, `license`, `author`, `description`, `repositoryUrl`, and `homepageUrl` from sibling `package.json` (unless explicitly set in `manifest.json`)
  - `readme` from sibling `PLUGIN_README.md` (or `--readme <path>`)
  - `changelog` and `releaseDate` from sibling `CHANGELOG.md` (or `--changelog <path>`)
- Alternatively, if you commit a complete `manifest.json` directly, `oaks pack --update-manifest` stamps `sha256` in place.
- Leave `networkAccess: []` unless your plugin genuinely requires external HTTPS origins (e.g. map tiles). Every origin in `networkAccess` must be a strict `https://host[:port]` with no wildcards or paths, and shells will prompt users for explicit approval before loading it.
- **Choosing a format:** Prefer `supportedFormats: ["simple"]` for trees, fan charts, pedigree lists, and cards. Use `["hub"]` when you need places with `{ lat, lng }` coordinates, citations, sources, or full structured event metadata.
- Optional catalog/README fields (`version`, `releaseDate`, `license`, `homepageUrl`, `repositoryUrl`, `previewImage`, `readme`, `locales`, `screenshots`, `changelog`) are validated against `@oaksjs/plugin/manifest-schema` (and at runtime via `validatePluginManifest` from `@oaksjs/plugin/manifest`). See [`protocol-v1.md`](protocol-v1.md#2-static-plugin-manifest-manifestjson).

---

## 2. Implementing the Plugin (`src/index.ts`)

Every plugin mounts into `<div id="app"></div>` (pre-created by the shell's `srcdoc` HTML with full-viewport dimensions and `system-ui` font) and registers its lifecycle callbacks with `createPlugin<Format>(callbacks)`.

### 2.1 Minimal Working Example

```ts
import { createPlugin, type OaksPluginContext, type SimpleIndividual } from '@oaksjs/plugin';

import { createRenderController, type RenderToken } from '@oaksjs/plugin/helpers';

const app = document.getElementById('app')!;
app.style.padding = '24px';

const renders = createRenderController();

async function render(personId: string | null, ctx: OaksPluginContext<'simple'>, token: RenderToken) {
  if (!personId) {
    app.textContent = 'No person selected.';
    return;
  }

  const { data } = await ctx.getPeople({
    ids: [personId],
    depth: 1,
    includeParents: true,
    includeChildren: true,
  }, { signal: token.signal });
  if (!token.isCurrent()) return;

  const peopleById = new Map(data.individuals.map((p) => [p.id, p]));
  const familiesById = new Map(data.families.map((f) => [f.id, f]));
  const person = peopleById.get(personId);
  if (!person) {
    app.textContent = 'Person not found.';
    return;
  }

  const resolve = (ids: (string | undefined)[]) =>
    [...new Set(ids)]
      .map((id) => (id ? peopleById.get(id) : undefined))
      .filter((p): p is SimpleIndividual => Boolean(p));

  const parents = resolve(
    person.famc.flatMap((fid) => [familiesById.get(fid)?.husb, familiesById.get(fid)?.wife]),
  );
  const children = resolve(
    person.fams.flatMap((fid) => familiesById.get(fid)?.children ?? []),
  );

  const list = (heading: string, items: SimpleIndividual[]) => {
    if (items.length === 0) return [];
    const section = document.createElement('section');
    const h2 = document.createElement('h2');
    h2.textContent = heading;
    section.append(h2);
    for (const p of items) {
      const link = document.createElement('a');
      link.href = '#';
      link.textContent = p.name.full;
      link.style.display = 'block';
      link.onclick = (e) => {
        e.preventDefault();
        ctx.setRootPerson(p.id);
      };
      section.append(link);
    }
    return [section];
  };

  const h1 = document.createElement('h1');
  h1.textContent = person.name.full;
  app.replaceChildren(h1, ...list('Parents', parents), ...list('Children', children));
}

createPlugin<'simple'>({
  async onInit(init, ctx) {
    await renders.run((token) => render(init.rootPersonId, ctx, token));
    return { settingsSchema: { sections: [] }, supportedExports: [] };
  },
  onRootPersonChange(id, ctx) {
    void renders.run((token) => render(id, ctx, token))
      .catch((err) => ctx.reportFatalError(String(err)));
  },
  onDestroy: () => renders.cancel(),
});
```

### 2.2 Full `createPlugin` Callback Reference

`createPlugin(callbacks, options?)` returns an `OaksPluginHandle` (`{ destroy(): void }`). Optional `options`:
- `port?: MessagePort` — synthetic `MessageChannel` port for automated unit tests outside an iframe.
- `syncDocumentLanguage?: boolean` — keep `document.documentElement.lang` synced with `locale` (default `true`).
- `forwardHostShortcuts?: boolean` — forward unhandled default host shortcuts (`Escape`, `/`, `Cmd/Ctrl+K`, `Alt+1-3`) via `hostShortcut` (default `true`; set `false` if your plugin handles those keys itself).

| Callback | Required | When Called |
| :--- | :---: | :--- |
| `onInit(init, ctx)` | Yes | Once on boot. Must return `{ settingsSchema, supportedExports }` (plus optional `pluginCapabilities` for runtime extensions) (sync or async). Check `init.hostCapabilities` before using post-v1.0 host features; when absent, assume baseline v1.0. |
| `onRootPersonChange(personId, ctx)` | Recommended | When the user navigates to a new root person (via search, clicking a link, or URL change). |
| `onSelectedPersonChange(personId, ctx)` | No | When selection changes without re-rooting. |
| `onSettingsChange(settings, ctx)` | If using settings | When the user edits a field declared in `settingsSchema`. |
| `onLocaleChange(locale, ctx)` | No | When the shell changes language. Call `ctx.setSettingsSchema(buildSchema(locale))` to re-localize labels. |
| `onThemeChange(theme, ctx)` | No | When the shell switches between `'light'` and `'dark'`. |
| `onExport(format, options, ctx, signal)` | If declaring exports | When the shell requests `'svg' \| 'png' \| 'pdf' \| 'print-html'`. Return `{ mimeType, data, filename? }`. |
| `onDestroy()` | No | Once on explicit `handle.destroy()` (tracked URLs are revoked). Shell iframe removal does **not** guarantee this callback. |

> **Important error behavior:** Any uncaught exception or rejected promise thrown from `onInit`, `onRootPersonChange`, `onSelectedPersonChange`, `onSettingsChange`, `onLocaleChange`, or `onThemeChange` automatically emits a `fatalError` notification and puts the shell pane into `'error'` state. Always catch expected errors (especially `CANCELLED` from `AbortController`).

### 2.3 `OaksPluginContext` Properties & Methods

- **Live Session Snapshot:**
  - `ctx.init` — live `InitPayload` getter kept up to date whenever `setRootPerson`, `setSelectedPerson`, `setSettings`, `setLocale`, or `setTheme` arrives.
- **Queries (all accept optional `{ signal?: AbortSignal }`):**
  - `ctx.getPeople({ ids, depth?, includeParents?, includeSpouses?, includeChildren?, includeSiblings? })`
  - `ctx.getAncestors({ personId, generations })`
  - `ctx.getDescendants({ personId, generations })`
  - `ctx.getAll()` — returns `complete: true` on eager sources, or a bounded slice with `complete: false` on lazy remote sources.
- **Navigation & State:**
  - `ctx.selectPerson(personId)` — notify shell of selection.
  - `ctx.setRootPerson(personId)` — request shell to re-root (shell updates URL/state and sends `onRootPersonChange` back).
  - `ctx.setPluginState(state)` — save opaque view state (e.g. collapsed nodes) for URL/history persistence.
  - `ctx.setSettingsSchema(schema)` — push updated/localized settings schema.
- **Media & Links:**
  - `await ctx.getMedia({ mediaId, maxWidth?, maxHeight? }, options?)` — fetches raw `{ mimeType, data: ArrayBuffer }` through the shell.
  - `await ctx.getMediaObjectUrl(mediaId, { maxWidth?, maxHeight?, signal? })` — convenience wrapper returning a `blob:` URL allowed by the Content Security Policy (CSP) (auto-revoked on destroy).
  - `ctx.revokeMediaObjectUrl(url)` — revoke a media `blob:` URL early.
  - `await ctx.openPersonLink(personId, url, options?)` — asks the shell to verify and open an external URL associated with `personId` (accepts optional `{ signal?: AbortSignal }`).
- **Errors:**
  - `ctx.reportFatalError(message, stack?)` — notifies the shell of an unrecoverable error.

---

## 3. Adding Settings, Dates, Portraits, Exports & Cancellation

### 3.1 Declarative Settings & Localization

Return a `SettingsSchema` from `onInit`, merge incoming values with your defaults in both `onInit` and `onSettingsChange`, and update the schema on `onLocaleChange`:

```ts
import type { SettingsSchema, SettingsValues } from '@oaksjs/plugin';

const DEFAULT_SETTINGS: SettingsValues = { generations: 3, showDates: true };
let currentSettings: SettingsValues = { ...DEFAULT_SETTINGS };

function buildSchema(locale: string): SettingsSchema {
  return {
    sections: [
      {
        id: 'layout',
        title: locale.startsWith('pl') ? 'Układ' : 'Layout',
        fields: [
          {
            key: 'generations',
            type: 'number',
            label: locale.startsWith('pl') ? 'Pokolenia' : 'Generations',
            min: 1,
            max: 8,
            step: 1,
            default: 3,
          },
          {
            key: 'showDates',
            type: 'boolean',
            label: locale.startsWith('pl') ? 'Pokaż daty' : 'Show Dates',
            default: true,
          },
        ],
      },
    ],
  };
}

// In onInit:
// currentSettings = { ...DEFAULT_SETTINGS, ...init.settings };
// In onSettingsChange(nextSettings, ctx):
// currentSettings = { ...DEFAULT_SETTINGS, ...nextSettings };
```

### 3.2 Formatting `SimpleDate`

`SimpleDate.month` (`1`–`12`) and `SimpleDate.day` (`1`–`31`) are 1-based, and free-form dates may only populate `raw`:

```ts
import type { SimpleDate } from '@oaksjs/plugin';

function formatYear(date?: SimpleDate): string {
  if (!date) return '';
  if (date.year !== undefined) {
    const prefix = date.qualifier === 'about' ? 'c. ' : date.qualifier === 'before' ? 'bef. ' : date.qualifier === 'after' ? 'aft. ' : '';
    return `${prefix}${date.year}`;
  }
  return date.raw ?? '';
}
```

### 3.3 Portraits & Media

Never set `<img src="https://...">` in an offline plugin — the zero-egress CSP (`img-src blob: data:`) blocks all remote images. Instead:

```ts
if (person.primaryMediaId) {
  try {
    const objectUrl = await ctx.getMediaObjectUrl(person.primaryMediaId, {
      maxWidth: 160,
      maxHeight: 160,
    });
    const img = document.createElement('img');
    img.src = objectUrl;
    img.alt = person.name.full;
  } catch {
    // Media missing or unavailable; fall back to initials
  }
}
```

### 3.4 Exports (`svg`, `png`, `pdf`, `print-html`)

The SDK awaits prior state callbacks before starting an export, not work those callbacks schedule in the background. Later state changes, query replies and cancellation remain live. For an export of the latest requested view, capture the current render promise on entry, await it, and reject if it failed or was superseded. Snapshot the completed model or clone the DOM **before** asynchronous encoding. On timeout or host abort, the SDK aborts `signal`; forward it to queries and check it between expensive steps.

Declare supported formats in `ReadyPayload.supportedExports` and implement `onExport(format, options, ctx, signal)`. Return a `string` for text formats (`svg`, `print-html`) or an `ArrayBuffer` for binary formats (`png`, `pdf` — transferred zero-copy over `MessagePort`):

```ts
async onExport(format, options, ctx, signal) {
  signal?.throwIfAborted();
  if (format === 'svg') {
    const svgText = new XMLSerializer().serializeToString(svgElement);
    return { mimeType: 'image/svg+xml', data: svgText, filename: 'chart.svg' };
  }
  if (format === 'png') {
    const scale = options?.scale ?? 2;
    const canvas = renderToCanvas(scale);
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG encode failed'))), 'image/png'),
    );
    signal?.throwIfAborted();
    return { mimeType: 'image/png', data: await blob.arrayBuffer(), filename: 'chart.png' };
  }
  if (format === 'print-html') {
    return {
      mimeType: 'text/html',
      data: `<!doctype html><html><head><style>body{font-family:sans-serif;}</style></head><body>${contentHtml}</body></html>`,
      filename: 'chart.html',
    };
  }
  throw new Error(`Unsupported export format: ${format}`);
}
```

> **Tip for SVG/PNG/PDF exports:** Inline any `blob:` portrait `<image href="blob:...">` as `data:` URIs before serializing standalone SVG, and strip interactive UI chrome (such as zoom toolbars or collapse buttons).

### 3.5 Query Cancellation (`OaksProtocolError`) & Partial Datasets

State callbacks run in order and the SDK awaits returned promises. To let the next selection supersede a slow load, update state synchronously, start `createRenderController().run` on a **shared** controller and return immediately (see §2.1). Guard every paint with `token.isCurrent()` and handle background failures. Persist plugin state during interaction with `ctx.setPluginState`, not in a final teardown callback. The SDK synchronizes the iframe document language before init and locale callbacks; pass `{ syncDocumentLanguage: false }` if your content uses a different language.

Pass an `AbortController` signal to queries during rapid navigation so the shell cancels obsolete upstream calls. Aborting a query rejects with `OaksProtocolError` (`code === 'CANCELLED'`), so **always catch cancellation** to avoid triggering `fatalError`:

```ts
import { OaksProtocolError } from '@oaksjs/plugin';

let activeAbort: AbortController | null = null;

async function loadAncestors(personId: string, generations: number, ctx: OaksPluginContext<'simple'>) {
  activeAbort?.abort();
  const controller = new AbortController();
  activeAbort = controller;

  try {
    const res = await ctx.getAncestors({ personId, generations }, { signal: controller.signal });
    if (controller.signal.aborted) return;
    renderTree(res.data, res.complete);
  } catch (err) {
    if (err instanceof OaksProtocolError && err.code === 'CANCELLED') return;
    throw err;
  }
}
```

- Understand `res.complete` vs. `res.scope?.truncated`: scoped queries (`getPeople`, `getAncestors`, `getDescendants`) normally return `complete: false` even on eager local GEDCOM files (only eager `getAll()` returns `complete: true`). Check `res.scope?.truncated` or `ctx.init.sourceInfo.isEager` to tell whether a dataset is bounded/lazy, and treat missing referenced IDs as unfetched frontiers.
- Handle `rootPersonId === null` or empty datasets cleanly.

### 3.6 Sandbox Rules & Security Hygiene

- **No external runtime URLs:** Inline CSS, fonts (`data:`), and icons into your JS bundle.
- **No XSS from genealogy data:** GEDCOM names, notes, and places are untrusted user data. Prefer `textContent` / DOM APIs over `innerHTML`, or escape HTML strictly.
- **Web Workers:** Supported via `new Worker(URL.createObjectURL(new Blob([workerCode], { type: 'text/javascript' })))`. Workers automatically inherit the iframe's zero-egress CSP.
- **External links:** Always use `ctx.openPersonLink(personId, url)` — direct `window.open()` is blocked by `sandbox="allow-scripts"`.

---

## 4. Bundling, Helpers & Dev Shell (`@oaksjs/devtools` & `@oaksjs/plugin/helpers`)

### 4.1 Optional Plugin Helpers (`@oaksjs/plugin/helpers`)

To avoid repeating boilerplate across plugins while keeping core `@oaksjs/plugin` under 2 KB, import optional tree-shakeable utilities from `@oaksjs/plugin/helpers`:

- **Safe escaping & sanitization:** `escapeHtml`, `escapeXml`, `formatPersonDisplayName`, `sanitizeSex`, `sanitizeCssColor`, `isColorDark`
- **Auto-mount & settings:** `autoMountPlugin` (skips mounting under Node/Vitest), `mergeSettings`, `isPartialSubgraph`
- **Bundled CSS & assets:** `injectStyle` + ambient declarations via `/// <reference types="@oaksjs/plugin/assets" />`
- **Dates & lifespans:** `formatSimpleDate`, `formatYear`, `formatLifespan`
- **Graph indexing & lazy merging:** `indexSimpleData`, `mergeSimpleData`
- **Portrait caching:** `createMediaCache`
- **Cancellation & race-free renders:** `createRenderController`, `isCancelledError`
- **CSP-safe standalone exports:** `arrayBufferToDataUrl`, `blobUrlToDataUrl`, `inlineSvgBlobImages`, `serializeSvg`, `svgToCanvas`, `svgToPngArrayBuffer`, `wrapSvgPrintHtml`
- **Theme tokens, SVG viewport & consistent chrome:** `OAKS_THEME_CSS`, `applyOaksTheme`, `createSvgViewport`, `createCanvasToolbar`, `createSelectionPill`, `createNoticeBanner`, `createEmptyState`

---

## 4.5 UX Design Guidelines for Consistent Plugins

Follow these conventions so your plugin feels native alongside other OAKS visualizations inside multi-pane shells like Topola Studio:

1. **Archetype Interaction Contract (Selection vs. Re-rooting)**
   - **Canvas & List plugins:**
     - **Single click** on a person calls `ctx.selectPerson(id)` only and visually highlights that person — including when `onSelectedPersonChange` arrives from another pane. Never auto-reroot on first click, so users in multi-pane layouts can inspect a person in sibling panes without rearranging the chart.
     - **Double-click** (`dblclick`, and `Enter` when keyboard-focused) calls `ctx.setRootPerson(id)`.
     - Whenever `selectedPersonId && selectedPersonId !== rootPersonId`, show an explicit **"Show chart for this person"** action (`createSelectionPill` in the bottom-left on pan/zoom canvases, or an inline row button on list views) so touch and single-click users never have to guess double-click.
   - **Detail / Document plugins** (e.g. biographical profile views):
     - Display `selectedPersonId ?? rootPersonId`, let clicks on related people call `ctx.selectPerson(id)` to navigate the detail view, and show an inline header **"Show chart for this person"** button whenever the displayed person differs from `rootPersonId`.
2. **Theme, Surface, & Selection Semantics**
   - Always mount into `<div id="app"></div>` — never clear or replace `document.body`.
   - Always handle `init.theme` and `onThemeChange` by calling `applyOaksTheme(theme)` from `@oaksjs/plugin/helpers` (or setting `document.documentElement.dataset.theme` and `document.documentElement.style.colorScheme` and consuming the `--oaks-*` CSS custom properties).
   - Never hardcode light-only backgrounds or text colors — dark mode panes and native scrollbars must match the host shell.
   - Use `--oaks-selection` (neutral `#0f172a` / `#f8fafc`) and `--oaks-selection-shadow` for the **selected person** highlight on charts, keeping `--oaks-accent` (blue) for interactive controls, links, and focus outlines; use neutral contrast or a subtle badge if distinguishing the **root person**.
   - Keep `print-html` / SVG / PNG exports legible on light paper.
3. **Settings Schema Ergonomics & Copy**
   - Put the **2–4 most impactful controls first** in `settingsSchema`; host shells promote the first few non-string fields into a quick bar above the canvas.
   - Use `type: 'number'` (with `min`, `max`, `step`) for numeric counts such as generation depth — not `select`.
   - Use **Sentence case** for all section titles, setting labels, and buttons, and keep option labels concise (≤ 2–3 words) so segmented controls stay compact.
   - Standardize shared action wording across plugins (`"Show chart for this person"` / `"Ustaw jako osobę główną"` for re-root; `"Fit"` / `"Dopasuj"`, `"Zoom in"`, `"Zoom out"`).
   - **Single source of truth:** Do not duplicate the same control in both an in-plugin toolbar/header and `settingsSchema`. Transient view state (filter text, column sort order, collapsed branches) belongs in the plugin UI + `ctx.setPluginState()`; persistent visualization config belongs in `settingsSchema`.
4. **Canvas Viewport Chrome & Reserved Corner Slots (pan/zoom visualizations)**
   - **Bottom-right (`14px` inset):** Zoom/fit toolbar (`−`, `⤢`, `+`, plus an optional 4th icon button such as center-on-root) using `createCanvasToolbar` or matching `--oaks-*` tokens. Never place text-only zoom buttons in the top-right.
   - **Bottom-left (`14px` inset):** Selection & re-root pill (`createSelectionPill`).
   - **Top-left (`12px`/`14px` inset):** Dismissible status or partial-source notice (`createNoticeBanner`).
   - **Top-right:** Leave clear to avoid colliding with pane header actions in multi-pane shells.
   - Anchor wheel zoom to the cursor and `+/-` button zoom to the viewport center.
   - Observe container resizes with `ResizeObserver` and auto-refit until the user manually pans or zooms.
5. **Empty, Loading, & Partial-Source States**
   - Center empty and loading messages inside the pane (`createEmptyState`); distinguish "empty dataset" from "no filter matches".
   - For bounded/lazy sources (`!complete` or `res.scope?.truncated`), show a single dismissible notice (`createNoticeBanner` or matching `--oaks-info-*` styling) explaining that only a subset is loaded.
6. **Localization, Manifest Parity, & Accessibility**
   - Implement `onLocaleChange`, updating both in-DOM text and calling `ctx.setSettingsSchema(buildSchema(locale))`.
   - Keep `manifest.json` `locales` in sync with runtime `i18n`: every locale supported by the plugin UI should have a matching `locales.<lang>` entry (`title` and `description`) in `manifest.json`.
   - Include `type="button"`, `aria-label`, and `title` on all icon-only buttons, visible `:focus-visible` outlines (`2px solid var(--oaks-accent)`), and a localized fallback (e.g. `N.N.`) for unnamed individuals.

### 4.2 Bundling & Manifest Validation (`oaks pack` & `oaks validate`)

Use `oaks pack` (provided by `@oaksjs/devtools`) to bundle your plugin into a single IIFE browser file, preserve third-party license headers (`--legal-comments eof` by default), stamp its exact SHA-256 into `manifest.json`, and validate the manifest against `@oaksjs/plugin/manifest-schema`:

```bash
# Bundle dist/plugin.js and emit an assembled, validated dist/manifest.json (recommended):
npx oaks pack --entry src/index.ts --out dist/plugin.js --manifest manifest.json --manifest-out dist/manifest.json

# Release build overriding bundleUrl with the immutable hosted URL:
npx oaks pack --out dist/plugin.js --manifest manifest.json --manifest-out dist/manifest.json \
  --bundle-url "https://example.github.io/my-plugin/v0.1.0/plugin.js"

# Validate the built dist/manifest.json & bundle SHA-256 without rebuilding:
npx oaks validate --registry --manifest dist/manifest.json --bundle dist/plugin.js
```

Plain `validate` checks authoring inputs and can infer missing fields. Use `--artifact` to check the complete shipped manifest and bundle digest, or `--registry` to also enforce the distribution budget.

Built-in esbuild asset loaders: `.css` → `'text'`, `.svg` → `'text'`, and `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.woff`, `.woff2`, `.ttf` → `'dataurl'`.

Optional flags for `oaks pack`:
- `--manifest-out <path>` — write the assembled, validated manifest JSON to a separate output file (never mutates source `manifest.json`).
- `--update-manifest` — legacy in-place mode that stamps computed `sha256` directly into `--manifest`.
- `--bundle-url <url>` — override `manifest.bundleUrl` in the emitted manifest (ideal for release CI).
- `--version <ver>` / `--release-date <YYYY-MM-DD>` — override `manifest.version` / `manifest.releaseDate` (otherwise inherited from `package.json` and `CHANGELOG.md`).
- `--readme <path>` / `--changelog <path>` — embed a Markdown README or Keep-a-Changelog file (otherwise auto-discovers sibling `PLUGIN_README.md` and `CHANGELOG.md`).
- `--legal-comments <eof|inline|linked|none|external>` — defaults to `eof` so bundled open-source license notices are preserved.
- `--jsx <automatic|transform|preserve>` — enables JSX bundling for React/Preact ports.
- `--sourcemap [inline|linked|external|both]` — emits sourcemaps for debugging.
- `--minify false` — emit unminified JS for debugging.
- `--hash-only` — skip bundling and only hash/validate an existing `--out` file against `--manifest`.
- `--print-registry` — print a registry-ready JSON snippet to stdout.
- `--allow-local-http` — allow `http://localhost` in `networkAccess` during local testing only.

On success, `oaks pack` prints:
```
[oaks pack] OK <id>: <N> bytes, sha256=<64-hex>
```

> **Production hosting requirement:** `bundleUrl` MUST be served from an immutable, CORS-enabled (`Access-Control-Allow-Origin: *`) HTTPS URL such as a commit-pinned CDN URL or static hosting. Do **not** use GitHub Release attachment URLs (`github.com/.../releases/download/...`), which do not send CORS headers.

### 4.3 Interactive Dev Shell & Protocol Inspector (`oaks dev`)

Run `npx oaks dev` (or `npm run dev`) inside your plugin directory to launch the local OAKS Dev Shell (`http://127.0.0.1:4173/`):

- Automatically watches and rebuilds your bundle **in memory** (without mutating `dist/plugin.js` or `manifest.json` on disk) and auto-reloads the sandboxed iframe on save. Run `npx oaks pack --entry src/index.ts --out dist/plugin.js --manifest manifest.json --manifest-out dist/manifest.json` (or `npm run build`) when creating a release build.
- Toggle between **Sandbox (`srcdoc` + CSP)** and **Vite HMR (`--dev-url http://localhost:5174`)**.
- Inspect every `MessagePort` request, response, notification, latency, and error in real time via the **Protocol** tab.
- Test built-in datasets (**Rich 4-Gen (GEDCOM + Media + Coords)**, **Mock WikiTree Profiles (Native)**, **Simulated Lazy / Partial** with latency and fault injection, **Single Person**, **Empty Tree**, or custom `.ged`/`.gdz`), `rootPersonId = null`, rapid root-switch cancellation, `settingsSchema` editing, and every declared export format.

### 4.4 Releasing via GitHub Actions with Build Provenance (SLSA)

To prove cryptographically that your published `plugin.js` bytes were built by GitHub-hosted Actions directly from your public source repository (and not hand-edited locally), attach a **GitHub Artifact Attestation** using `actions/attest-build-provenance`:

```yaml
name: Release OAKS Plugin

on:
  push:
    tags: ['v*']

permissions:
  contents: read
  id-token: write
  attestations: write

jobs:
  build-and-attest:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npm run typecheck
      - run: npm run build   # runs `oaks pack` -> dist/plugin.js + dist/manifest.json
      - run: npm run validate

      - name: Attest SLSA build provenance
        uses: actions/attest-build-provenance@v2
        with:
          subject-path: dist/plugin.js
```

Registries and shell maintainers can then verify any downloaded bundle against your `manifest.repositoryUrl` with:

```bash
gh attestation verify dist/plugin.js \
  --repo "<owner>/<repo>" \
  --deny-self-hosted-runners
```

---

## 5. Testing & Live Development (HMR)

### 5.1 Interactive & Headless Browser Testing with `oaks dev`

Run `npx oaks dev` in your standalone plugin directory to exercise your plugin inside a real sandboxed `<iframe sandbox="allow-scripts">` with zero-egress CSP:

```bash
# Interactive development with in-memory rebuilds on save:
npx oaks dev --port 4173

# Test the local pack BEFORE replacing its relative bundleUrl with a hosted URL:
npx oaks dev --no-watch --manifest dist/manifest.json --port 4173
```

You can also point Playwright directly at `http://127.0.0.1:4173/` (waiting for `#status-pill.status-ready` rather than `networkidle`, since `oaks dev` keeps a live-reload SSE stream open) to automate visual, CSP, settings, and export checks in CI.

### 5.2 Automated Unit & Protocol Tests

Write fast unit and integration tests directly in your plugin repository with Vitest (no monorepo checkout required):

- **Protocol unit tests (no browser required):** Use `createMockPluginHost` from `@oaksjs/devtools/test-harness` (or `@oaksjs/devtools`) to drive `init`, queries, `cancelRequest`, `setRootPerson`, `setSettings`, `setLocale`, `setTheme`, and `exportChart` over an in-memory `MessageChannel` paired with `createPlugin(callbacks, { port: host.port })` (use `autoMountPlugin` in your plugin entry so importing it in Vitest never auto-mounts).
- **Full `PaneSession` integration tests:** Install `@oaksjs/shell` in `devDependencies` and pair `PaneSession` with the built-in test sources from `@oaksjs/devtools/mock-datasources` (`createBuiltInDataSources()`, `RICH_DEMO_GEDCOM`, `SINGLE_PERSON_GEDCOM`, `EMPTY_GEDCOM`, `FaultInjectingLazyDataSource`, `MockWikiTreeDataSource`).

### 5.3 Live HMR via Developer Mode

For instant module-level HMR while styling or iterating on complex UIs:

1. Add `vite` to your plugin's `devDependencies` and add a dev `index.html` containing `<div id="app"></div>` and `<script type="module" src="/src/index.ts"></script>`.
2. Start `npx vite --port 5174`.
3. Launch `npx oaks dev --dev-url http://localhost:5174` (or connect any OAKS shell supporting `PaneSession.mountDevMode({ url, supportedFormats })`) — `@oaksjs/plugin` emits `oaks:dev-ready` and receives `MessagePort` over `window.postMessage`.

### 5.4 Plugin Verification Checklist

- [ ] `tsc --noEmit` passes with `strict: true`.
- [ ] `oaks pack --manifest-out dist/manifest.json` (or `npm run build`) succeeds and prints `[oaks pack] OK <id>: <N> bytes, sha256=...`.
- [ ] `oaks validate --registry --manifest dist/manifest.json --bundle dist/plugin.js` passes (valid manifest schema, matching SHA-256, within size budget).
- [ ] Renders cleanly inside `oaks dev` (`<iframe sandbox="allow-scripts">`) with zero console/CSP errors.
- [ ] Clicking a person updates selection (`selectPerson`) or re-roots (`setRootPerson`) and responds cleanly to `onRootPersonChange`.
- [ ] Handles `rootPersonId: null`, single-person trees, `complete: false`, and `OaksProtocolError('CANCELLED')` without crashing.
- [ ] Escapes or uses `textContent` for all person names, places, and notes.
