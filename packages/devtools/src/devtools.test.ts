import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createBuiltInDataSources, FaultInjectingLazyDataSource } from './mock-datasources.js';
import { packPlugin, validateBundleManifest } from './pack.js';
import { startDevServer } from './server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pluginPkgDir = path.resolve(__dirname, '../../plugin');

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('@oaksjs/devtools packPlugin & validateBundleManifest', () => {
  it('auto-detects entry, preserves legal comments, supports asset loaders & JSX, and stamps manifest sha256', async () => {
    const dir = makeTempDir('oaks-pack-test-');
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'node_modules', '@oaksjs'), { recursive: true });
    fs.symlinkSync(pluginPkgDir, path.join(dir, 'node_modules', '@oaksjs', 'plugin'));
    fs.writeFileSync(path.join(dir, 'src', 'style.css'), '.card { color: red; }\n');
    fs.writeFileSync(
      path.join(dir, 'src', 'font.woff2'),
      Buffer.from([0x77, 0x4f, 0x46, 0x32, 0x00, 0xff]),
    );
    fs.writeFileSync(
      path.join(dir, 'src', 'index.tsx'),
      `/*! Copyright (c) 2026 Upstream Author (MIT) */
import type {} from '@oaksjs/plugin/assets';
import css from './style.css';
import fontUrl from './font.woff2';
export const info = { css, fontUrl };
console.log(info.css.length, info.fontUrl.startsWith('data:'));
`,
    );
    fs.writeFileSync(
      path.join(dir, 'manifest.json'),
      JSON.stringify(
        {
          id: 'test-pack-plugin',
          title: 'Test Pack Plugin',
          description: 'Verifies oaks-pack features.',
          author: 'Test',
          protocolVersion: '1',
          bundleUrl: './dist/plugin.js',
          sha256: '0'.repeat(64),
          networkAccess: [],
          supportedFormats: ['simple'],
          capabilities: { queries: ['getPeople'] },
        },
        null,
        2,
      ),
    );

    const packed = await packPlugin({
      cwd: dir,
      updateManifest: true,
      jsx: 'automatic',
    });

    expect(packed.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(packed.exceedsBudget).toBe(false);
    expect(packed.manifest?.id).toBe('test-pack-plugin');

    const bundleText = fs.readFileSync(packed.outPath, 'utf8');
    expect(bundleText).toContain('Copyright (c) 2026 Upstream Author (MIT)');
    expect(bundleText).toContain('data:font/woff2;base64');

    const validated = await validateBundleManifest({ cwd: dir });
    expect(validated.sha256).toBe(packed.sha256);
  });
});

describe('@oaksjs/devtools mock data sources', () => {
  it('provides native WikiTree mock and simulates lazy bounded getAll, AbortSignal cancellation, and fault injection', async () => {
    const { rich, wikitree, single, empty } = createBuiltInDataSources();
    expect(await single.getDefaultRootPersonId()).toBe('I1');
    expect(await empty.getDefaultRootPersonId()).toBeNull();

    // Native WikiTree mock
    expect(wikitree.nativeFormat).toBe('wikitree');
    const wtAll = await wikitree.getAll();
    expect(wtAll.format).toBe('wikitree');
    expect(wtAll.data.people.length).toBeGreaterThanOrEqual(5);
    expect(await wikitree.getMedia('wt:Windsor-1')).not.toBeNull();

    const lazy = new FaultInjectingLazyDataSource(rich, {
      delayMs: 50,
      faultMode: 'none',
      lazyAllGenerations: 1,
    });
    expect(lazy.getSourceInfo().isEager).toBe(false);
    expect(lazy.getSourceInfo().personCount).toBeUndefined();

    const bounded = await lazy.getAll({ rootPersonId: 'I1' });
    expect(bounded.complete).toBe(false);
    expect(bounded.scope?.truncated).toBe(true);

    // AbortSignal cancellation
    lazy.delayMs = 500;
    const ac = new AbortController();
    const pending = lazy.getAncestors({ personId: 'I1', generations: 2 }, { signal: ac.signal });
    ac.abort();
    await expect(pending).rejects.toThrow(/Aborted/);

    // Fault injection
    lazy.delayMs = 0;
    lazy.faultMode = 'rate-limit';
    await expect(lazy.getAncestors({ personId: 'I1', generations: 1 })).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });
  });
});

describe('@oaksjs/devtools Dev Shell server', () => {
  it('enforces strict CSP per mode, in-memory watch builds without touching manifest.json, and security guards', async () => {
    const pluginDir = makeTempDir('oaks-dev-srv-');
    const outsideDir = makeTempDir('oaks-dev-outside-');
    const uiDir = makeTempDir('oaks-dev-ui-');
    fs.writeFileSync(path.join(uiDir, 'index.html'), '<!doctype html><html><body>OK</body></html>');
    fs.mkdirSync(path.join(pluginDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'src', 'index.ts'), 'console.log("dev-bundle");\n');
    fs.writeFileSync(path.join(pluginDir, '.env'), 'SECRET=1\n');
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'TOP_SECRET\n');
    fs.symlinkSync(path.join(outsideDir, 'secret.txt'), path.join(pluginDir, 'escape-link.txt'));

    const originalManifest = JSON.stringify(
      {
        id: 'demo-plugin',
        title: 'Demo',
        description: 'Demo plugin',
        author: 'Test',
        protocolVersion: '1',
        bundleUrl: 'https://cdn.example.com/demo/plugin.js',
        sha256: 'a'.repeat(64),
        networkAccess: [],
        supportedFormats: ['simple'],
        capabilities: { queries: ['getPeople'] },
      },
      null,
      2,
    );
    fs.writeFileSync(path.join(pluginDir, 'manifest.json'), originalManifest);

    const server = await startDevServer({
      pluginDir,
      uiDir,
      port: 0,
      watch: true,
    });

    try {
      expect(server.host).toBe('127.0.0.1');

      // Watch mode must NOT mutate manifest.json on disk
      expect(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8')).toBe(originalManifest);

      // Sandbox mode `/` serves strict frame-src 'none'; `?mode=dev` relaxes for localhost HMR
      const uiRes = await fetch(server.url);
      expect(uiRes.status).toBe(200);
      expect(uiRes.headers.get('content-security-policy')).toBe("frame-src 'none';");

      const hmrRes = await fetch(`${server.url}?mode=dev`);
      expect(hmrRes.status).toBe(200);
      expect(hmrRes.headers.get('content-security-policy')).toContain('http://localhost:*');

      // In-memory manifest & bundle work even though disk manifest had a remote CDN bundleUrl
      const cfgRes = await fetch(`${server.url}__oaks_dev/config.json`);
      const cfg = (await cfgRes.json()) as {
        manifestUrl: string | null;
        allowLocalHttp: boolean;
        devToken: string;
      };
      expect(cfg.manifestUrl).toBe('/__oaks_dev/manifest.json');
      expect(cfg.allowLocalHttp).toBe(false);

      const devManifestRes = await fetch(`${server.url}__oaks_dev/manifest.json`);
      expect(devManifestRes.status).toBe(200);
      const devManifest = (await devManifestRes.json()) as { bundleUrl: string; sha256: string };
      expect(devManifest.bundleUrl).toBe('/__oaks_dev/bundle.js');
      expect(devManifest.sha256).not.toBe('a'.repeat(64));

      // No wildcard CORS on /__plugin/*
      const pluginRes = await fetch(`${server.url}__plugin/manifest.json`);
      expect(pluginRes.status).toBe(200);
      expect(pluginRes.headers.get('access-control-allow-origin')).toBeNull();

      // Blocks dotfiles (.env) and symlinks escaping pluginDir
      expect((await fetch(`${server.url}__plugin/.env`)).status).toBe(403);
      expect((await fetch(`${server.url}__plugin/escape-link.txt`)).status).toBe(403);

      // Blocks CSRF on POST /__oaks_dev/rebuild without valid devToken
      const noTokenRes = await fetch(`${server.url}__oaks_dev/rebuild`, { method: 'POST' });
      expect(noTokenRes.status).toBe(403);

      const withTokenRes = await fetch(`${server.url}__oaks_dev/rebuild`, {
        method: 'POST',
        headers: { 'X-Oaks-Dev-Token': cfg.devToken },
      });
      expect(withTokenRes.status).toBe(200);

      // Blocks DNS rebinding (invalid Host header) and raw encoded traversal
      const rebindStatus = await new Promise<number>((resolve, reject) => {
        const req = http.get(
          {
            hostname: '127.0.0.1',
            port: server.port,
            path: '/__oaks_dev/config.json',
            headers: { Host: 'evil.example:4173' },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on('error', reject);
      });
      expect(rebindStatus).toBe(403);

      const traversalStatus = await new Promise<number>((resolve, reject) => {
        const req = http.get(
          {
            hostname: '127.0.0.1',
            port: server.port,
            path: '/__plugin/%2e%2e%2f%2e%2e%2fetc/passwd',
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on('error', reject);
      });
      expect(traversalStatus).toBe(403);
    } finally {
      await server.close();
    }
  });
});
