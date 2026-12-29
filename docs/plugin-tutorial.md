# Building Your First OAKS v1 Plugin: A Step-by-Step Tutorial

This tutorial walks you through the complete lifecycle of an **OAKS v1** genealogy visualization plugin — from an empty folder to a live, debugged, and published plugin running in shells like [Topola Studio](https://pewu.github.io/topola-studio/).

> **How this doc fits with the others:**
> - **New to OAKS plugins?** Start right here.
> - **Looking for an API cheat sheet or UX checklist?** See the [Plugin Authoring Guide](plugin-authoring.md).
> - **Need exact wire-protocol or data-format definitions?** See the [OAKS v1 Protocol Specification](protocol-v1.md).
> - **Prefer to inspect a minimal runnable starter first?** Check out [`examples/minimal-plugin/`](../examples/minimal-plugin/) (vanilla TypeScript) or [`examples/minimal-react-plugin/`](../examples/minimal-react-plugin/) (React).

---

## How OAKS Plugins Work (60-Second Mental Model)

An OAKS plugin is a **single self-contained JavaScript file** (`plugin.js`) accompanied by a small `manifest.json`.

When a user opens your plugin in an OAKS host shell (such as Topola Studio or `oaks dev`):

1. The host verifies `manifest.json` and checks that `plugin.js` matches its declared **SHA-256** digest.
2. The host mounts your bundle inside an isolated `<iframe sandbox="allow-scripts">` with a strict **zero-egress Content Security Policy (CSP)** — meaning your plugin cannot phone home, load external scripts/fonts/images, or touch the host's cookies or storage.
3. The host hands your plugin a dedicated `MessagePort`. Using `@oaksjs/plugin`, your code asks the host for genealogy data (`ctx.getPeople`, `ctx.getAncestors`, `ctx.getDescendants`, `ctx.getAll`) and portraits (`ctx.getMediaObjectUrl`), renders into `<div id="app"></div>`, and notifies the host when the user selects or re-roots on a person.

Because the host handles file parsing (GEDCOM, GEDZIP, WikiTree, etc.), authentication, caching, settings UI, and exports, your plugin can focus entirely on **visualization**.

---

## Part 1: Creating Your Plugin (Zero to First Render)

### Prerequisites

- **Node.js 20+** (Node 22 recommended)
- **npm** or **pnpm** (the commands below use `npm`, with `pnpm` working identically)

### 1.1 Initialize the Project

Create a fresh directory outside the `oaks` repository and install the two OAKS packages:

```bash
mkdir my-family-cards && cd my-family-cards
npm init -y
npm install @oaksjs/plugin
npm install -D @oaksjs/devtools typescript
```

- `@oaksjs/plugin` is the tiny (< 2 KB gzipped, zero-dependency) runtime SDK bundled into your plugin.
- `@oaksjs/devtools` is a dev-only toolkit providing the `oaks` CLI (`oaks dev`, `oaks pack`, `oaks validate`) and a local sandboxed Dev Shell.

### 1.2 Configure `package.json` and `tsconfig.json`

Update `package.json` with `"type": "module"` and standard scripts:

```json
{
  "name": "my-family-cards",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "license": "MIT",
  "description": "Compact cards showing a person's immediate family.",
  "author": "Your Name",
  "repository": "https://github.com/<your-username>/my-family-cards",
  "scripts": {
    "dev": "oaks dev",
    "typecheck": "tsc --noEmit",
    "build": "oaks pack --entry src/index.ts --out dist/plugin.js --manifest manifest.json --manifest-out dist/manifest.json",
    "validate": "oaks validate --registry --manifest dist/manifest.json --bundle dist/plugin.js"
  },
  "dependencies": {
    "@oaksjs/plugin": "^1.0.0"
  },
  "devDependencies": {
    "@oaksjs/devtools": "^1.0.0",
    "typescript": "^5.8.3"
  }
}
```

Create `tsconfig.json`:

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

Use Devtools with `--registry` support (check `npx oaks validate --help`). Plain `oaks validate` allows source defaults and warns on size. `--artifact` checks the raw manifest and digest; `--registry` also rejects bundles above 3 MiB. To smoke-test the local output before setting a hosted URL, run `npm run build`, then `npx oaks dev --no-watch --manifest dist/manifest.json`.

### 1.3 Create `manifest.json`

Create a source `manifest.json` in your project root. Notice that you **don't** need to maintain `sha256`, `version`, `readme`, or `changelog` here — `oaks pack` and `oaks dev` assemble those automatically from your bundle, `package.json`, `PLUGIN_README.md`, and `CHANGELOG.md`.

```json
{
  "id": "my-family-cards",
  "title": "My Family Cards",
  "description": "Compact cards showing a person's immediate family.",
  "protocolVersion": "1",
  "networkAccess": [],
  "supportedFormats": ["simple"],
  "capabilities": {
    "queries": ["getPeople"],
    "requiresCompleteDataset": false
  }
}
```

> **Tip:** Pick `supportedFormats: ["simple"]` for most trees, charts, lists, and cards. Use `["hub"]` only if you need place coordinates (`{ lat, lng }`), sources, citations, or full structured events. Keep `networkAccess: []` unless your plugin genuinely needs an external HTTPS API (such as map tiles).

### 1.4 Write Your First `src/index.ts`

Create `src/index.ts`:

```ts
import { createPlugin, OaksProtocolError, type OaksPluginContext, type SimpleIndividual } from '@oaksjs/plugin';
import { formatLifespan } from '@oaksjs/plugin/helpers';

const app = document.getElementById('app')!;
app.style.padding = '24px';

let renderSeq = 0;

async function render(personId: string | null, ctx: OaksPluginContext<'simple'>) {
  const seq = ++renderSeq;

  if (!personId) {
    app.textContent = 'Select a person to view their family.';
    return;
  }

  let response;
  try {
    response = await ctx.getPeople({
      ids: [personId],
      depth: 1,
      includeParents: true,
      includeSpouses: true,
      includeChildren: true,
    });
  } catch (error) {
    if (!(error instanceof OaksProtocolError)) throw error;
    if (seq !== renderSeq || error.code === 'CANCELLED') return;
    const retry = document.createElement('button');
    retry.textContent = 'Retry';
    retry.onclick = () => void render(personId, ctx);
    app.replaceChildren('Could not load this person. ', retry);
    return;
  }
  const { data } = response;

  // Ignore out-of-order responses if the user navigated while we were waiting
  if (seq !== renderSeq) return;

  const people = new Map(data.individuals.map((p) => [p.id, p]));
  const families = new Map(data.families.map((f) => [f.id, f]));
  const root = people.get(personId);

  if (!root) {
    app.textContent = 'Person not found.';
    return;
  }

  const resolve = (ids: (string | undefined)[]) =>
    [...new Set(ids)]
      .map((id) => (id ? people.get(id) : undefined))
      .filter((p): p is SimpleIndividual => Boolean(p));

  const parents = resolve(
    root.famc.flatMap((fid) => [families.get(fid)?.husb, families.get(fid)?.wife]),
  );
  const children = resolve(
    root.fams.flatMap((fid) => families.get(fid)?.children ?? []),
  );

  const heading = document.createElement('h1');
  heading.textContent = `${root.name.full} ${formatLifespan(root.birth?.date, root.death?.date)}`.trim();

  const makeSection = (label: string, list: SimpleIndividual[]) => {
    const section = document.createElement('section');
    const h2 = document.createElement('h2');
    h2.textContent = label;
    section.append(h2);

    for (const p of list) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = p.name.full;
      btn.style.display = 'block';
      btn.style.margin = '4px 0';
      btn.onclick = () => ctx.setRootPerson(p.id);
      section.append(btn);
    }
    return section;
  };

  app.replaceChildren(
    heading,
    ...(parents.length ? [makeSection('Parents', parents)] : []),
    ...(children.length ? [makeSection('Children', children)] : []),
  );
}

createPlugin<'simple'>({
  async onInit(init, ctx) {
    await render(init.rootPersonId, ctx);
    return { settingsSchema: { sections: [] }, supportedExports: [] };
  },
  onRootPersonChange: render,
});
```

### 1.5 Run It!

```bash
npm run dev
```

Open **http://127.0.0.1:4173/** in your browser. You'll see your plugin running inside a real sandboxed iframe with a built-in demo family tree! Edit `src/index.ts` and save — `oaks dev` rebuilds in memory and reloads the iframe automatically.

---

## Part 2: Developing a Polished Plugin

Once the basic loop works, there are six building blocks that turn a prototype into a plugin that feels native inside multi-pane shells like Topola Studio.

### 2.1 Follow the Selection vs. Re-rooting Contract

In multi-pane workspaces (for example, a tree chart next to a biographical info panel), users expect:

- **Single-click** on a person → calls `ctx.selectPerson(id)` and highlights them (without rearranging the chart). Also react to `onSelectedPersonChange` when another pane changes the selection.
- **Double-click** (or pressing `Enter` when focused) → calls `ctx.setRootPerson(id)` to re-root the view.
- **Explicit re-root button** → whenever `selectedPersonId && selectedPersonId !== rootPersonId`, show a visible **"Show chart for this person"** button (use `createSelectionPill` from `@oaksjs/plugin/helpers` on pan/zoom canvases, or an inline button in lists/cards) so touch and single-click users don't have to guess double-click.

### 2.2 Support Light and Dark Themes

Never hardcode light-only colors like `#fff` or `#111`. `@oaksjs/plugin/helpers` ships a ready-made set of `--oaks-*` CSS variables that adapt to the host's theme:

```ts
import { applyOaksTheme, injectStyle, OAKS_THEME_CSS } from '@oaksjs/plugin/helpers';

injectStyle(OAKS_THEME_CSS);
injectStyle(`
  .card {
    background: var(--oaks-surface);
    color: var(--oaks-text);
    border: 1px solid var(--oaks-border);
    border-radius: 8px;
    padding: 10px 14px;
  }
  .card[data-selected="true"] {
    border-color: var(--oaks-accent);
    box-shadow: 0 0 0 2px var(--oaks-accent-soft);
  }
`);
```

Then apply the theme in both `onInit` and `onThemeChange`:

```ts
onInit(init, ctx) {
  applyOaksTheme(init.theme);
  // ...
},
onThemeChange(theme) {
  applyOaksTheme(theme);
},
```

### 2.3 Add Declarative Settings & Localization

Instead of building your own settings modal, return a `SettingsSchema` from `onInit`. The host renders the controls (and promotes the first 2–4 non-string fields into a quick toolbar above the pane):

```ts
import type { SettingsSchema, SettingsValues } from '@oaksjs/plugin';

const DEFAULTS: SettingsValues = { showDates: true, depth: 1 };
let settings: SettingsValues = { ...DEFAULTS };

function buildSchema(locale: string): SettingsSchema {
  const pl = locale.startsWith('pl');
  return {
    sections: [
      {
        id: 'display',
        title: pl ? 'Wyświetlanie' : 'Display',
        fields: [
          {
            key: 'showDates',
            type: 'boolean',
            label: pl ? 'Pokaż daty' : 'Show dates',
            default: true,
          },
          {
            key: 'depth',
            type: 'number',
            label: pl ? 'Głębokość' : 'Depth',
            min: 1,
            max: 3,
            step: 1,
            default: 1,
          },
        ],
      },
    ],
  };
}
```

Wire it up in your callbacks:

```ts
createPlugin<'simple'>({
  async onInit(init, ctx) {
    applyOaksTheme(init.theme);
    settings = { ...DEFAULTS, ...init.settings };
    await render(init.rootPersonId, ctx);
    return {
      settingsSchema: buildSchema(init.locale),
      supportedExports: ['print-html'],
    };
  },
  async onSettingsChange(next, ctx) {
    settings = { ...DEFAULTS, ...next };
    await render(ctx.init.rootPersonId, ctx);
  },
  async onLocaleChange(locale, ctx) {
    ctx.setSettingsSchema(buildSchema(locale));
    await render(ctx.init.rootPersonId, ctx);
  },
  // ...
});
```

> **Tip:** Use `type: 'number'` (with `min`, `max`, `step`) for numeric counts, Sentence case for labels, and keep option labels short (2–3 words). Don't duplicate a setting both in `settingsSchema` and in your own in-plugin toolbar.

### 2.4 Handle Async Cancellation, Portraits & Untrusted Data

Genealogy datasets can be large or backed by a slow remote API (like WikiTree), and person names/notes are untrusted user data:

- **Cancel stale queries cleanly:** Use `createRenderController` and `isCancelledError` from `@oaksjs/plugin/helpers` (or an `AbortController` + catching `OaksProtocolError` with `code === 'CANCELLED'`). Uncaught rejections in lifecycle callbacks put the host pane into an error state!
- **Load portraits via `ctx.getMediaObjectUrl`:** Never set `<img src="https://...">` — the zero-egress CSP blocks remote URLs. Use `await ctx.getMediaObjectUrl(person.primaryMediaId, { maxWidth: 160, maxHeight: 160 })` (or `createMediaCache` from `@oaksjs/plugin/helpers`).
- **Avoid XSS:** Prefer `textContent` and DOM APIs over `innerHTML`. If you must build HTML/SVG strings (for example, in `onExport`), always escape user strings with `escapeHtml` / `escapeXml` from `@oaksjs/plugin/helpers`.
- **Handle edge cases:** Always handle `rootPersonId === null`, empty datasets (`createEmptyState`), and partial/lazy responses (`!res.complete` or `res.scope?.truncated` → `createNoticeBanner`).

### 2.5 Support Exports (`svg`, `png`, `print-html`, `pdf`)

Declare what you support in `onInit`'s return value (`supportedExports: ['svg', 'png', 'print-html']`) and implement `onExport(format, options, ctx)`:

- Return a **`string`** for `'svg'` and `'print-html'`.
- Return an **`ArrayBuffer`** for `'png'` and `'pdf'`.
- If your SVG contains `blob:` portrait URLs, call `await inlineSvgBlobImages(svgElement)` before serializing so the exported file is self-contained.
- Keep exports legible on light paper even when the user is viewing the plugin in dark mode.

See [plugin-authoring.md §3.4](plugin-authoring.md#34-exports-svg-png-pdf-print-html) for complete copy-pasteable export snippets.

### 2.6 Faster UI Iteration with Vite HMR (Optional)

`oaks dev` rebuilds in memory in milliseconds for most plugins. If you're building a complex React/CSS UI and want module-level Hot Module Replacement (HMR):

1. Install Vite: `npm install -D vite`
2. Add a dev-only `index.html` at the repo root:
   ```html
   <!doctype html>
   <html>
     <body>
       <div id="app"></div>
       <script type="module" src="/src/index.ts"></script>
     </body>
   </html>
   ```
3. Run Vite in one terminal: `npx vite --port 5174`
4. Connect `oaks dev` in another terminal: `npx oaks dev --dev-url http://localhost:5174`

### 2.7 Write Fast Unit Tests (Vitest)

You don't need a browser to test your plugin's protocol logic. Pass a `MessageChannel` port directly to `createPlugin`:

```bash
npm install -D vitest jsdom
```

In your test, pass `{ port: channel.port2 }` to `createPlugin(callbacks, { port: channel.port2 })` and send `init`, `setRootPerson`, `setSettings`, or `export` messages over `channel.port1`. For full `PaneSession` integration tests with built-in sample GEDCOMs and fault-injecting lazy sources, you can also install `@oaksjs/shell` in `devDependencies` and import fixtures from `@oaksjs/devtools/mock-datasources`.

---

## Part 3: Debugging & Troubleshooting

### 3.1 Using the `oaks dev` Dev Shell

The local Dev Shell at `http://127.0.0.1:4173/` is your primary debugging workbench:

- **Dataset switcher:** Test your plugin against all built-in edge cases without hunting for GEDCOM files:
  - **Rich 4-Gen (GEDCOM + Media + Coords)** — portraits, dates, places, multi-generation families
  - **Mock WikiTree Profiles (Native)** — native WikiTree format & remote-style profiles
  - **Simulated Lazy / Partial** — simulates network latency, bounded responses, and faults (rate limits, timeouts, errors) to verify your cancellation and partial-source notices
  - **Single Person** & **Empty Tree** — catches null/empty crashes early
  - **Upload `.ged` / `.gdz`** — test with your own family tree file
- **Protocol tab:** Inspect every `MessagePort` request, response, notification, error, and round-trip latency in real time. Great for spotting redundant queries or missing responses.
- **Theme, locale, settings & export controls:** Toggle light/dark mode, switch languages, edit every field in your `settingsSchema`, trigger `rootPersonId = null`, and test every export format directly.

### 3.2 Debugging Inside the Sandboxed `srcdoc` Iframe (Browser DevTools)

Because your plugin runs inside a sandboxed `srcdoc` iframe, two small flags make browser DevTools dramatically nicer:

```bash
npx oaks dev --sourcemap inline --minify false
```

- **Readable stack traces & breakpoints:** With `--sourcemap inline --minify false`, Chrome/Firefox DevTools shows your original TypeScript files under *Sources* / *Debugger*, and you can set breakpoints or use `debugger;` statements normally.
- **Evaluating expressions in the Console:** By default, the browser Console targets the top-level Dev Shell page (`top`). Use the **JavaScript context dropdown** in the Console toolbar and switch from `top` to the `about:srcdoc` iframe to inspect `#app` or run expressions inside your plugin.
- **Inspecting DOM & CSS:** Right-click inside the visualization pane → **Inspect** jumps straight into the `srcdoc` iframe's DOM.

### 3.3 Testing Your Plugin Live Inside Topola Studio

Before publishing, test how your plugin looks and behaves in a real multi-pane host like Topola Studio (especially side-by-side sync, narrow panes, and dark mode). You have two options:

#### Option A: Load a Custom Manifest URL (works with hosted or local Topola Studio)

1. Build your plugin:
   ```bash
   npm run build
   ```
2. Serve `dist/` locally with CORS enabled:
   ```bash
   npx http-server dist --cors -p 8081
   ```
3. Open Topola Studio (local `pnpm dev` or `https://pewu.github.io/topola-studio/`), open the **Plugin Catalog**, paste `http://localhost:8081/manifest.json` into **Custom Manifest URL**, and click **Load**.
   *(You can also test a published GitHub Pages `manifest.json` URL the exact same way.)*

#### Option B: Connect Developer Mode with Live HMR (local Topola Studio)

When running Topola Studio locally (`pnpm dev` in the `topola-studio` repo), its CSP allows connecting to a local Vite server:

1. Start your plugin's Vite dev server (`npx vite --port 5174`).
2. In local Topola Studio, open the **Plugin Catalog** → **Developer Mode**, enter `http://localhost:5174`, and click **Connect**.

*(Note: Developer Mode is intentionally disabled on the production `https://pewu.github.io/topola-studio/` site because production enforces strict `frame-src 'none'`.)*

### 3.4 Common Pitfalls & Fixes

| Symptom | Likely Cause | Fix |
| :--- | :--- | :--- |
| Console shows `Refused to load ... because it violates Content Security Policy` | Your plugin tried to load a remote font, stylesheet, script, or `<img src="https://...">`. | Bundle CSS/SVG/images/fonts via ES imports (handled automatically by `oaks pack`), and load person portraits via `ctx.getMediaObjectUrl(...)`. |
| Pane turns into a red error state when clicking rapidly | A cancelled query rejected with `OaksProtocolError('CANCELLED')` and wasn't caught, or a lifecycle callback threw. | Catch `isCancelledError(err)` (from `@oaksjs/plugin/helpers`) and return early; never let expected errors bubble out of `onRootPersonChange` / `onSettingsChange`. |
| Exported SVG shows broken portrait images | `blob:` URLs only exist inside the live iframe session. | Run `await inlineSvgBlobImages(svg)` before serializing to SVG. |
| Clicking an external link does nothing | `window.open()` is blocked by `sandbox="allow-scripts"`. | Call `await ctx.openPersonLink(personId, url)` so the host verifies and opens it safely. |
| `oaks validate --registry` fails with SHA-256 mismatch or size > 3 MB | `dist/manifest.json` is stale or you bundled a huge dependency. | Re-run `npm run build` (`oaks pack`); check bundle size and trim unused locales/assets. |
| Topola Studio fails to fetch your published `plugin.js` | Host didn't send `Access-Control-Allow-Origin: *` (for example, GitHub Release attachment URLs `github.com/.../releases/download/...`). | Host `plugin.js` on a CORS-enabled static host such as **GitHub Pages** (`https://<user>.github.io/<repo>/<tag>/plugin.js`). |

---

## Part 4: Publishing Your Plugin

Publishing an OAKS plugin has two parts:
1. **Hosting** an immutable, CORS-enabled HTTPS `plugin.js` with a GitHub **SLSA Build Provenance** attestation.
2. **Listing** it in [`PeWu/oaks-registry`](https://github.com/PeWu/oaks-registry) so users of Topola Studio and other OAKS shells can discover and install it.

### 4.1 Prepare Catalog Metadata & Assets

Before cutting your first release, add the user-facing files that shells display in the Plugin Catalog:

1. **`PLUGIN_README.md`** — short Markdown overview of what your plugin shows, its controls, and any tips. (`oaks pack` embeds this automatically into `dist/manifest.json`.)
   - Supporting more languages? Add `PLUGIN_README.pl.md`, etc., and add matching `locales.<lang>` entries (`title` and `description`) in `manifest.json`.
2. **`CHANGELOG.md`** — [Keep a Changelog](https://keepachangelog.com/) format (`## [0.1.0] - YYYY-MM-DD`). `oaks pack` parses this into `manifest.changelog` and `manifest.releaseDate`.
3. **Preview & screenshots** (for `oaks-registry`):
   - `preview.png` — raster thumbnail (PNG/WebP/JPEG, **≤ 250 KB**)
   - `shot-1.png`, etc. — optional sample screenshots (**≤ 500 KB** each)

### 4.2 Set Up Automated Immutable Releases on GitHub Pages

Create `.github/workflows/release.yml` in your plugin repository. Whenever you push a `v*` tag (such as `v0.1.0`), this workflow:
- Checks that the git tag matches `package.json`'s `version`
- Runs typecheck and tests
- Bundles `dist/plugin.js` and `dist/manifest.json` with the exact immutable GitHub Pages `bundleUrl`
- Attaches a cryptographic **SLSA Build Provenance** attestation (`actions/attest-build-provenance`) proving the bundle was built from your public repo by GitHub-hosted Actions
- Publishes `vX.Y.Z/plugin.js` and `vX.Y.Z/manifest.json` to your `gh-pages` branch without ever overwriting previous versions

```yaml
name: Release OAKS Plugin

on:
  push:
    tags:
      - 'v*'

permissions:
  contents: write
  id-token: write
  attestations: write

concurrency:
  group: release-gh-pages
  cancel-in-progress: false

jobs:
  build-attest-publish:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm

      - name: Verify tag matches package.json version
        run: |
          TAG="${GITHUB_REF_NAME}"
          TAG_VER="${TAG#v}"
          PKG_VER="$(node -p 'JSON.parse(require("fs").readFileSync("package.json","utf8")).version')"
          if [ "$TAG_VER" != "$PKG_VER" ]; then
            echo "Tag $TAG does not match package.json version ($PKG_VER)" >&2
            exit 1
          fi

      - run: npm ci
      - run: npm run typecheck
      # Uncomment if you have tests:
      # - run: npm test

      - name: Build bundle and assemble release manifest
        env:
          TAG: ${{ github.ref_name }}
          OWNER: ${{ github.repository_owner }}
          REPO: ${{ github.event.repository.name }}
        run: |
          OWNER_LOWER="$(printf '%s' "$OWNER" | tr '[:upper:]' '[:lower:]')"
          BUNDLE_URL="https://${OWNER_LOWER}.github.io/${REPO}/${TAG}/plugin.js"
          npx oaks pack \
            --entry src/index.ts \
            --out dist/plugin.js \
            --manifest manifest.json \
            --manifest-out dist/manifest.json \
            --bundle-url "$BUNDLE_URL"
          npx oaks validate --registry --manifest dist/manifest.json --bundle dist/plugin.js

      - name: Attest SLSA build provenance
        uses: actions/attest-build-provenance@v2
        with:
          subject-path: dist/plugin.js

      - name: Publish immutable versioned bundle to gh-pages
        env:
          TAG: ${{ github.ref_name }}
          OWNER: ${{ github.repository_owner }}
          REPO: ${{ github.event.repository.name }}
        run: |
          OWNER_LOWER="$(printf '%s' "$OWNER" | tr '[:upper:]' '[:lower:]')"
          PAGES_BASE="https://${OWNER_LOWER}.github.io/${REPO}"
          BUNDLE_URL="${PAGES_BASE}/${TAG}/plugin.js"
          MANIFEST_URL="${PAGES_BASE}/${TAG}/manifest.json"
          SHA256="$(node -p 'JSON.parse(require("fs").readFileSync("dist/manifest.json","utf8")).sha256')"

          GH_PAGES_DIR="$(mktemp -d)"
          if git fetch origin gh-pages:refs/remotes/origin/gh-pages 2>/dev/null; then
            git worktree add "$GH_PAGES_DIR" origin/gh-pages
            git -C "$GH_PAGES_DIR" checkout -B gh-pages
          else
            git worktree add --orphan -b gh-pages "$GH_PAGES_DIR"
          fi

          if [ -d "$GH_PAGES_DIR/$TAG" ]; then
            echo "Version $TAG already exists on gh-pages; refusing to overwrite immutable release." >&2
            exit 1
          fi

          mkdir -p "$GH_PAGES_DIR/$TAG"
          cp dist/plugin.js "$GH_PAGES_DIR/$TAG/plugin.js"
          cp dist/manifest.json "$GH_PAGES_DIR/$TAG/manifest.json"
          touch "$GH_PAGES_DIR/.nojekyll"

          git -C "$GH_PAGES_DIR" config user.name "github-actions[bot]"
          git -C "$GH_PAGES_DIR" config user.email "41898282+github-actions[bot]@users.noreply.github.com"
          git -C "$GH_PAGES_DIR" add "$TAG" .nojekyll
          git -C "$GH_PAGES_DIR" commit -m "Publish ${REPO} ${TAG}"
          git -C "$GH_PAGES_DIR" push origin gh-pages

          {
            echo "### Published \`${REPO}\` ${TAG}"
            echo ""
            echo "- **Bundle URL:** \`${BUNDLE_URL}\`"
            echo "- **Manifest URL:** \`${MANIFEST_URL}\`"
            echo "- **SHA-256:** \`${SHA256}\`"
          } >> "$GITHUB_STEP_SUMMARY"
```

### 4.2.1 Optional: On-Demand PR Previews on GitHub Pages

To test pull requests directly in Topola Studio without running a local dev server, add `.github/workflows/preview.yml` calling the shared reusable workflow `PeWu/oaks/.github/workflows/plugin-preview.yml@main`:

```yaml
name: PR Preview (GitHub Pages)

on:
  workflow_dispatch:
    inputs:
      pr_number:
        description: 'Pull request number to preview'
        required: true
        type: string
  pull_request:
    types: [closed]

permissions:
  contents: write
  pull-requests: write

concurrency:
  group: release-gh-pages
  cancel-in-progress: false

jobs:
  preview:
    uses: PeWu/oaks/.github/workflows/plugin-preview.yml@main
    with:
      pr_number: ${{ github.event.inputs.pr_number || '' }}
```

- It runs **on demand** for open same-repository PRs (fork PRs are refused), shares the `release-gh-pages` concurrency group so it never races with `release.yml`, and automatically deletes `previews/pr-<N>/` when the PR is closed.
- For monorepos, pass `plugin_dir` (e.g. `plugins/my-plugin-oaks`) and, if needed, `pre_build_command` (e.g. `pnpm build:packages`).
- Once merged to `main` (and with GitHub Pages enabled from `gh-pages`), trigger a preview from the Actions tab or via CLI:
  ```bash
  gh workflow run preview.yml --repo <user>/<repo> --ref main -f pr_number=<N>
  ```
  The workflow posts/updates a PR comment with direct **Open in Topola Studio** and side-by-side comparison links.

### 4.3 Cut Your First Release (`v0.1.0`)

1. Push your repo to GitHub and enable **GitHub Pages** in *Settings → Pages* (Source: **Deploy from a branch** → `gh-pages` / `/ (root)`).
2. Make sure `package.json` has `"version": "0.1.0"` and `CHANGELOG.md` has a `## [0.1.0]` entry.
3. Tag and push:
   ```bash
   git tag v0.1.0
   git push origin main v0.1.0
   ```
4. Wait for the **Release OAKS Plugin** workflow to succeed. Its job summary prints your immutable **Bundle URL**, **Manifest URL**, and **SHA-256**.
5. *(Optional sanity check)* Paste the **Manifest URL** into Topola Studio's **Custom Manifest URL** dialog to verify it loads cleanly over HTTPS. You can also verify the SLSA attestation locally with the GitHub CLI (`gh >= 2.49`):
   ```bash
   curl -fsSL https://<user>.github.io/<repo>/v0.1.0/plugin.js -o /tmp/plugin.js
   gh attestation verify /tmp/plugin.js --repo "<user>/<repo>" --deny-self-hosted-runners
   ```

### 4.4 Submit to `oaks-registry`

1. Fork and clone [`PeWu/oaks-registry`](https://github.com/PeWu/oaks-registry).
2. Create a folder `plugins/my-family-cards/` with:
   ```text
   plugins/my-family-cards/
   ├── manifest.json       # Copied from your released dist/manifest.json, WITHOUT inline `readme`
   ├── README.md           # Copied from your PLUGIN_README.md (embedded at registry build time)
   ├── README.pl.md        # Optional localized README(s)
   └── assets/
       ├── preview.png     # Optional thumbnail (PNG/WebP/JPEG, <= 250 KB)
       └── shot-1.png      # Optional screenshots (<= 500 KB each)
   ```
   Set `"previewImage": "assets/preview.png"` (and optional `"screenshots"`) in `manifest.json` if you include assets.
3. Validate locally inside `oaks-registry` before opening your PR:
   ```bash
   pnpm install
   pnpm validate:ci        # Checks schema, live HTTPS URL, CORS, SHA-256, 3 MB budget, assets & SLSA provenance
   pnpm smoke-test         # Boots your real bundle in headless Playwright inside the zero-egress sandbox
   ```
4. Open a pull request to `PeWu/oaks-registry`.
   - New plugins are classified as **Tier 2** and receive automated CI validation (manifest, CORS, SHA-256, SLSA provenance, Playwright sandbox smoke test) plus a human maintainer review.
   - Once merged, GitHub Actions automatically rebuilds and deploys `registry.json` to GitHub Pages, and your plugin appears in Topola Studio's catalog!

### 4.5 Publishing Future Updates

When you release `v0.2.0`:

1. Bump `"version"` in `package.json` and add a `## [0.2.0]` section to `CHANGELOG.md`.
2. Push `git tag v0.2.0 && git push origin main v0.2.0` — your release workflow builds, attests, and publishes `v0.2.0/plugin.js`.
3. Open a PR in `oaks-registry` updating `plugins/<id>/manifest.json` (new `version`, `releaseDate`, `bundleUrl`, `sha256`, `changelog`) and any changed `README*.md` or `assets/`.

---

## Next Steps

- Review the **[UX Design Guidelines](plugin-authoring.md#45-ux-design-guidelines-for-consistent-plugins)** to make sure your plugin's toolbar placement, settings ergonomics, and accessibility match the rest of the ecosystem.
- Browse the **[Plugin Authoring Guide](plugin-authoring.md)** for the full `createPlugin` and `OaksPluginContext` API reference.
- Read the **[OAKS v1 Protocol Specification](protocol-v1.md)** if you want to use the richer `hub` format or understand exact query traversal semantics.
