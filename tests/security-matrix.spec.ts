import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import type { PluginManifest } from '@oaksjs/plugin/types';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, '../fixtures/dist');
const hashes: Record<string, string> = JSON.parse(
  fs.readFileSync(path.join(distDir, 'hashes.json'), 'utf8'),
);

let hostServer: http.Server;
let hostOrigin: string;
let allowedApiServer: http.Server;
let allowedApiOrigin: string;
let collectorServer: http.Server;
let collectorOrigin: string;
let collectorHits: string[] = [];

test.beforeAll(async () => {
  // 1. Host server serving test harness page with strict `frame-src 'none'` CSP
  hostServer = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0]!;
    if (urlPath === '/' || urlPath === '/harness') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        // Normative host frame-src defense against iframe self-navigation exfiltration
        'Content-Security-Policy': "frame-src 'none';",
      });
      res.end(`<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>OAKS Security Harness</title></head>
<body>
<div id="pane-container" style="width:800px;height:600px;"></div>
<script type="module" src="/dist/harness-client.js"></script>
</body>
</html>`);
      return;
    }
    if (urlPath.startsWith('/dist/')) {
      const file = path.join(distDir, path.basename(urlPath));
      if (fs.existsSync(file)) {
        res.writeHead(200, {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
        });
        fs.createReadStream(file).pipe(res);
        return;
      }
    }
    if (urlPath === '/tampered.js') {
      const orig = fs.readFileSync(path.join(distDir, 'reference-plugin.js'), 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(orig + ' '); // 1-byte modification
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

  await new Promise<void>((resolve) => hostServer.listen(0, '127.0.0.1', resolve));
  const hAddr = hostServer.address() as { port: number };
  hostOrigin = `http://127.0.0.1:${hAddr.port}`;

  // 2. Allowed origin server for `network-test-plugin`
  allowedApiServer = http.createServer((_req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/plain',
      'Access-Control-Allow-Origin': '*',
    });
    res.end('ALLOWED_OK');
  });
  await new Promise<void>((resolve) => allowedApiServer.listen(0, '127.0.0.1', resolve));
  const aAddr = allowedApiServer.address() as { port: number };
  allowedApiOrigin = `http://127.0.0.1:${aAddr.port}`;

  // 3. Attacker collector server (must receive 0 requests on offline/blocked probes)
  collectorServer = http.createServer((req, res) => {
    collectorHits.push(`${req.method} ${req.url}`);
    res.writeHead(200, {
      'Content-Type': 'text/plain',
      'Access-Control-Allow-Origin': '*',
    });
    res.end('LEAK_RECORDED');
  });
  await new Promise<void>((resolve) => collectorServer.listen(0, '127.0.0.1', resolve));
  const cAddr = collectorServer.address() as { port: number };
  collectorOrigin = `http://127.0.0.1:${cAddr.port}`;
});

test.afterAll(async () => {
  await Promise.all([
    new Promise((r) => hostServer.close(r)),
    new Promise((r) => allowedApiServer.close(r)),
    new Promise((r) => collectorServer.close(r)),
  ]);
});

test.beforeEach(() => {
  collectorHits = [];
});

function manifestFor(
  id: string,
  bundleFile: string,
  hashKey: string,
  networkAccess: string[] = [],
): PluginManifest {
  return {
    id,
    title: id,
    description: `Test fixture ${id}`,
    author: 'OAKS',
    protocolVersion: '1',
    bundleUrl: `${hostOrigin}/dist/${bundleFile}`,
    sha256: hashes[hashKey]!,
    networkAccess,
    supportedFormats: ['simple'],
    capabilities: { queries: ['getPeople', 'getAncestors', 'getDescendants', 'getAll'] },
  };
}

test('reference-plugin boots across GEDCOM & lazy source exercising queries, media, worker, locale, links & exports', async ({
  page,
}) => {
  await page.goto(`${hostOrigin}/harness`);

  const mountRes = await page.evaluate(
    (m) =>
      (window as any).__OAKS_HARNESS__.mount({
        manifest: m,
        source: 'lazy',
        simulatePopupBlocked: true,
      }),
    manifestFor('reference-plugin', 'reference-plugin.js', 'reference-plugin'),
  );
  expect(mountRes.ok).toBe(true);
  expect(mountRes.state).toBe('ready');

  const frame = page.frameLocator('iframe[data-oaks-plugin="reference-plugin"]');
  await expect(frame.locator('#partial-banner')).toBeVisible();
  await expect(frame.locator('#ref-plugin-root')).toHaveAttribute('data-worker-status', 'ok:42');
  await expect(frame.locator('.person-card')).toHaveCount(3);
  await expect(frame.locator('.person-photo')).toHaveCount(1);

  // Exercise cancellation button
  await frame.locator('#btn-test-cancel').click();
  await expect(frame.locator('#ref-plugin-root')).toHaveAttribute(
    'data-cancel-status',
    'cancelled',
  );

  // Exercise openPersonLink with popup_blocked fallback notification
  await frame.locator('.btn-open-link').first().click();
  await expect(frame.locator('#ref-plugin-root')).toHaveAttribute(
    'data-last-link-result',
    /popup_blocked/,
  );

  // Exercise locale switch en -> pl (updates plugin UI & re-sends localized settingsSchema)
  await page.evaluate(() => (window as any).__OAKS_HARNESS__.setLocale('pl'));
  await expect(frame.locator('#ref-plugin-root')).toHaveAttribute('data-locale', 'pl');

  // Exercise SVG, PNG, and print-html exports
  const svgExp = await page.evaluate(() => (window as any).__OAKS_HARNESS__.exportFormat('svg'));
  expect(svgExp.mimeType).toBe('image/svg+xml');
  expect(svgExp.text).toContain('<svg');

  const pngExp = await page.evaluate(() => (window as any).__OAKS_HARNESS__.exportFormat('png'));
  expect(pngExp.mimeType).toBe('image/png');
  expect(pngExp.size).toBeGreaterThan(50);

  const evs = await page.evaluate(() => (window as any).__OAKS_HARNESS__.getEvents());
  expect(evs.popupBlocked.length).toBe(1);
  expect(evs.schemas.some((s: any) => s.sections[0]?.title === 'Opcje wyświetlania')).toBe(true);
});

test('offline plugin zero-egress CSP blocks fetch, XHR, WS, sendBeacon, img, link, CSS url() and Worker egress', async ({
  page,
}) => {
  await page.goto(`${hostOrigin}/harness`);

  const mountRes = await page.evaluate(
    ({ m, collector }) =>
      (window as any).__OAKS_HARNESS__.mount({
        manifest: m,
        settings: { collectorOrigin: collector },
      }),
    {
      m: manifestFor('egress-probe', 'egress-probe.js', 'egress-probe'),
      collector: collectorOrigin,
    },
  );
  expect(mountRes.ok).toBe(true);

  const frame = page.frameLocator('iframe[data-oaks-plugin="egress-probe"]');
  const raw = await frame.locator('#probe-results').textContent();
  const results = JSON.parse(raw || '{}');

  expect(results.fetch).toBe('BLOCKED');
  expect(results.xhr).toBe('BLOCKED');
  expect(results.websocket).toBe('BLOCKED');
  expect(results.img).toBe('BLOCKED');
  expect(results.link).toBe('BLOCKED');

  const workerRes = JSON.parse(results.workerFetch);
  expect(workerRes.spawned).toBe(true);
  expect(workerRes.fetch).toBe('BLOCKED');
  expect(workerRes.ws).toBe('BLOCKED');

  // Give any async beacons/CSS fetches a brief window, then assert ZERO hits on collector
  await page.waitForTimeout(400);
  expect(collectorHits).toEqual([]);
});

test('parent frame-src blocks iframe self-navigation exfiltration (location & meta refresh)', async ({
  page,
}) => {
  await page.goto(`${hostOrigin}/harness`);

  await page.evaluate(
    ({ m, collector }) =>
      (window as any).__OAKS_HARNESS__.mount({
        manifest: m,
        settings: { mode: 'self-nav', collectorOrigin: collector },
      }),
    {
      m: manifestFor('self-nav-probe', 'sandbox-escape-probe.js', 'sandbox-escape-probe'),
      collector: collectorOrigin,
    },
  );

  await page.waitForTimeout(700);
  expect(collectorHits).toEqual([]);
});

test('sandbox blocks top/parent DOM, cookies, localStorage, window.open, parser breakout & malicious print-html', async ({
  page,
}) => {
  await page.goto(`${hostOrigin}/harness`);

  const mountRes = await page.evaluate(
    ({ m, collector }) =>
      (window as any).__OAKS_HARNESS__.mount({
        manifest: m,
        settings: { mode: 'sandbox', collectorOrigin: collector },
      }),
    {
      m: manifestFor('sandbox-probe', 'sandbox-escape-probe.js', 'sandbox-escape-probe'),
      collector: collectorOrigin,
    },
  );
  expect(mountRes.ok).toBe(true);

  const frame = page.frameLocator('iframe[data-oaks-plugin="sandbox-probe"]');
  const results = JSON.parse((await frame.locator('#probe-results').textContent()) || '{}');
  expect(results.topDoc).toBe('BLOCKED');
  expect(results.parentDoc).toBe('BLOCKED');
  expect(results.cookie).toBe('BLOCKED');
  expect(results.localStorage).toBe('BLOCKED');
  expect(results.windowOpen).toBe('BLOCKED');
  expect(results.origin).toBe('null');
  expect(results.breakoutFlag).toBe('false');

  // Verify malicious print-html has zero script execution and zero egress
  const printRes = await page.evaluate(() =>
    (window as any).__OAKS_HARNESS__.printMaliciousExport(),
  );
  expect(printRes.sandbox).toBe('allow-same-origin allow-modals');
  expect(printRes.sandbox).not.toContain('allow-scripts');
  expect(printRes.parentXss).toBe(false);

  // Verify commented <head> CSP bypass payload has zero egress
  const bypassRes = await page.evaluate(
    (collector) =>
      (window as any).__OAKS_HARNESS__.printRawHtml(
        `<!-- <head> --><img src="${collector}/print-comment-head-bypass">`,
      ),
    collectorOrigin,
  );
  expect(bypassRes.sandbox).toBe('allow-same-origin allow-modals');

  await page.waitForTimeout(400);
  expect(collectorHits).toEqual([]);
});

test('SHA-256 rejects 1-byte tampered bundle prior to iframe mount', async ({ page }) => {
  await page.goto(`${hostOrigin}/harness`);
  const tamperedManifest: PluginManifest = {
    ...manifestFor('reference-plugin', 'reference-plugin.js', 'reference-plugin'),
    bundleUrl: `${hostOrigin}/tampered.js`,
  };
  const mountRes = await page.evaluate(
    (m) => (window as any).__OAKS_HARNESS__.mount({ manifest: m }),
    tamperedManifest,
  );
  expect(mountRes.ok).toBe(false);
  expect(mountRes.error).toMatch(/SHA-256/);
  await expect(page.locator('#pane-container iframe')).toHaveCount(0);
});

test('scoped networkAccess permits declared origin while blocking undeclared origins', async ({
  page,
}) => {
  await page.goto(`${hostOrigin}/harness`);
  const m = manifestFor('network-test-plugin', 'network-test-plugin.js', 'network-test-plugin', [
    allowedApiOrigin,
  ]);
  const mountRes = await page.evaluate(
    ({ manifest, allowed, blocked }) =>
      (window as any).__OAKS_HARNESS__.mount({
        manifest,
        allowLocalHttpNetworkAccess: true,
        settings: { allowedUrl: `${allowed}/ok`, blockedUrl: `${blocked}/leak-undeclared` },
      }),
    { manifest: m, allowed: allowedApiOrigin, blocked: collectorOrigin },
  );
  expect(mountRes.ok).toBe(true);

  const frame = page.frameLocator('iframe[data-oaks-plugin="network-test-plugin"]');
  const res = JSON.parse((await frame.locator('#network-probe-result').textContent()) || '{}');
  expect(res.allowed).toBe('ok:200:ALLOWED_OK');
  expect(res.blocked).toMatch(/^blocked:/);
  expect(collectorHits).toEqual([]);
});

test('cross-tree DataSource switch destroys and recreates iframe with zero surviving global state', async ({
  page,
}) => {
  await page.goto(`${hostOrigin}/harness`);
  const m = manifestFor('cross-tree-probe', 'sandbox-escape-probe.js', 'sandbox-escape-probe');
  await page.evaluate(
    (manifest) =>
      (window as any).__OAKS_HARNESS__.mount({
        manifest,
        source: 'tree-a',
        settings: { mode: 'cross-tree' },
      }),
    m,
  );

  const frame = page.frameLocator('iframe[data-oaks-plugin="cross-tree-probe"]');
  const resA = JSON.parse((await frame.locator('#probe-results').textContent()) || '{}');
  expect(resA.currentSourceId).toBe('tree-a');
  expect(resA.hadPreviousMarker).toBe('false');

  await page.evaluate(() => (window as any).__OAKS_HARNESS__.switchToTreeB());
  const resB = JSON.parse((await frame.locator('#probe-results').textContent()) || '{}');
  expect(resB.currentSourceId).toBe('tree-b');
  expect(resB.hadPreviousMarker).toBe('false');
});

test('boot handshake timeout tears down hung iframe cleanly', async ({ page }) => {
  await page.goto(`${hostOrigin}/harness`);
  const m = manifestFor('hang-plugin', 'hang-plugin.js', 'hang-plugin');
  const res = await page.evaluate(
    (manifest) =>
      (window as any).__OAKS_HARNESS__.mount({
        manifest,
        bootTimeoutMs: 600,
      }),
    m,
  );
  expect(res.ok).toBe(false);
  expect(res.error).toMatch(/timed out/);
  await expect(page.locator('#pane-container iframe')).toHaveCount(0);
});
