// Run after pnpm build. No workspace symlinks or TS path aliases in the consumer.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  copyFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const cwd = mkdtempSync(join(tmpdir(), 'oaks-consumer-'));
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const run = (command, args) =>
  execFileSync(command, args, { cwd, stdio: 'inherit', timeout: 120000 });
try {
  assert.equal(
    fileURLToPath(import.meta.resolve('@oaksjs/devtools')),
    realpathSync('packages/devtools/dist/index.js'),
  );
  const tarballs = [];
  const versions = new Map();
  for (const pkg of ['plugin', 'shell', 'datasource', 'devtools']) {
    const dir = resolve('packages', pkg);
    const { name, version } = json(join(dir, 'package.json'));
    versions.set(name, version);
    const [{ filename }] = JSON.parse(
      execFileSync('npm', ['pack', dir, '--json', '--ignore-scripts'], { cwd, encoding: 'utf8' }),
    );
    tarballs.push(join(cwd, filename));
  }
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  run('npm', ['install', '--no-audit', '--no-fund', ...tarballs]);
  const installed = json(join(cwd, 'package-lock.json')).packages;
  for (const [name, version] of versions) {
    const copies = Object.keys(installed).filter((key) => key.endsWith(`node_modules/${name}`));
    assert.deepEqual(copies, [`node_modules/${name}`]);
    const entry = installed[copies[0]];
    assert.equal(entry.version, version);
    assert.match(entry.resolved, /^file:/);
  }
  writeFileSync(join(cwd, 'style.css'), 'body { color: black; }');
  writeFileSync(
    join(cwd, 'index.ts'),
    `
    /// <reference types="@oaksjs/plugin/assets" />
    import css from './style.css';
    import { createPlugin } from '@oaksjs/plugin';
    const style: string = css;
    createPlugin<'simple'>({onInit() {
      document.body.textContent = style;
      return { settingsSchema: {sections: []}, supportedExports: [] };
    }});
  `,
  );
  writeFileSync(
    join(cwd, 'consumer.ts'),
    `
    import type { PluginManifest } from '@oaksjs/plugin/types';
    import { validatePluginManifest } from '@oaksjs/plugin/manifest';
    import { formatLifespan } from '@oaksjs/plugin/helpers';
    import { PaneSession } from '@oaksjs/shell';
    import { GedcomDataSource } from '@oaksjs/datasource';
    import { packPlugin } from '@oaksjs/devtools';
    import { assembleManifest } from '@oaksjs/devtools/manifest';
    import { validateBundleManifest } from '@oaksjs/devtools/pack';
    import { startDevServer } from '@oaksjs/devtools/server';
    import { createBuiltInDataSources } from '@oaksjs/devtools/mock-datasources';
    import { createMockPluginHost } from '@oaksjs/devtools/test-harness';
  `,
  );
  run(process.execPath, [
    resolve('node_modules/typescript/bin/tsc'),
    '--strict',
    '--noEmit',
    '--module',
    'NodeNext',
    '--target',
    'es2022',
    'index.ts',
    'consumer.ts',
  ]);
  const { sha256, bundleUrl, ...source } = json('examples/minimal-plugin/manifest.json');
  writeFileSync(join(cwd, 'manifest.json'), JSON.stringify(source));
  copyFileSync('scripts/installed-smoke.mjs', join(cwd, 'smoke.mjs'));
  run(process.execPath, ['smoke.mjs']);
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
