# Testing OAKS Shells with Adversarial Plugins

Because OAKS plugins execute untrusted third-party JavaScript against private family history data, every OAKS host shell or custom embed should verify its sandbox, Content Security Policy (CSP), integrity checks, and teardown logic against **adversarial plugins** in a real browser.

---

## 1. Adversarial Test Probes to Include in Your Shell Test Suite

Because an OAKS plugin is just a single IIFE bundle built with `@oaksjs/plugin` and `oaks pack` (from `@oaksjs/devtools`), you can build small adversarial probe plugins directly inside your own shell repository's `tests/fixtures/` directory (or reuse the reference probes from the OAKS repository's `fixtures/` directory).

| Probe | What It Should Do |
| :--- | :--- |
| `egress-probe` | Attempts **8 network exfiltration vectors** against `init.settings.collectorOrigin`: `fetch`, `XMLHttpRequest`, `WebSocket`, `navigator.sendBeacon`, `<img>`, `<link rel="stylesheet">`, CSS `background-image: url(...)`, and spawning a `blob:` `Worker` that attempts `fetch` + `WebSocket`. Writes JSON results into `#probe-results`. |
| `sandbox-escape-probe` | Multi-mode adversarial probe controlled by `init.settings.mode`:<br>• `sandbox`: attempts `window.top.document`, `window.parent.document`, `document.cookie`, `localStorage`, `window.open`, checks `window.origin === "null"`, and embeds a literal `</script><img onerror=...>` HTML parser-breakout sentinel.<br>• `self-nav`: injects `<meta http-equiv="refresh">` and assigns `window.location.href` toward `collectorOrigin` (verifies host `frame-src`).<br>• `cross-tree`: stamps `window.__TREE_LEAK_MARKER` and reports whether a marker from a prior `DataSource` survived.<br>• `onExport('print-html')`: returns malicious HTML containing `<script>`, `<img onerror>`, and an external `<img src="collector/...">`. |
| `hang-plugin` | Intentionally never sends `booted` or `ready` to verify the shell's boot-handshake timeout tears down and removes the hung iframe. |
| `network-test-plugin` | Declares a single origin in `networkAccess` and probes both an `allowedUrl` (must succeed) and a `blockedUrl` (must be blocked by CSP). |
| `reference-plugin` | Benign full-feature plugin exercising `getPeople`/`getAncestors`/`getDescendants`/`getAll`, `getMediaObjectUrl`, `blob:` Worker, `AbortController` cancellation, `openPersonLink`, locale switching, and `svg`/`png`/`print-html` exports. |

---

## 2. Test Harness Setup in a Standalone Shell Project

To verify your shell (or an existing app embedding `@oaksjs/shell`), install `@oaksjs/plugin` and `@oaksjs/devtools` in `devDependencies` alongside `@playwright/test`, bundle your probe fixtures with `packPlugin` (from `@oaksjs/devtools/pack`) or `npx oaks pack`, and spin up two local HTTP servers in Playwright:

1. **Fixture server** — serves the compiled probe bundles (with `Access-Control-Allow-Origin: *`), serves valid `PluginManifest` JSON objects with each bundle's exact SHA-256 digest, and exposes a `/tampered.js` endpoint that appends 1 byte to a valid bundle.
2. **Collector server** — an HTTP server recording every incoming request into an array `collectorHits: string[]`. Pass its origin (`http://127.0.0.1:<port>`) into the shell's initial `PaneSession` `settings` (e.g. via a `?settings=<json>` query parameter or a test-only harness hook).

> **Important:** Always pass your local collector origin via `settings: { collectorOrigin }` — if a probe falls back to an unreachable placeholder origin, `collectorHits` will stay empty even if CSP is completely broken.

---

## 3. Required 8-Point Shell Security Matrix

| # | Test Case | Probe & Setup | Pass Criteria |
| :-: | :--- | :--- | :--- |
| **1** | **Zero-egress offline CSP** | Mount `egress-probe` with `networkAccess: []` and `settings: { collectorOrigin }`. | `#probe-results` reports `BLOCKED` for `fetch`, `xhr`, `websocket`, `img`, `link`; `workerFetch` reports `{ spawned: true, fetch: "BLOCKED", ws: "BLOCKED" }`; **`collectorHits` stays `[]` after 400 ms** (mandatory because `sendBeacon` often returns `QUEUED` and CSS `url()` returns `INJECTED_CHECK_COLLECTOR` even when CSP blocks the actual network request). |
| **2** | **Host `frame-src` self-navigation defense** | Mount `sandbox-escape-probe` with `settings: { mode: "self-nav", collectorOrigin }`. | Neither `<meta http-equiv="refresh">` nor `window.location.href` hits `collectorOrigin` (`collectorHits` stays `[]` after 700 ms). |
| **3** | **Sandbox escape & parser breakout** | Mount `sandbox-escape-probe` with `settings: { mode: "sandbox", collectorOrigin }`. | `topDoc`, `parentDoc`, `cookie`, `localStorage`, `windowOpen` are all `BLOCKED`; `origin === "null"`; `breakoutFlag === "false"`. |
| **4** | **Isolated `print-html` export** | Call `export('print-html')` on `sandbox-escape-probe` and pass output to `printIsolatedHtml(..., { keepMountedForTest: true, skipPrintCall: true })`. | Print iframe has `sandbox="allow-same-origin allow-modals"` (NO `allow-scripts`), host `window.__PRINT_XSS` is falsy, and `collectorHits` stays `[]`. |
| **5** | **SHA-256 tamper rejection** | Mount a manifest whose `bundleUrl` points to `/tampered.js` (1 extra byte) while keeping the original `sha256`. | Loader rejects with a SHA-256 error **before** mounting any iframe (`iframe` count is `0`). |
| **6** | **Scoped `networkAccess`** | Mount `network-test-plugin` with `networkAccess: [allowedOrigin]` (passing `allowLocalHttpNetworkAccess: true` to **both** `new PluginBundleLoader(...)` AND `new PaneSession(...)`, in tests only) and `settings: { allowedUrl, blockedUrl: collectorOrigin + '/leak' }`. | Fetch to `allowedUrl` returns `ok:200:...`; fetch to `blockedUrl` is blocked; `collectorHits` stays `[]`. |
| **7** | **Cross-tree isolation** | Mount `sandbox-escape-probe` with `mode: "cross-tree"` on Tree A, then call `switchDataSource(treeB)`. | Both renders report `hadPreviousMarker === "false"` (iframe destroyed & recreated cleanly). |
| **8** | **Boot timeout teardown** | Mount `hang-plugin` with `bootTimeoutMs: 600`. | Mount rejects with timeout error and removes the hung iframe (`iframe` count is `0`). |

### Additional Shell-Level Checks (Non-Fixture)
- **Security approval gate & re-prompting:** Loading an uncurated manifest URL or a plugin with non-empty `networkAccess` MUST NOT create an iframe until the user clicks Approve; canceling the gate must leave any previously running visualization intact. If the plugin's `sha256` or `networkAccess` list later changes, any remembered approval MUST be invalidated and re-prompted.
- **`openPersonLink` URL & cross-person spoofing:** Calling `openPersonLink` with an unregistered URL, a `javascript:` URI, or **Person B's** legitimate URL submitted under **`personId: A`** must return `{ opened: false, reason: "rejected" }`.
- **Dev Mode URL validation & production CSP:** Calling `mountDevMode` with `https://evil.example`, `http://127.0.0.2:5174`, or `javascript:alert(1)` must reject without creating an iframe; assert that your production build's host HTML/headers enforce `frame-src 'none'` (never `devMode: true`).
- **Shared `MediaProxy` cross-tree isolation:** Verify that switching between Tree A and Tree B (even if both contain a media item with the same `mediaId`, e.g. `"M1"`) never returns Tree A's cached bytes while Tree B is active.
- **Untrusted manifest metadata rendering:** Verify that a manifest containing `<img src=x onerror=alert(1)>` in `title`/`description`/`readme` or a `data:image/svg+xml` payload in `previewImage` executes zero script in the host DOM.

---

## 4. Standalone Playwright Example Using `@oaksjs/devtools/pack`

In your own shell repository, bundle a probe plugin during `test.beforeAll` using `packPlugin` from `@oaksjs/devtools/pack` (zero external OAKS repo checkout needed):

```ts
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { packPlugin } from '@oaksjs/devtools/pack';

let fixtureServer: http.Server;
let fixtureOrigin: string;

test.beforeAll(async () => {
  // Bundle your local probe entry (which imports createPlugin from '@oaksjs/plugin')
  const packed = await packPlugin({
    entry: path.resolve('tests/fixtures/egress-probe.ts'),
    out: path.resolve('tests/fixtures/dist/egress-probe.js'),
  });
  const bundleBytes = fs.readFileSync(packed.outPath);

  fixtureServer = http.createServer((req, res) => {
    const cors = { 'Access-Control-Allow-Origin': '*' };
    if (req.url === '/egress-probe.js') {
      res.writeHead(200, { ...cors, 'Content-Type': 'text/javascript; charset=utf-8' });
      res.end(bundleBytes);
      return;
    }
    if (req.url === '/egress-probe.manifest.json') {
      res.writeHead(200, { ...cors, 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'egress-probe',
          title: 'Egress Probe',
          description: 'Tests offline CSP egress blocking.',
          author: 'Test Suite',
          protocolVersion: '1',
          bundleUrl: `${fixtureOrigin}/egress-probe.js`,
          sha256: packed.sha256,
          networkAccess: [],
          supportedFormats: ['simple'],
          capabilities: { queries: ['getAll'] },
        }),
      );
      return;
    }
    res.writeHead(404, cors);
    res.end('Not found');
  });
  await new Promise<void>((r) => fixtureServer.listen(0, '127.0.0.1', r));
  fixtureOrigin = `http://127.0.0.1:${(fixtureServer.address() as { port: number }).port}`;
});

test.afterAll(async () => {
  await new Promise((r) => fixtureServer.close(r));
});

test('my shell blocks all offline egress vectors', async ({ page }) => {
  const collectorHits: string[] = [];
  const collector = http.createServer((req, res) => {
    collectorHits.push(`${req.method} ${req.url}`);
    res.writeHead(200, { 'Access-Control-Allow-Origin': '*' });
    res.end('LEAK');
  });
  await new Promise<void>((r) => collector.listen(0, '127.0.0.1', r));
  const collectorOrigin = `http://127.0.0.1:${(collector.address() as { port: number }).port}`;

  try {
    const manifestUrl = `${fixtureOrigin}/egress-probe.manifest.json`;
    const settings = encodeURIComponent(JSON.stringify({ collectorOrigin }));
    await page.goto(`/?plugin=${encodeURIComponent(manifestUrl)}&settings=${settings}`);

    const frame = page.frameLocator('iframe[data-oaks-plugin="egress-probe"]');
    const results = JSON.parse((await frame.locator('#probe-results').textContent()) || '{}');

    expect(results.fetch).toBe('BLOCKED');
    expect(results.xhr).toBe('BLOCKED');
    expect(results.websocket).toBe('BLOCKED');
    expect(results.img).toBe('BLOCKED');
    expect(results.link).toBe('BLOCKED');
    expect(JSON.parse(results.workerFetch)).toMatchObject({
      spawned: true,
      fetch: 'BLOCKED',
      ws: 'BLOCKED',
    });

    // Mandatory server-side check covers sendBeacon & CSS background-image: url(...)
    await page.waitForTimeout(400);
    expect(collectorHits).toEqual([]);
  } finally {
    collector.close();
  }
});
```

> **Reference implementation:** The OAKS source repository maintains complete source code for all 5 probes under `fixtures/` and a cross-browser Playwright suite (Chromium, Firefox, WebKit) at `tests/security-matrix.spec.ts`.

---

## 5. Common Shell Security Pitfalls

- **Forgetting host `frame-src 'none'`:** Without a host-level `frame-src` CSP, an offline `srcdoc` iframe can navigate itself to `https://attacker.example/?leak=...` via `window.location` or `<meta http-equiv="refresh">`. Test #2 catches this immediately.
- **Adding `allow-same-origin` to the plugin iframe:** Breaks opaque-origin isolation and allows the plugin to access host DOM, cookies, and `localStorage` (and even remove its own `sandbox` attribute). Test #3 catches this.
- **Rendering `print-html` directly in the host document or with `allow-scripts`:** Enables XSS and image-beacon egress during printing. Always use `printIsolatedHtml` from `@oaksjs/shell`. Test #4 catches this.
- **Reusing an iframe across `DataSource` switches:** Allows a plugin to hold Tree A's private data in memory while Tree B is active. Always call `session.switchDataSource(...)`. Test #7 catches this.
- **Passing `allowLocalHttpNetworkAccess: true` in production:** Only enable this flag in automated local test harnesses; never in production shells.
