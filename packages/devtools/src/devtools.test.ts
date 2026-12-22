import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { normalizeRepositoryUrl, parseChangelogMarkdown } from './manifest.js';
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

  it('assembles dist/manifest.json from minimal source manifest, package.json, PLUGIN_README.md, and CHANGELOG.md without mutating source', async () => {
    const dir = makeTempDir('oaks-pack-assemble-');
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'index.ts'), 'console.log("assembled");\n');
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify(
        {
          name: 'assembled-plugin',
          version: '0.2.0',
          license: 'Apache-2.0',
          repository: { type: 'git', url: 'https://github.com/PeWu/assembled-plugin.git' },
          homepage: 'https://github.com/PeWu/assembled-plugin',
        },
        null,
        2,
      ),
    );
    fs.writeFileSync(
      path.join(dir, 'PLUGIN_README.md'),
      'Interactive chart powered by **Assembled**.\n\n- Fast\n- Offline\n',
    );
    fs.writeFileSync(
      path.join(dir, 'CHANGELOG.md'),
      `# Changelog

## [Unreleased]
- Work in progress item that should be ignored

## [0.2.0] - 2026-12-10
### Added
- Support for separate manifest assembly
  spanning two lines
- Vector PDF export

## [v0.1.0](https://github.com/PeWu/assembled-plugin/releases/tag/v0.1.0) (2026-12-09)
* Initial release

[0.2.0]: https://github.com/PeWu/assembled-plugin/compare/v0.1.0...v0.2.0
`,
    );

    const sourceManifestText =
      JSON.stringify(
        {
          id: 'assembled-plugin',
          title: 'Assembled Plugin',
          description: 'Built from pieces.',
          author: 'Przemek Wiech',
          protocolVersion: '1',
          networkAccess: [],
          supportedFormats: ['simple'],
          capabilities: { queries: ['getAll'] },
        },
        null,
        2,
      ) + '\n';
    fs.writeFileSync(path.join(dir, 'manifest.json'), sourceManifestText);

    const packed = await packPlugin({
      cwd: dir,
      out: 'dist/plugin.js',
      manifest: 'manifest.json',
      manifestOut: 'dist/manifest.json',
    });

    // Source manifest.json must remain untouched
    expect(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).toBe(sourceManifestText);
    expect(packed.manifestOutPath).toBe(path.join(dir, 'dist', 'manifest.json'));

    const emitted = JSON.parse(
      fs.readFileSync(path.join(dir, 'dist', 'manifest.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(emitted.version).toBe('0.2.0');
    expect(emitted.releaseDate).toBe('2026-12-10');
    expect(emitted.license).toBe('Apache-2.0');
    expect(emitted.repositoryUrl).toBe('https://github.com/PeWu/assembled-plugin');
    expect(emitted.homepageUrl).toBe('https://github.com/PeWu/assembled-plugin');
    expect(emitted.readme).toBe('Interactive chart powered by **Assembled**.\n\n- Fast\n- Offline');
    expect(emitted.changelog).toEqual([
      {
        version: '0.2.0',
        date: '2026-12-10',
        changes: ['Support for separate manifest assembly spanning two lines', 'Vector PDF export'],
      },
      {
        version: '0.1.0',
        date: '2026-12-09',
        changes: ['Initial release'],
      },
    ]);
    expect(emitted.bundleUrl).toBe('./plugin.js');
    expect(emitted.sha256).toBe(packed.sha256);

    // `oaks validate --manifest dist/manifest.json` resolves `./plugin.js` next to `dist/manifest.json`
    const validatedLocal = await validateBundleManifest({
      cwd: dir,
      manifest: 'dist/manifest.json',
    });
    expect(validatedLocal.sha256).toBe(packed.sha256);

    // Release build with explicit remote --bundle-url and explicit --readme override
    fs.writeFileSync(path.join(dir, 'CUSTOM_README.md'), 'Custom release readme.');
    const releasePacked = await packPlugin({
      cwd: dir,
      out: 'dist/plugin.js',
      manifest: 'manifest.json',
      manifestOut: 'dist/manifest.json',
      bundleUrl: 'https://pewu.github.io/assembled-plugin/v0.2.0/plugin.js',
      readme: 'CUSTOM_README.md',
    });
    expect(releasePacked.manifest?.bundleUrl).toBe(
      'https://pewu.github.io/assembled-plugin/v0.2.0/plugin.js',
    );
    expect(releasePacked.manifest?.readme).toBe('Custom release readme.');

    const validatedRemote = await validateBundleManifest({
      cwd: dir,
      manifest: 'dist/manifest.json',
      bundle: 'dist/plugin.js',
    });
    expect(validatedRemote.sha256).toBe(releasePacked.sha256);

    // Reject contradictory --manifest-out + --update-manifest
    await expect(
      packPlugin({
        cwd: dir,
        manifest: 'manifest.json',
        manifestOut: 'dist/manifest.json',
        updateManifest: true,
      }),
    ).rejects.toThrow(/Cannot combine --manifest-out with --update-manifest/);
  });

  it('parses changelog truncation warnings and normalizes package repository URLs', () => {
    const manySections = Array.from(
      { length: 32 },
      (_, i) =>
        `## [0.${32 - i}.0] - 2026-01-${String((i % 28) + 1).padStart(2, '0')}\n- Change ${i}\n`,
    ).join('\n');
    const parsed = parseChangelogMarkdown(manySections);
    expect(parsed.entries).toHaveLength(30);
    expect(parsed.warnings).toHaveLength(1);
    expect(parsed.warnings[0]).toMatch(/truncated to newest 30/i);

    expect(
      normalizeRepositoryUrl({ type: 'git', url: 'git+https://github.com/PeWu/topola-oaks.git' }),
    ).toBe('https://github.com/PeWu/topola-oaks');
    expect(normalizeRepositoryUrl('github:PeWu/topola-oaks')).toBe(
      'https://github.com/PeWu/topola-oaks',
    );
    expect(normalizeRepositoryUrl('git@github.com:PeWu/topola-oaks.git')).toBe(
      'https://github.com/PeWu/topola-oaks',
    );
    expect(normalizeRepositoryUrl('http://insecure.example/repo')).toBeUndefined();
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

  it('assembles minimal source-only manifest.json with package.json, PLUGIN_README.md, and CHANGELOG.md in oaks dev', async () => {
    const pluginDir = makeTempDir('oaks-dev-assemble-');
    const uiDir = makeTempDir('oaks-dev-ui-');
    fs.writeFileSync(path.join(uiDir, 'index.html'), '<!doctype html><html><body>OK</body></html>');
    fs.mkdirSync(path.join(pluginDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'src', 'index.ts'), 'console.log("dev-assembled");\n');
    fs.writeFileSync(
      path.join(pluginDir, 'package.json'),
      JSON.stringify({ name: 'dev-assembled', version: '0.1.0', license: 'Apache-2.0' }, null, 2),
    );
    fs.writeFileSync(path.join(pluginDir, 'PLUGIN_README.md'), 'Dev assembled readme.');
    fs.writeFileSync(
      path.join(pluginDir, 'CHANGELOG.md'),
      '## [0.1.0] - 2026-12-09\n- Initial dev release\n',
    );
    const minimalSource = JSON.stringify(
      {
        id: 'dev-assembled',
        title: 'Dev Assembled',
        description: 'Minimal manifest without sha256 or bundleUrl.',
        author: 'Test',
        protocolVersion: '1',
        networkAccess: [],
        supportedFormats: ['simple'],
        capabilities: { queries: ['getPeople'] },
      },
      null,
      2,
    );
    fs.writeFileSync(path.join(pluginDir, 'manifest.json'), minimalSource);

    const server = await startDevServer({ pluginDir, uiDir, port: 0, watch: true });
    try {
      expect(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8')).toBe(minimalSource);
      const res = await fetch(`${server.url}__oaks_dev/manifest.json`);
      expect(res.status).toBe(200);
      const manifest = (await res.json()) as {
        version?: string;
        releaseDate?: string;
        readme?: string;
        changelog?: Array<{ version: string; date?: string; changes: string[] }>;
        bundleUrl: string;
        sha256: string;
      };
      expect(manifest.version).toBe('0.1.0');
      expect(manifest.releaseDate).toBe('2026-12-09');
      expect(manifest.readme).toBe('Dev assembled readme.');
      expect(manifest.changelog).toEqual([
        { version: '0.1.0', date: '2026-12-09', changes: ['Initial dev release'] },
      ]);
      expect(manifest.bundleUrl).toBe('/__oaks_dev/bundle.js');
      expect(manifest.sha256).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      await server.close();
    }
  });

  it('auto-discovers localized PLUGIN_README.<locale>.md files without overwriting inline locale readmes', async () => {
    const dir = makeTempDir('oaks-localized-readme-');
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'src', 'index.ts'),
      'export default { mount() {}, unmount() {} };\n',
    );
    fs.writeFileSync(path.join(dir, 'PLUGIN_README.md'), 'Default English README.\n');
    fs.writeFileSync(path.join(dir, 'PLUGIN_README.pl.md'), 'Polski opis wtyczki.\n');
    fs.writeFileSync(path.join(dir, 'PLUGIN_README.pt-BR.md'), 'Descrição em português.\n');
    fs.writeFileSync(path.join(dir, 'PLUGIN_README.de.md'), 'Should not overwrite inline.\n');
    fs.writeFileSync(
      path.join(dir, 'manifest.json'),
      JSON.stringify(
        {
          id: 'localized-plugin',
          title: 'Localized Plugin',
          description: 'Default description.',
          author: 'Test',
          protocolVersion: '1',
          networkAccess: [],
          supportedFormats: ['simple'],
          capabilities: { queries: ['getPeople'] },
          locales: {
            pl: { title: 'Wtyczka lokalna' },
            de: { readme: 'Inline German README.' },
          },
        },
        null,
        2,
      ) + '\n',
    );

    const packed = await packPlugin({
      cwd: dir,
      out: 'dist/plugin.js',
      manifest: 'manifest.json',
      manifestOut: 'dist/manifest.json',
    });

    expect(packed.manifest?.readme).toBe('Default English README.');
    expect(packed.manifest?.locales).toEqual({
      pl: {
        title: 'Wtyczka lokalna',
        readme: 'Polski opis wtyczki.',
      },
      'pt-BR': {
        readme: 'Descrição em português.',
      },
      de: {
        readme: 'Inline German README.',
      },
    });
  });

  it('validates minimal source manifests and emits UX/i18n/CSP parity warnings', async () => {
    const dir = makeTempDir('oaks-validate-source-');
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'src', 'index.ts'),
      `console.log(fetch('blob:https://example.test/123'));\n`,
    );
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'src-plugin', version: '0.1.0', license: 'MIT' }),
    );
    fs.writeFileSync(path.join(dir, 'PLUGIN_README.md'), 'Base English README.\n');
    fs.writeFileSync(
      path.join(dir, 'CHANGELOG.md'),
      `## [0.1.0] - 2026-12-21\n- Bullet with literal \\n escape\n`,
    );
    const overLong = parseChangelogMarkdown(
      `## [0.1.0] - 2026-12-21\n- Short item\n- ${'x'.repeat(310)}\n`,
    );
    expect(overLong.warnings.some((w) => /line 3.*310 characters/.test(w))).toBe(true);
    fs.writeFileSync(
      path.join(dir, 'manifest.json'),
      JSON.stringify(
        {
          id: 'src-validate-plugin',
          title: 'Source Validate Plugin',
          description: 'Tests source manifest validation and warnings.',
          author: 'Test',
          protocolVersion: '1',
          networkAccess: [],
          supportedFormats: ['simple'],
          capabilities: { queries: ['getAll'] },
          locales: {
            pl: { title: 'Polska wtyczka' },
          },
        },
        null,
        2,
      ),
    );

    const packed = await packPlugin({
      cwd: dir,
      out: 'dist/plugin.js',
      manifest: 'manifest.json',
      manifestOut: 'dist/manifest.json',
    });
    expect(packed.warnings.some((w) => /fetch\('blob:/i.test(w))).toBe(true);
    expect(packed.warnings.some((w) => /PLUGIN_README\.pl\.md/.test(w))).toBe(true);
    expect(packed.warnings.some((w) => /literal "\\n"/.test(w))).toBe(true);

    // validateBundleManifest works directly on the minimal source manifest (no sha256/bundleUrl)
    const validated = await validateBundleManifest({
      cwd: dir,
      manifest: 'manifest.json',
      bundle: 'dist/plugin.js',
    });
    expect(validated.sha256).toBe(packed.sha256);
    expect(validated.warnings.some((w) => /PLUGIN_README\.pl\.md/.test(w))).toBe(true);
  });
});

describe('artifact verification', () => {
  const source = {
    id: 'test-artifact',
    title: 'Artifact',
    description: 'Artifact check',
    author: 'Test',
    protocolVersion: '1',
    networkAccess: [],
    supportedFormats: ['simple'],
    capabilities: { queries: ['getPeople'] },
  };
  it('requires raw URL and digest, compares bytes, and allows deliberate hosted overrides', async () => {
    const cwd = makeTempDir('artifact-');
    const write = (value: unknown) =>
      fs.writeFileSync(path.join(cwd, 'manifest.json'), JSON.stringify(value));
    const bundle = 'local.js';
    fs.writeFileSync(path.join(cwd, bundle), 'console.log(1);');
    write(source);
    const { digest, sha256 } = await validateBundleManifest({ cwd, bundle });
    expect(digest).toBe('inferred');
    const verify = () => validateBundleManifest({ cwd, bundle, mode: 'artifact' });
    write({ ...source, sha256 });
    await expect(verify()).rejects.toThrow(/bundleUrl/);
    const bundleUrl = 'https://example.org/remote.js';
    write({ ...source, bundleUrl });
    await expect(verify()).rejects.toThrow(/sha256/i);
    write({ ...source, bundleUrl, sha256: '0'.repeat(64) });
    await expect(verify()).rejects.toThrow(/mismatch/);
    write({ ...source, bundleUrl, sha256 });
    await expect(verify()).resolves.toMatchObject({ sha256, digest: 'compared' });
    const packed = await packPlugin({
      cwd,
      hashOnly: true,
      out: bundle,
      manifestOut: 'nested/manifest.json',
    });
    expect(packed.manifest?.bundleUrl).toBe(bundleUrl);
  });

  it.each(['manifest.json', 'dist/manifest.json', 'release/nested/manifest.json'])(
    'rebases a complete source when emitting %s',
    async (manifestOut) => {
      const cwd = makeTempDir('rebase-');
      fs.mkdirSync(path.join(cwd, 'dist'));
      fs.writeFileSync(path.join(cwd, 'dist/plugin.js'), 'console.log(1);');
      fs.writeFileSync(
        path.join(cwd, 'manifest.json'),
        JSON.stringify({ ...source, bundleUrl: './dist/plugin.js', sha256: '0'.repeat(64) }),
      );
      const result = await packPlugin({ cwd, hashOnly: true, manifestOut });
      expect(
        new URL(result.manifest!.bundleUrl, new URL(manifestOut, 'https://example.org/')).href,
      ).toBe('https://example.org/dist/plugin.js');
      await expect(
        validateBundleManifest({ cwd, manifest: manifestOut, mode: 'registry' }),
      ).resolves.toMatchObject({ sha256: result.sha256 });
    },
  );
});
