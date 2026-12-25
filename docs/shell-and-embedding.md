# OAKS v1 Shell & Embedding Guide

This guide explains how to:
1. Build a standalone **OAKS v1 host shell** using `@oaksjs/shell` (and optionally `@oaksjs/datasource`), or
2. **Embed sandboxed OAKS visualization plugins** inside an existing genealogy web application backed by your own API/database.

> **Minimal reference:** The OAKS repository includes a runnable starter shell at `examples/minimal-shell/` (~55 lines of TypeScript, zero UI frameworks).

---

## 1. Install Packages

```bash
npm install @oaksjs/shell@^0.2.4
# Optional: built-in GEDCOM/GEDZIP, IndexedDB, GEDCOM URL, and WikiTree DataSources
npm install @oaksjs/datasource@^0.2.5
# (or with pnpm: pnpm add @oaksjs/shell@^0.2.4 @oaksjs/datasource@^0.2.5)
```

`@oaksjs/shell` is pure TypeScript with no React/Vue/CSS dependencies and re-exports all OAKS v1 protocol TypeScript types (`SimpleData`, `HubData`, `PluginManifest`, `SettingsSchema`, etc.). If you also need the standalone runtime manifest validator without `@oaksjs/shell`, import `validatePluginManifest` from `@oaksjs/plugin/manifest`.

---

## 2. Mandatory Host Security Setup

Before mounting any plugin, your host page MUST satisfy four security invariants:

### 2.1 Host-Page `frame-src` Content Security Policy (CSP)
Enforce `frame-src 'none'` in production so an offline `srcdoc` iframe cannot exfiltrate genealogy data via self-navigation (`window.location = "https://..."` or `<meta http-equiv="refresh">`):

```html
<!-- Production host HTML -->
<meta http-equiv="Content-Security-Policy" content="frame-src 'none';" />
```

Or generate the directive programmatically (e.g. HTTP header or Vite plugin):

```ts
import { buildHostFrameSrcDirective } from '@oaksjs/shell';

const frameSrc = buildHostFrameSrcDirective({ devMode: false }); // "frame-src 'none'"
// Only in local development when Developer Mode (localhost HMR) is enabled:
const devFrameSrc = buildHostFrameSrcDirective({ devMode: true }); // "frame-src http://localhost:* http://127.0.0.1:*"
```

> **Embedding in an existing app that already uses iframes or a CSP:** Merge `frame-src` into your existing CSP header/meta tag listing **only** the specific trusted origins your app legitimately embeds (for example `frame-src https://auth.example.com`). Never use `frame-src *` or `frame-src https:`, which would allow an offline plugin to exfiltrate family data by navigating itself to an attacker URL.

### 2.2 Manifest Validation & SHA-256 Verification
Always load plugins through `PluginBundleLoader`, which validates `manifest.json` against `manifest.v1.schema.json` and verifies the exact SHA-256 hash of the fetched bundle bytes **before** creating any iframe:

```ts
import { PluginBundleLoader } from '@oaksjs/shell';

const loader = new PluginBundleLoader();
const manifestUrl = new URL('/plugins/my-plugin/manifest.json', window.location.href).href;
const manifest = await loader.fetchManifest(manifestUrl);
// Pass manifestUrl as the 2nd argument so relative bundleUrl values (e.g. "./dist/plugin.js") resolve accurately:
const verified = await loader.loadVerifiedBundle(manifest, manifestUrl);
```

> **Forward-compatible runtime validation:** `PluginBundleLoader` defaults to `strictManifest: false` so future manifests with extra optional metadata properties, `capabilities.queries` entries, or additional `supportedFormats` entries (while at least one recognized format remains) continue loading without breaking older hosts. All security-critical fields (`protocolVersion`, `bundleUrl`, `sha256`, `networkAccess`) remain strictly validated. If you call standalone `validatePluginManifest(raw)` directly, it defaults to `strict: true` (for authoring tools and registry CI); pass `{ strict: false }` in runtime hosts.

### 2.3 User Security Approval Gate (Production Shells)
If your shell allows loading uncurated/third-party manifests or plugins declaring non-empty `manifest.networkAccess`, **never execute the plugin before displaying an explicit confirmation dialog** showing:
- Plugin `title`, `author`, and `bundleUrl`
- Exact `sha256` digest
- Exact `networkAccess` origins (or offline-enforced status)

Only call `session.mountBundle(verified)` after the user explicitly approves, and key any remembered approval by `(pluginIdentity, sha256, sortedNetworkAccess)` so any bundle or permission change re-triggers confirmation.

### 2.4 Safe Rendering of Untrusted Manifest Metadata
Manifest fields such as `title`, `description`, `readme`, `previewImage`, and `screenshots[].url` come from untrusted plugin authors:
- Always insert `title`, `author`, `description`, and `changelog` strings with `textContent` (never raw `innerHTML`).
- Render `readme` Markdown strictly without raw HTML pass-through (sanitize or escape HTML before rendering; permit only `https:` links).
- `previewImage` and `screenshots[].url` may contain `data:image/svg+xml` URIs — render them **only** inside `<img src="...">` elements (where browsers disable SVG scripts), **never** inside `<object>`, `<embed>`, `<iframe>`, or clickable `<a href="...">`.

---

## 3. Providing a `DataSource`

### Option A: Use Built-in `@oaksjs/datasource` Adapters

```ts
import {
  GedcomDataSource,
  LocalTreeStore,
  WikiTreeDataSource,
  loadGedcomFromUrl,
} from '@oaksjs/datasource';

// 1. In-memory GEDCOM string (note: GedcomDataSource strips `@` delimiters from xrefs, e.g. `@I1@` -> `I1`)
const dsFromText = new GedcomDataSource({
  id: 'family-1',
  label: 'My Family',
  gedcomText,
});

// 2. Uploaded .ged or .gdz (GEDZIP) ArrayBuffer
const dsFromFile = GedcomDataSource.fromBuffer('upload-1', file.name, await file.arrayBuffer());

// 3. Persist uploaded files in browser IndexedDB
const store = new LocalTreeStore('my-app-trees');
const { metadata, dataSource: storedDs } = await store.saveFile(file.name, await file.arrayBuffer());

// 4. Load GEDCOM/GEDZIP from an HTTPS URL (direct fetch first; optional caller-supplied CORS proxy)
const { dataSource: urlDs, usedCorsProxy } = await loadGedcomFromUrl({
  url: 'https://example.org/family.ged',
  allowCorsProxyFallback: false, // set true + corsProxyUrl to fall back automatically
  corsProxyUrl: undefined,       // or 'https://your-cors-proxy.example/'
});

// 5. Public WikiTree API
const wt = new WikiTreeDataSource({
  rootWikiTreeId: 'Windsor-1',
  appId: 'my-genealogy-app',
  allowCorsProxyFallback: false,
});
await wt.validateRoot();
```

### Option B: Implement a Custom `DataSource` (Embedding in an Existing App)

Existing genealogy apps (backed by SQL, REST, GraphQL, or in-memory state) keep authentication cookies and tokens strictly in the host page and expose read-only data through the `DataSource<F>` interface (`F` is typically `'simple'` or `'hub'`):

```ts
import type {
  DataSource,
  DataSourceQueryOptions,
  GetAncestorsParams,
  GetDescendantsParams,
  GetPeopleParams,
  HubData,
  MediaAsset,
  SourceInfo,
  SubgraphResponse,
} from '@oaksjs/shell';

export class MyAppDataSource implements DataSource<'hub'> {
  // MUST uniquely identify each loaded tree/tenant so MediaProxy cache keys never collide
  readonly id: string;
  readonly label = 'My Genealogy App';
  readonly nativeFormat = 'hub' as const;
  readonly isEager = false;

  constructor(treeId: string) {
    this.id = `my-app:${treeId}`;
  }

  getSourceInfo(): SourceInfo {
    return { id: this.id, label: this.label, nativeFormat: this.nativeFormat, isEager: this.isEager };
  }

  async getDefaultRootPersonId(): Promise<string | null> {
    return 'I1';
  }

  async getPeople(
    params: GetPeopleParams,
    options?: DataSourceQueryOptions,
  ): Promise<SubgraphResponse<HubData>> {
    // depth defaults to 0 (only requested ids); include* flags default to false
    const data = await fetchHubPeople(params, options?.signal);
    return { format: 'hub', data, complete: false };
  }

  async getAncestors(
    params: GetAncestorsParams,
    options?: DataSourceQueryOptions,
  ): Promise<SubgraphResponse<HubData>> {
    // generations: 0 = root only; k = root + up to k ancestor generations + connecting parent families
    const data = await fetchHubAncestors(params.personId, params.generations, options?.signal);
    return { format: 'hub', data, complete: false };
  }

  async getDescendants(
    params: GetDescendantsParams,
    options?: DataSourceQueryOptions,
  ): Promise<SubgraphResponse<HubData>> {
    // generations: 0 = root only; k = root + up to k descendant generations + connecting families & spouses
    const data = await fetchHubDescendants(params.personId, params.generations, options?.signal);
    return { format: 'hub', data, complete: false };
  }

  async getAll(
    options?: DataSourceQueryOptions & { rootPersonId?: string },
  ): Promise<SubgraphResponse<HubData>> {
    // Lazy sources return a bounded slice with complete: false + scope
    const center = options?.rootPersonId ?? (await this.getDefaultRootPersonId()) ?? '';
    const data = await fetchBoundedNeighborhood(center, options?.signal);
    return { format: 'hub', data, complete: false, scope: { rootPersonId: center, truncated: true } };
  }

  async getMedia(mediaId: string, options?: DataSourceQueryOptions): Promise<MediaAsset | null> {
    const resp = await fetch(`/api/media/${encodeURIComponent(mediaId)}`, {
      credentials: 'include',
      signal: options?.signal,
    });
    if (!resp.ok) return null;
    const mimeType = (resp.headers.get('content-type') || 'image/jpeg').split(';')[0]!.trim();
    return { mimeType, data: await resp.arrayBuffer() };
  }

  // Authoritative URLs checked by openPersonLink() before window.open()
  getPersonUrl(personId: string): string | null {
    return `${window.location.origin}/person/${encodeURIComponent(personId)}`;
  }

  getPersonWebLinks(_personId: string): string[] {
    return [];
  }

  dispose(): void {}
}
```

**Custom `DataSource` conformance pitfalls to avoid:**
- In `getPeople`, `depth` defaults to `0`, and `includeParents`, `includeSpouses`, `includeChildren`, `includeSiblings` all default to `false` when omitted.
- `getAncestors` and `getDescendants` MUST include the connecting `Family` records (and for `getDescendants`, the spouses referenced by those families) — otherwise plugins cannot link parents to children.
- Because `nativeFormat` is `'hub'` or `'simple'`, `@oaksjs/shell` automatically converts responses to whichever of `'simple'` or `'hub'` a plugin declares in `manifest.supportedFormats`.

---

## 4. Mounting & Controlling a `PaneSession`

`PaneSession` takes exclusive ownership of its `container` element (`container.replaceChildren(iframe)` on every mount). Keep any host loading spinners, error banners, or toolbars as **sibling** elements outside `container` rather than children inside it.

```ts
import {
  MediaProxy,
  PaneSession,
  PluginBundleLoader,
  QueryCache,
  exportResultToBlob,
  printIsolatedHtml,
  triggerBlobDownload,
} from '@oaksjs/shell';

const container = document.getElementById('pane')!;
const loader = new PluginBundleLoader();
const manifestUrl = new URL('/plugins/my-plugin/manifest.json', window.location.href).href;
const manifest = await loader.fetchManifest(manifestUrl);
const verified = await loader.loadVerifiedBundle(manifest, manifestUrl);

const session = new PaneSession({
  paneId: 'main-pane',
  container,
  dataSource,
  locale: 'en',
  theme: 'light',
  rootPersonId: await dataSource.getDefaultRootPersonId(),
  selectedPersonId: await dataSource.getDefaultRootPersonId(),
  settings: {},
  pluginState: null,
  mediaProxy: new MediaProxy(), // safe to share across panes when dataSource.id is unique per tree
  queryCache: new QueryCache(), // one per DataSource
  bootTimeoutMs: 10_000,
  // Optional: merged with PaneSession's baseline defaults ({ notifications: ['hostShortcut'], features: ['rpc.unsupportedMethod'] })
  // hostCapabilities: { features: ['my-host-feature'] },
  // Optional: caps concurrent in-flight plugin RPC requests (default 64; excess rejected with RATE_LIMITED)
  // maxConcurrentRequests: 64,
  callbacks: {
    onStateChange: (state, err) => console.log('Pane state:', state, err),
    onReady: (ready, activeFormat) => {
      // Build dynamic settings UI from ready.settingsSchema
      // Enable export buttons for ready.supportedExports
      // Inspect optional ready.pluginCapabilities before calling non-v1.0 shell->plugin RPCs
      console.log('Ready in format:', activeFormat, ready);
    },
    onSelectPerson: (personId) => {
      // Sync host sidebars or other panes
    },
    onRequestRootPerson: (personId) => {
      // Required for in-plugin navigation to take effect:
      session.setRootPerson(personId);
      session.setSelectedPerson(personId);
    },
    onUpdatePluginState: (pluginState) => {
      // Optionally persist in URL or local state
    },
    onUpdateSettingsSchema: (schema) => {
      // Re-render dynamic settings controls (e.g. after locale switch)
    },
    onPopupBlocked: ({ url }) => {
      // Show a clickable fallback <a href={url} target="_blank" rel="noopener noreferrer">
    },
    onFatalError: (err) => {
      // Fires on post-boot uncaught plugin errors; show error UI + reload button
    },
    onSubgraphLoaded: (people) => {
      // Optional: feed HybridPersonSearch.upsert(...) for lazy sources (see §4.4)
    },
  },
});

try {
  await session.mountBundle(verified);
} catch (err) {
  // Startup failures (format mismatch, CSP error, boot timeout, error during onInit)
  // reject mountBundle() and transition state to 'error' (onFatalError fires for post-boot crashes).
  console.error('Failed to mount plugin:', err);
}
```

### 4.1 In-Place Updates vs DataSource Switching

| Operation | Method | Iframe Behavior |
| :--- | :--- | :--- |
| Change root person | `session.setRootPerson(id)` | In-place over `MessagePort` |
| Change selection | `session.setSelectedPerson(id)` | In-place over `MessagePort` |
| Update settings | `session.setSettings(values)` | In-place over `MessagePort` (replaces entire settings object) |
| Change locale | `session.setLocale('pl')` | In-place over `MessagePort` |
| Change theme | `session.setTheme('dark')` | In-place over `MessagePort` |
| Switch tree / dataset | `await session.switchDataSource(nextDs, { rootPersonId, selectedPersonId, queryCache? })` | **Destroys & recreates iframe** (zero JS state leakage; resets `QueryCache` unless `queryCache` is passed) |
| Switch plugin | `await session.mountBundle(nextVerified)` | Destroys & recreates iframe |
| Unmount / cleanup | `session.destroy()` | Removes iframe, closes ports, aborts queries |

> **Shared `MediaProxy` isolation:** `MediaProxy` caches raw media bytes by `(dataSource.id, mediaId)` (resizing on demand for `maxWidth`/`maxHeight`). Always assign a globally unique `dataSource.id` per tree/tenant (e.g. UUID or database tree ID), or call `mediaProxy.clear()` when switching trees so private media from Tree A can never be returned to Tree B.

### 4.2 Rendering Declarative `SettingsSchema`

Plugins declare their options dynamically in `onReady` (and may push localized updates via `onUpdateSettingsSchema`). Remember that `session.setSettings(values)` replaces the full settings object, so maintain a merged `currentSettings` map and preserve existing user values when the schema re-renders. Always use `textContent` for plugin-supplied labels and descriptions:

```ts
import type { PaneSession, SettingsSchema, SettingsValues } from '@oaksjs/shell';

function renderSettingsPanel(
  panel: HTMLElement,
  schema: SettingsSchema,
  currentSettings: SettingsValues,
  session: PaneSession,
) {
  // Seed defaults for any newly introduced fields while preserving user edits
  for (const section of schema.sections) {
    for (const field of section.fields) {
      if (!(field.key in currentSettings)) {
        currentSettings[field.key] = field.default;
      }
    }
  }

  panel.replaceChildren();
  for (const section of schema.sections) {
    const fs = document.createElement('fieldset');
    const legend = document.createElement('legend');
    legend.textContent = section.title;
    fs.append(legend);

    for (const field of section.fields) {
      const label = document.createElement('label');
      label.textContent = field.label;

      let control: HTMLInputElement | HTMLSelectElement;
      if (field.type === 'select') {
        const select = document.createElement('select');
        for (const opt of field.options) {
          const o = document.createElement('option');
          o.value = opt.value;
          o.textContent = opt.label;
          select.append(o);
        }
        select.value = String(currentSettings[field.key] ?? field.default);
        select.onchange = () => {
          currentSettings[field.key] = select.value;
          session.setSettings({ ...currentSettings });
        };
        control = select;
      } else {
        const input = document.createElement('input');
        if (field.type === 'boolean') {
          input.type = 'checkbox';
          input.checked = Boolean(currentSettings[field.key] ?? field.default);
          input.onchange = () => {
            currentSettings[field.key] = input.checked;
            session.setSettings({ ...currentSettings });
          };
        } else if (field.type === 'number') {
          input.type = 'number';
          if (field.min !== undefined) input.min = String(field.min);
          if (field.max !== undefined) input.max = String(field.max);
          if (field.step !== undefined) input.step = String(field.step);
          input.value = String(currentSettings[field.key] ?? field.default);
          input.onchange = () => {
            currentSettings[field.key] = Number(input.value);
            session.setSettings({ ...currentSettings });
          };
        } else {
          input.type = field.type === 'color' ? 'color' : 'text';
          if (field.type === 'string' && field.placeholder) input.placeholder = field.placeholder;
          input.value = String(currentSettings[field.key] ?? field.default);
          input.onchange = () => {
            currentSettings[field.key] = input.value;
            session.setSettings({ ...currentSettings });
          };
        }
        control = input;
      }

      label.append(control);
      fs.append(label);
    }
    panel.append(fs);
  }
}
```

### 4.3 Exports & Isolated Printing

```ts
const result = await session.export('svg');
const { blob, filename } = exportResultToBlob('svg', result);
triggerBlobDownload(blob, filename);

// For 'print-html', ALWAYS use printIsolatedHtml (sandbox without allow-scripts + zero-egress CSP):
const printRes = await session.export('print-html');
const html = typeof printRes.data === 'string'
  ? printRes.data
  : new TextDecoder().decode(printRes.data);
await printIsolatedHtml(html);
```

### 4.4 Person Search (`HybridPersonSearch`)

```ts
import { HybridPersonSearch } from '@oaksjs/shell';

const search = new HybridPersonSearch();
// Calls dataSource.getSearchablePeople() if implemented (e.g. GedcomDataSource):
await search.indexFromDataSource(dataSource);

// Instant diacritic-folding local search:
const localMatches = search.searchLocal('kowalski 1982');

// Or combine local index + remote dataSource.searchRemote() for lazy sources:
const { local, remotePromise } = search.searchHybrid('windsor', dataSource);
const combined = remotePromise ? await remotePromise : local;
```

To index people incrementally as the user explores a lazy source, map `onSubgraphLoaded` entries with `source: 'local'` before calling `upsert`:

```ts
onSubgraphLoaded: (people) => {
  search.upsert(people.map((p) => ({ ...p, source: 'local' as const })));
},
```

*(Note: `onSubgraphLoaded` fires for `'simple'`, `'hub'`, `'wikitree'`, and `'gedcom'` subgraph responses, extracting `id`, `name`, `birthYear`, and `deathYear` across all four formats.)*

### 4.5 Developer Mode (Localhost HMR)

> **Security Warning:** Developer Mode mounts an **unsandboxed** iframe (`sandbox` attribute omitted) directly from `http://localhost:<port>` and bypasses SHA-256 and CSP verification. **Never** ship `buildHostFrameSrcDirective({ devMode: true })` in production builds, and warn developers not to load private family trees or authenticated host sessions while Developer Mode is active (localhost ports share cookies across ports and unsandboxed plugins have unrestricted network access).

To let plugin authors connect a local Vite dev server (`http://localhost:5174`) during development:
1. Enable `buildHostFrameSrcDirective({ devMode: true })` only in dev builds.
2. Show a clear UI warning banner that sandboxing and SHA-256 checks are bypassed.
3. Call:
   ```ts
   await session.mountDevMode({
     url: 'http://localhost:5174',
     supportedFormats: ['simple', 'hub', 'gedcom', 'wikitree'],
   });
   ```

### 4.6 Multi-Pane Layouts
Create one `PaneSession` per container element with distinct `paneId` values, sharing a single `MediaProxy` and `QueryCache` per active `DataSource`. Synchronize `onSelectPerson` / `onRequestRootPerson` across panes in your host callbacks.

---

## 5. Testing Your Shell

Before shipping any shell or custom embed, verify its security boundaries using OAKS's adversarial plugin fixtures. See **[Testing Shells with Adversarial Plugins](testing-shells.md)**.
