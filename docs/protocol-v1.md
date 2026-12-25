# OAKS v1 — Open Ancestry & Kinship Spec (Normative Protocol Specification)

**Version:** `1` (`protocolVersion: "1"`)  
**Status:** v1 Normative Specification  
**npm Packages:** `@oaksjs/plugin`, `@oaksjs/shell`, `@oaksjs/datasource`, `@oaksjs/devtools`  
**Schema Export:** `@oaksjs/plugin/manifest-schema` (runtime validator: `validatePluginManifest` from `@oaksjs/plugin/manifest`)  
**Canonical Types Export:** `@oaksjs/plugin/types` (re-exported by `@oaksjs/plugin` and `@oaksjs/shell`)

---

## 1. Overview & Design Goals

OAKS (*Open Ancestry & Kinship Spec*) defines an open, neutral, read-only protocol decoupling genealogy **Data Sources** (GEDCOM, GEDZIP, WikiTree, Gramps, or custom app backends) from **Visualization Plugins** (trees, fan charts, biographical views, timelines, maps).

Core invariants:
1. **Read-only visualizations:** Plugins never mutate genealogy data.
2. **Browser-enforced zero-egress sandboxing:** Offline plugins execute inside `<iframe sandbox="allow-scripts">` with a strict `srcdoc` Content Security Policy (CSP) starting from `default-src 'none'`, exact SHA-256 bundle verification, and host-level `frame-src` self-navigation protection.
3. **Channel isolation:** All post-bootstrap traffic travels exclusively over a dedicated `MessageChannel` `MessagePort`.
4. **Hub-and-Spoke + Direct Passthrough:** A single `activeFormat` is negotiated per `(DataSource, Plugin)` session (`simple`, `hub`, `gedcom`, `wikitree`, or post-v1 `gramps`).
5. **Multi-pane readiness:** Every pane owns an independent `PaneSession` with its own `MessageChannel`, `settings`, `pluginState`, `rootPersonId`, and `selectedPersonId`.

---

## 2. Static Plugin Manifest (`manifest.json`)

Before executing any plugin code, the shell obtains and validates the static `PluginManifest` JSON against `@oaksjs/plugin/manifest-schema` (implemented at runtime by `validatePluginManifest` in `@oaksjs/plugin/manifest`). By default (`strict: true`, used by authoring tools and registry CI), unknown properties are rejected (`additionalProperties: false`) on the root manifest object as well as nested `capabilities`, `locales`, `screenshots[]`, and `changelog[]` objects. Host shells may pass `strict: false` (the default in `PluginBundleLoader`) to ignore unknown optional metadata properties, future `capabilities.queries` entries, and unrecognized `supportedFormats` entries (as long as at least one recognized format remains) for forward compatibility while still strictly validating all security-critical fields (`protocolVersion`, `bundleUrl`, `sha256`, `networkAccess`).

**Where manifests come from:** Manifest discovery is intentionally decoupled from the OAKS wire protocol so shells are not tied to a single store. A shell typically obtains manifests from one or more of:
- **A plugin registry / catalog** (e.g., a curated static `registry.json` index containing embedded manifests or manifest URLs, hosted on a CDN or served alongside the shell).
- **A direct CORS-enabled HTTPS `manifest.json` URL** configured by the host application or entered by a user (e.g., from a plugin author's repository or GitHub Pages).
- **Local / bundled manifests** shipped directly by the host application (served from the host origin or constructed statically in app code).

When a manifest is fetched from a URL (via `PluginBundleLoader.fetchManifest(manifestUrl)`), any relative `bundleUrl`, `previewImage`, or `screenshots[].url` path is resolved against that manifest URL.

### Required Fields

| Field | Type & Constraint | Description |
| :--- | :--- | :--- |
| `id` | `string` (`^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$`) | Unique lowercase plugin slug (3–64 chars) |
| `title` | `string` (1–120 chars) | Human-readable display title |
| `description` | `string` (1–500 chars) | Short summary |
| `author` | `string` (1–120 chars) | Author or organization |
| `protocolVersion` | `"1"` | Must be the literal string `"1"` |
| `bundleUrl` | `string` (non-empty) | Pinned CORS-enabled HTTPS URL (or relative path resolved against the manifest URL) to the single-file JS bundle |
| `sha256` | `string` (`^[0-9a-f]{64}$`) | Exact 64-character lowercase hex SHA-256 digest of the raw bundle bytes |
| `networkAccess` | `string[]` (unique) | Strict `https://host[:port]` origins (no wildcards, paths, queries, fragments, or credentials). `[]` means offline-enforced |
| `supportedFormats` | `DataFormat[]` (min 1, unique) | Ordered preference list: `"simple" \| "hub" \| "gedcom" \| "wikitree" \| "gramps"` |
| `capabilities` | `{ queries: QueryCapability[], requiresCompleteDataset?: boolean }` | Declarative pre-boot query requirements: non-empty unique list of plugin → shell RPC queries the plugin may call (`"getPeople" \| "getAncestors" \| "getDescendants" \| "getAll"`), plus optional `requiresCompleteDataset` (set `true` if the plugin needs an eager, complete dataset rather than a lazy partial subgraph) |

### Optional Catalog & README Metadata Fields

| Field | Type & Constraint | Description |
| :--- | :--- | :--- |
| `version` | `string` (1–40 chars) | Release version string (e.g. `"1.2.0"`) |
| `releaseDate` | `string` (`YYYY-MM-DD`) | ISO release date |
| `license` | `string` (1–64 chars) | SPDX license identifier (e.g. `"Apache-2.0"`) |
| `homepageUrl` | `string` (`https://...`) | Project homepage URL |
| `repositoryUrl` | `string` (`https://...`) | Source repository URL |
| `previewImage` | `string` | Thumbnail (`https://...`, relative path, or `data:image/...` URI). Shells MUST render inside `<img>` only (never `<object>`/`<iframe>`) |
| `previewImageDark` | `string` | Optional dark-theme variant of `previewImage` (2:1 card thumbnail). Same URL/rendering rules as `previewImage` |
| `previewIcon` | `string` | Optional square (1:1) detail-crop thumbnail for compact/collapsed rails. Same URL/rendering rules as `previewImage` |
| `previewIconDark` | `string` | Optional dark-theme variant of `previewIcon`. Same URL/rendering rules as `previewImage` |
| `readme` | `string` (1–8000 chars) | Markdown-formatted description (shells MUST render safely without raw HTML injection) |
| `locales` | `Record<string, { title?: string; description?: string; readme?: string }>` (max 50) | Optional localized overrides for `title`, `description`, and `readme`, keyed by BCP-47 language tag (e.g. `"pl"`, `"pt-BR"`). Shells resolve exact match → base language → top-level defaults via `resolveLocalizedManifestMetadata` |
| `screenshots` | `{ url: string; caption?: string }[]` (max 12) | Sample screenshots (`url` must be `https://...`, relative path, or `data:image/...`; `caption` max 160 chars) |
| `changelog` | `{ version: string; date?: string; changes: string[] }[]` (max 30) | Release history (`version` 1–40 chars; `date` is `YYYY-MM-DD`; 1–30 `changes` per release, max 300 chars each) |

---

## 3. Sandbox, CSP & Bootstrap Sequence

### 3.1 Production (`srcdoc`) Mode
1. **Integrity check first:** The shell fetches `bundleUrl`, computes `SHA-256` over the raw bytes, and **rejects before creating any iframe** if the hex digest does not equal `manifest.sha256`.
2. **Iframe sandbox:** The shell creates `<iframe sandbox="allow-scripts">` — strictly omitting `allow-same-origin`, `allow-downloads`, `allow-modals`, `allow-popups`, `allow-forms`, and `allow-top-navigation`. The iframe executes in an opaque origin (`window.origin === "null"`).
3. **Iframe `srcdoc` CSP:** The shell generates a fresh per-boot cryptographic `nonce` (≥ 16 hex chars) and `bootstrapToken` (`crypto.getRandomValues`) and places `<meta http-equiv="Content-Security-Policy">` as the **first element in `<head>`**:
   - **Offline-enforced (`networkAccess: []`):**
     ```
     default-src 'none'; script-src 'nonce-<N>' blob:; style-src 'unsafe-inline'; img-src blob: data:; font-src data:; worker-src blob:;
     ```
   - **Network-enabled (`networkAccess: [...]`):** Only after explicit user confirmation, the shell appends validated `https://host[:port]` origins to `img-src` and adds `connect-src <origins>`. `script-src` is **never** loosened.
4. **Host `frame-src` defense:** The host page MUST enforce `Content-Security-Policy: frame-src 'none';` in production (or `frame-src http://localhost:* http://127.0.0.1:*;` when Developer Mode is enabled) so an offline `srcdoc` plugin cannot exfiltrate data via self-navigation (`window.location = "https://..."` or `<meta http-equiv="refresh">`).
5. **Bootstrap handshake (`oaks:bootstrap`):**
   - Each pane communicates over a dedicated Web `MessageChannel` created by the shell (`const { port1, port2 } = new MessageChannel()`): the shell retains `port1`, and transfers `port2` into the iframe once during bootstrap so all subsequent traffic flows over that private `MessagePort` pair instead of `window.postMessage`.
   - The `srcdoc` body contains `<div id="app"></div>` as the plugin mount root.
   - The nonced bootstrap script installs `window.onerror` and `window.onunhandledrejection` handlers. After `port2` is attached, uncaught errors are forwarded over `port2` as `fatalError` notifications; if an error occurs **before** `port2` is attached, the bootstrap script notifies `window.parent` via:
     ```ts
     window.parent.postMessage(
       { type: 'oaks:boot-error', bootstrapToken, message, stack },
       '*',
     );
     ```
   - The bootstrap script listens for a single `window` `message` where `event.source === window.parent`, `data.type === "oaks:bootstrap"`, `data.bootstrapToken === expectedToken`, `ev.ports[0]` is present, and `typeof data.bundleText === "string"`.
   - On `iframe.onload`, the shell creates the `MessageChannel`, retains `port1`, and transfers `port2` to the iframe via:
     ```ts
     iframe.contentWindow.postMessage(
       { type: 'oaks:bootstrap', protocolVersion: '1', bootstrapToken, bundleText },
       '*',
       [port2],
     );
     ```
   - The bootstrap script immediately removes its `window` listener, stores `port2` for `@oaksjs/plugin` (`window.__OAKS_PORT__`), creates a local `Blob([bundleText], { type: 'text/javascript' })`, and attaches `<script src="blob:...">` (revoking the blob URL on load/error). Loading via `blob:` prevents HTML `</script>` parser breakout and avoids `'unsafe-inline'`.
   - All subsequent messages travel exclusively over the `port1` ↔ `port2` `MessagePort` pair.

### 3.2 Developer Mode (`http://localhost:<port>`)
- Mounts a live mutable `http://localhost:<port>` or `http://127.0.0.1:<port>` iframe with **no `sandbox` attribute** (explicitly bypassing `srcdoc`, CSP, and SHA-256 so Vite HMR works). Shells MUST display a visible warning banner, reject any non-localhost URL, and never ship Dev Mode `frame-src` relaxation in production.
- When the plugin calls `createPlugin(...)` inside Dev Mode, it posts `{ type: 'oaks:dev-ready', protocolVersion: '1' }` to `window.parent` so the shell can transfer `port2` as soon as the plugin script is ready (resolving any startup race around `iframe.onload`; a full-page reload inside the dev iframe requires calling `session.reload()` or `mountDevMode(...)`).
- Upon `iframe.onload` (or `oaks:dev-ready`), the shell transfers `port2` via `postMessage({ type: 'oaks:bootstrap', protocolVersion: '1', bootstrapToken }, devOrigin, [port2])` (with no `bundleText`). If load fired first and no `booted` has arrived, a late `oaks:dev-ready` gets one additional channel. The first `booted` wins; the shell closes the other port and sends `init` once.
- `@oaksjs/plugin` validates `event.source === window.parent`, `data.type === 'oaks:bootstrap'`, `data.protocolVersion === '1'`, and `ev.ports[0]`, then removes its `window` listener and attaches `port2`.

### 3.3 Startup Ordering & Boot Timeout
1. Plugin calls `createPlugin(callbacks)`, attaches `port2.onmessage`, calls `port2.start()`, and sends `{ kind: "notification", method: "booted" }`.
2. Shell receives `booted` and immediately sends `{ kind: "notification", method: "init", params: InitPayload }`.
3. Plugin completes `onInit(init, ctx)` and sends `{ kind: "notification", method: "ready", params: ReadyPayload }`.
4. Shell enforces a configurable boot timeout (`bootTimeoutMs`, default `10_000 ms`). On timeout, the shell MUST tear down and remove the iframe, close `port1`, abort pending requests, and enter `'error'` state.

### 3.4 Lifecycle Rules
- **Teardown:** Removing the iframe is not an RPC and does not guarantee a final plugin callback. Only explicit SDK handle destruction calls `onDestroy`; persist state during normal interaction.
- **DataSource switch (`switchDataSource`):** The shell MUST destroy the iframe, abort all in-flight queries, close `MessagePort`s, reset the source `QueryCache`, and boot a fresh iframe from the cached verified bundle. Zero global JS state may survive across trees.
- **In-place updates:** Changes to `rootPerson`, `selectedPerson`, `settings`, `locale`, and `theme` are pushed over the active `MessagePort` without recreating the iframe.

---

## 4. Wire Protocol Envelopes & Messages

Every message on `MessagePort` is a discriminated union on `kind`:

```ts
type RequestMessage = { kind: 'request'; requestId: string; method: string; params?: unknown };
type ResponseMessage<T = unknown> = {
  kind: 'response';
  requestId: string;
  payload: { ok: true; result: T } | { ok: false; error: ProtocolError };
};
type NotificationMessage = { kind: 'notification'; method: string; params?: unknown };
```

### 4.1 Notifications: Shell → Plugin

| `method` | `params` | Description |
| :--- | :--- | :--- |
| `init` | `InitPayload` | Sent once per boot with `protocolVersion`, `paneId`, `activeFormat`, `locale`, `theme`, `rootPersonId`, `selectedPersonId`, `settings`, `pluginState`, and `sourceInfo` |
| `setRootPerson` | `{ personId: string \| null }` | Updates active root person in place |
| `setSelectedPerson` | `{ personId: string \| null }` | Updates selected person in place |
| `setSettings` | `{ settings: SettingsValues }` | Pushes updated plugin setting values (replaces the settings object) |
| `setLocale` | `{ locale: string }` | Pushes BCP-47 locale string (e.g. `"en"`, `"pl"`) |
| `setTheme` | `{ theme: "light" \| "dark" }` | Pushes color theme |
| `cancelRequest` | `{ requestId: string }` | Cooperatively cancels an export on timeout or host abort. The SDK aborts the fourth `onExport` argument (`AbortSignal`). |

### 4.2 Notifications: Plugin → Shell

| `method` | `params` | Description |
| :--- | :--- | :--- |
| `booted` | `{}` (optional) | Signals plugin SDK attached `MessagePort` and is ready for `init` |
| `ready` | `ReadyPayload` | Signals initial render/setup done; declares `settingsSchema`, `supportedExports`, and optional `pluginCapabilities` |
| `selectPerson` | `{ personId: string \| null }` | User selected a person in the visualization |
| `requestRootPerson` | `{ personId: string }` | User requested re-rooting the visualization on `personId` (host responds with `setRootPerson` if accepted) |
| `updatePluginState` | `{ pluginState: PluginState }` | Persists opaque JSON-serializable view state (e.g. collapsed branches) |
| `updateSettingsSchema` | `{ settingsSchema: SettingsSchema }` | Replaces dynamic/localized settings schema after boot (e.g. on locale change) |
| `cancelRequest` | `{ requestId: string }` | Cancels an in-flight plugin→shell query (`AbortSignal`) |
| `fatalError` | `{ message: string; stack?: string; source?: string }` | Uncaught error or explicit plugin fatal error report |
| `hostShortcut` | `HostShortcutEvent` | Forwards an unhandled host-level keyboard shortcut (`{ key, code?, ctrlKey?, metaKey?, altKey?, shiftKey? }`) from the sandboxed iframe to the shell |

### 4.3 RPC Requests

| Direction | `method` | `params` | `result` |
| :--- | :--- | :--- | :--- |
| Plugin → Shell | `getPeople` | `GetPeopleParams` | `SubgraphResponse<FormatPayload>` |
| Plugin → Shell | `getAncestors` | `GetAncestorsParams` | `SubgraphResponse<FormatPayload>` |
| Plugin → Shell | `getDescendants` | `GetDescendantsParams` | `SubgraphResponse<FormatPayload>` |
| Plugin → Shell | `getAll` | `{}` (optional) | `SubgraphResponse<FormatPayload>` |
| Plugin → Shell | `getMedia` | `{ mediaId: string; maxWidth?: number; maxHeight?: number }` | `{ mimeType: string; data: ArrayBuffer }` (transferred via `[data]`) |
| Plugin → Shell | `openPersonLink` | `{ personId: string; url: string }` | `{ opened: boolean; reason?: "popup_blocked" \| "rejected" }` |
| Shell → Plugin | `export` | `{ format: ExportFormat; options?: ExportOptions }` | `{ mimeType: string; data: ArrayBuffer \| string; filename?: string }` (transfers `[data]` when `data` is an `ArrayBuffer`) |

### 4.4 Standard `ProtocolError.code` Values

| Code | Meaning | Typical `retryable` |
| :--- | :--- | :---: |
| `CANCELLED` | Aborted via `cancelRequest` or session teardown | `false` |
| `NOT_FOUND` | Person or media ID does not exist | `false` |
| `PRIVATE_PROFILE` | Requested profile exists but is restricted/private | `false` |
| `RATE_LIMITED` | Upstream data source throttled requests or pane exceeded concurrency limit | `true` |
| `TIMEOUT` | Operation exceeded deadline | `true` |
| `INVALID_PARAMS` | Missing or malformed RPC parameters | `false` |
| `UNSUPPORTED_FORMAT` | Unsupported data format or export format | `false` |
| `UNSUPPORTED_METHOD` | Receiver does not implement the requested RPC method | `false` |
| `NETWORK_ERROR` | Upstream network failure | `true` |
| `FORBIDDEN` | Security policy rejected the call | `false` |
| `INTERNAL_ERROR` | Unexpected internal error | `false` |

---

## 5. Data Models & Payloads

### 5.1 `InitPayload`, `ReadyPayload`, and `SourceInfo`

```ts
interface SourceInfo {
  id: string;
  label: string;
  nativeFormat: DataFormat;
  isEager: boolean;
  personCount?: number;
  usedCorsProxy?: boolean;
  proxyOrigin?: string;
}

interface HostCapabilities {
  rpcs?: string[];
  notifications?: string[];
  settingsFieldTypes?: string[];
  exportFormats?: string[];
  features?: string[];
}

interface PluginRuntimeCapabilities {
  rpcs?: string[];
  features?: string[];
}

interface InitPayload {
  protocolVersion: '1';
  paneId: string;
  activeFormat: DataFormat;
  locale: string;
  theme: 'light' | 'dark';
  rootPersonId: string | null;
  selectedPersonId: string | null;
  settings: Record<string, boolean | number | string>;
  pluginState: Record<string, unknown> | null;
  sourceInfo: SourceInfo;
  hostCapabilities?: HostCapabilities;
}

interface ReadyPayload {
  settingsSchema: SettingsSchema;
  supportedExports: Array<'svg' | 'png' | 'pdf' | 'print-html'>;
  pluginCapabilities?: PluginRuntimeCapabilities;
}
```

### 5.2 `SimpleData` (Recommended for New Plugins)

```ts
interface SimpleData {
  individuals: SimpleIndividual[];
  families: SimpleFamily[];
}

interface SimpleIndividual {
  id: string;
  name: { given?: string; surname?: string; prefix?: string; suffix?: string; full: string };
  alternateNames?: Array<{ given?: string; surname?: string; prefix?: string; suffix?: string; full: string }>;
  sex: 'M' | 'F' | 'X' | 'U';
  birth?: SimpleEvent;
  death?: SimpleEvent;
  otherEvents?: SimpleEvent[];
  famc: string[]; // Parent family IDs
  fams: string[]; // Spouse family IDs
  mediaIds: string[];
  primaryMediaId?: string;
  occupations?: string[];
  titles?: string[];
  notes?: string[];
  externalLinks?: Array<{ label?: string; url: string }>;
}

interface SimpleFamily {
  id: string;
  husb?: string;
  wife?: string;
  children: string[];
  marriage?: SimpleEvent;
  divorce?: SimpleEvent;
}

interface SimpleEvent {
  type?: string;
  date?: SimpleDate;
  place?: string;
  description?: string;
}

interface SimpleDate {
  year?: number;
  /** 1-based month (1 = January, 12 = December). */
  month?: number;
  /** 1-based day of month (1–31). */
  day?: number;
  qualifier?: 'exact' | 'about' | 'before' | 'after' | 'between' | 'from_to' | 'calculated' | 'estimated';
  end?: { year?: number; month?: number; day?: number };
  /** Original unparsed date string; may be the only field set for free-form dates. */
  raw?: string;
}
```

### 5.3 `HubData`, `GedcomData`, and `WikiTreeData`

**`HubData`** is a normalized relational model ideal for biographical views, source/citation explorers, timelines, and map visualizations:

```ts
interface HubPlace {
  id: string;
  name: string;
  title?: string;
  coordinates?: { lat: number; lng: number };
}

interface HubNote {
  id: string;
  text: string;
  type?: string;
}

interface HubSource {
  id: string;
  title: string;
  author?: string;
  publication?: string;
  repository?: string;
  notes?: (string | HubNote)[];
}

interface HubCitation {
  id: string;
  sourceId?: string;
  source?: HubSource;
  page?: string;
  date?: SimpleDate;
  confidence?: 0 | 1 | 2 | 3;
  text?: string;
  notes?: (string | HubNote)[];
}

interface HubMedia {
  id: string;
  title?: string;
  mimeType?: string;
  filename?: string;
  description?: string;
}

interface HubEvent {
  id: string;
  type: string; // e.g. 'BIRT' | 'DEAT' | 'MARR' | 'DIV' | 'CHR' | 'BURI' | ...
  label?: string;
  date?: SimpleDate;
  placeId?: string;
  place?: HubPlace;
  description?: string;
  notes?: (string | HubNote)[];
  citations?: (string | HubCitation)[];
  mediaIds?: string[];
}

interface HubAttribute {
  type: string; // e.g. 'OCCU' | 'TITL'
  value: string;
  notes?: (string | HubNote)[];
}

interface HubName {
  type?: string;
  given?: string;
  surname?: string;
  prefix?: string;
  suffix?: string;
  nickname?: string;
  full: string;
}

interface HubPerson {
  id: string;
  primaryName: HubName;
  alternateNames?: HubName[];
  sex: 'M' | 'F' | 'X' | 'U';
  events: (string | HubEvent)[];
  parentFamilyIds: string[];
  parentFamilyLinks?: { familyId: string; pedigree: string }[];
  spouseFamilyIds: string[];
  mediaIds: string[];
  primaryMediaId?: string;
  notes?: (string | HubNote)[];
  citations?: (string | HubCitation)[];
  attributes?: HubAttribute[];
  externalLinks?: Array<{ label?: string; url: string }>;
}

interface HubFamily {
  id: string;
  partner1Id?: string;
  partner2Id?: string;
  childIds: string[];
  events: (string | HubEvent)[];
  notes?: (string | HubNote)[];
  citations?: (string | HubCitation)[];
  mediaIds?: string[];
}

interface HubData {
  people: HubPerson[];
  families: HubFamily[];
  events?: HubEvent[];
  places?: HubPlace[];
  sources?: HubSource[];
  citations?: HubCitation[];
  notes?: HubNote[];
  media?: HubMedia[];
}
```

> **`hubToSimple` conversion conventions:** When `@oaksjs/shell` converts `HubData` → `SimpleData`, events with `type === 'BIRT'`, `'DEAT'`, `'MARR'`, `'DIV'` map to `birth`, `death`, `marriage`, `divorce` (other events go to `otherEvents`), and `HubAttribute` entries with `type === 'OCCU'` / `'TITL'` map to `occupations` / `titles`.

- **`GedcomData`:** Lossless parsed GEDCOM AST (`records: GedcomRecord[]`, optional `mediaIndex`, optional `gedcomVersion` preserved from `HEAD -> GEDC -> VERS` on partial subgraphs) available via direct passthrough when `source.nativeFormat === 'gedcom'`.
- **`WikiTreeData`:** Native public WikiTree profile objects (`people: WikiTreePerson[]`, optional `mediaIndex`; `WikiTreePerson` may also carry `FatherPedigree` / `MotherPedigree` projections when explicit pedigree evidence exists) available via direct passthrough when `source.nativeFormat === 'wikitree'`.

### 5.4 Declarative `SettingsSchema` & `ExportOptions`

```ts
interface SettingsSchema {
  sections: SettingsSection[];
}

interface SettingsSection {
  id: string;
  title: string;
  description?: string;
  fields: SettingsField[];
}

interface ExportOptions {
  scale?: number;
  title?: string;
  backgroundColor?: string;
  [key: string]: unknown;
}
```

Each `SettingsField` is one of 5 discriminated types:
- `{ key, type: 'boolean', label, description?, default: boolean }`
- `{ key, type: 'select', label, description?, options: { value: string; label: string }[], default: string }`
- `{ key, type: 'number', label, description?, min?, max?, step?, default: number }`
- `{ key, type: 'string', label, description?, placeholder?, default: string }`
- `{ key, type: 'color', label, description?, default: string }`

---

## 6. Exact Traversal Semantics

All subgraph queries return:
```ts
interface SubgraphResponse<T> {
  format: DataFormat;
  data: T;
  complete: boolean;
  scope?: {
    rootPersonId?: string;
    ancestorGenerations?: number;
    descendantGenerations?: number;
    truncated?: boolean;
    reason?: string;
  };
}
```

**Unfetched frontier convention:** Any family or person ID referenced in `famc`, `fams`, `husb`, `wife`, or `children` (or Hub equivalents `parentFamilyIds`, `spouseFamilyIds`, `partner1Id`, `partner2Id`, `childIds`) that is **not** present in the returned `individuals`/`families` arrays represents an unfetched frontier.

### 6.1 `getPeople`
Params: `{ ids: string[], depth?: number, includeParents?: boolean, includeSpouses?: boolean, includeChildren?: boolean, includeSiblings?: boolean }`
- `depth` defaults to `0`.
- `includeParents`, `includeSpouses`, `includeChildren`, and `includeSiblings` all default to `false` when omitted.
- `depth: 0` returns only the requested `ids`.
- Each increment of `depth` expands 1 family-step along the enabled relation flags (including the connecting `Family` records).

### 6.2 `getAncestors`
Params: `{ personId: string, generations: number }`
- `generations: 0` → root person only.
- `generations: 1` → root person + parents + connecting parent `Family` record(s).
- `generations: k` → root person + up to `k` ancestor generations + connecting parent `Family` records.

### 6.3 `getDescendants`
Params: `{ personId: string, generations: number }`
- `generations: 0` → root person only.
- `generations: 1` → root person + children + connecting `Family` records and spouses needed to represent those families.
- `generations: k` → root person + up to `k` descendant generations + connecting `Family` records and spouses needed to represent those families.

### 6.4 `getAll`

The shell caches by root and target format within a source-specific query cache. An eager adapter may declare `getAllScope: 'dataset'` to share identical full responses across roots (as GEDCOM does). Lazy results remain root-specific. Never share a query cache between different datasets.

- On eager sources (`isEager: true`, e.g. local GEDCOM/GEDZIP or GEDCOM URL): returns the full dataset with `complete: true`.
- On lazy remote sources (`isEager: false`, e.g. WikiTree): returns a bounded slice around the active root person with `complete: false` and `scope` metadata.

---

## 7. Format Negotiation

At boot, `negotiateFormat(sourceNativeFormat, manifest.supportedFormats)` picks the best format as follows:
1. Direct passthrough if `manifest.supportedFormats` includes `sourceNativeFormat` (lossless, zero conversion).
2. Otherwise, iterates `manifest.supportedFormats` in declared priority order and picks the first format satisfiable via Hub-and-Spoke conversion across `{'simple', 'hub', 'gedcom', 'wikitree'}` (e.g., `gedcom → hub → wikitree` or `wikitree → hub → gedcom`).
3. Otherwise (`'gramps'` in v1), boot fails cleanly with an unsupported format error.

---

## 8. Shell-Mediated Capabilities

### 8.1 `getMedia({ mediaId, maxWidth?, maxHeight? })`
- Returns `{ mimeType: string, data: ArrayBuffer }` transferred via `MessagePort` Transferables (`[data]`).
- The shell may optionally resize raster images (`maxWidth`/`maxHeight`) inside `MediaProxy`.
- Plugins wrap bytes in local `blob:` URLs via `ctx.getMediaObjectUrl(...)` (permitted by `img-src blob: data:`) and revoke them on cleanup.

### 8.2 `openPersonLink({ personId, url })`
- The shell parses `url` via `new URL(url)` and requires `http:` or `https:`.
- The shell queries `dataSource.getPersonUrl(personId)` and `dataSource.getPersonWebLinks(personId)` and requires an **exact normalized `new URL(u).href` match**.
- Mismatches return `{ opened: false, reason: "rejected" }`.
- The default opener dispatches an isolated `target="_blank" rel="noopener noreferrer"` anchor. `opened: true` means dispatched, not proof of navigation or completion. A custom opener must return a truthy value after dispatch. Return `false` to explicitly refuse dispatch (`popup_blocked`, triggering `onPopupBlocked`); legacy falsy results retain this behavior. Do not forward `window.open` with `noopener` directly: its `null` result is inconclusive, so return `true` after invoking it. The shell drops pending opens when the requesting session is cancelled or removed.

### 8.3 `export(format, options)` & Isolated Print
- Shell invokes RPC `export` with `format: "svg" | "png" | "pdf" | "print-html"` and optional `options?: ExportOptions`.
- The SDK waits for previously received state callbacks to finish before starting `onExport`. It does not block RPC replies, cancellation, or later notifications. Plugins must handle their own asynchronous render readiness and capture a consistent snapshot.
- When `result.data` is an `ArrayBuffer`, `@oaksjs/plugin` transfers it zero-copy over `MessagePort` (`[result.data]`).
- For `print-html`, the shell MUST render the returned HTML inside a hidden print iframe with `sandbox="allow-same-origin allow-modals"` (**never** `allow-scripts`) and prepend:
  ```html
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;">
  ```
  before invoking `contentWindow.print()`.

---

## 9. Versioning & Extensibility

OAKS v1 keeps `protocolVersion: "1"` for all backwards-compatible additive extensions so newer plugins and older hosts (and vice versa) can interoperate safely:

1. **Runtime capability negotiation:**
   - Shells MAY advertise optional capabilities in `InitPayload.hostCapabilities` (`@oaksjs/shell` `PaneSession` emits `{ notifications: ['hostShortcut'], features: ['rpc.unsupportedMethod'] }` by default and merges any `hostCapabilities` passed to `PaneSessionOptions`). When omitted (e.g. baseline v1.0 hosts), plugins MUST assume only the baseline v1.0 contract and fall back accordingly (e.g. avoiding unadvertised `SettingsField` types, `ExportFormat`s, or RPC methods).
   - Plugins MAY advertise optional capabilities in `ReadyPayload.pluginCapabilities`. When omitted, shells MUST NOT invoke new shell → plugin RPC requests beyond `export`.
2. **Unknown messages:**
   - Unknown one-way **notifications** in either direction MUST be silently ignored.
   - Unknown **RPC requests** in either direction MUST be answered with `{ ok: false, error: { code: "UNSUPPORTED_METHOD", message } }`. (Note: baseline v1.0 shells returned `INVALID_PARAMS` and baseline v1.0 plugins dropped unknown shell → plugin RPCs, so senders should check advertised capabilities first.)
3. **Manifest forward compatibility:**
   - Authoring tools and registry CI validate manifests in strict mode (`strict: true`, rejecting unknown keys/formats/queries).
   - Runtime shells SHOULD validate manifests with `strict: false` so future optional metadata fields, `capabilities.queries`, and additional `supportedFormats` entries do not break loading when at least one recognized format remains. Security-critical fields (`protocolVersion`, `bundleUrl`, `sha256`, `networkAccess`) remain strictly validated.
4. **Breaking changes (`protocolVersion: "2"`):**
   - Increment `protocolVersion` only when a plugin cannot safely degrade on a v1 host (e.g. new iframe sandbox flags, CSP relaxations, or incompatible wire envelope changes).
