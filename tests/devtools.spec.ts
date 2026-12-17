import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { startDevServer } from '../packages/devtools/dist/server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const minimalPluginDir = path.resolve(__dirname, '../examples/minimal-plugin');
const pluginPkgEntry = path.resolve(__dirname, '../packages/plugin/dist/index.js');
const pluginHelpersEntry = path.resolve(__dirname, '../packages/plugin/dist/helpers.js');

test.describe('@oaksjs/devtools Dev Shell', () => {
  test('mounts a plugin in sandbox mode, logs MessagePort traffic, and switches datasets cleanly', async ({
    page,
  }) => {
    const server = await startDevServer({
      pluginDir: minimalPluginDir,
      port: 0,
      watch: false,
    });

    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      await page.goto(server.url);

      // Wait for sandboxed plugin to complete booted -> init -> ready
      await expect(page.locator('#status-pill')).toHaveText('ready', { timeout: 15_000 });
      await expect(page.locator('#meta-format')).toContainText('Format: simple');
      await expect(page.locator('#meta-network')).toContainText('Sandbox: Offline-enforced');

      // Protocol inspector should have captured MessagePort frames with RPC method names
      const protoRows = page.locator('#protocol-list .proto-row');
      await expect(protoRows.first()).toBeVisible();
      const texts = await protoRows.allTextContents();
      expect(texts.some((t) => t.includes('notify:booted'))).toBe(true);
      expect(texts.some((t) => t.includes('notify:init'))).toBe(true);
      expect(texts.some((t) => t.includes('req:getPeople'))).toBe(true);
      expect(texts.some((t) => t.includes('res:ok getPeople'))).toBe(true);
      expect(texts.some((t) => t.includes('notify:ready'))).toBe(true);

      // Clicking a frame shows its JSON details
      await protoRows.first().click();
      await expect(page.locator('#protocol-detail')).toContainText('"direction"');

      // Verify plugin rendered inside iframe
      const frame = page.frameLocator('#pane iframe');
      await expect(frame.locator('h1')).toContainText('Łukasz Kowalski');

      // Test Clear root button
      await page.locator('#null-root-btn').click();
      await expect(frame.locator('#app')).toContainText('No person selected');

      // Switch dataset to Native Mock WikiTree (verifies wikitree -> simple conversion in Dev Shell)
      await page.locator('#dataset-select').selectOption('wikitree');
      await expect(page.locator('#status-pill')).toHaveText('ready', { timeout: 15_000 });
      await expect(frame.locator('h1')).toContainText('Elizabeth');

      // Switch dataset to Single Person (Ada Lovelace)
      await page.locator('#dataset-select').selectOption('single');
      await expect(page.locator('#status-pill')).toHaveText('ready', { timeout: 15_000 });
      await expect(frame.locator('h1')).toContainText('Ada Lovelace');

      expect(pageErrors).toEqual([]);
    } finally {
      await server.close();
    }
  });

  test('exports standalone SVG and PNG with inlined blob: portraits under strict zero-egress CSP', async ({
    page,
  }) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oaks-csp-export-'));
    fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
    const fixtureTemplate = fs.readFileSync(
      path.join(__dirname, 'fixtures', 'devtools-export-plugin.ts'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(tmpDir, 'src', 'index.ts'),
      fixtureTemplate
        .replace("'__PLUGIN_PKG_ENTRY__'", JSON.stringify(pluginPkgEntry))
        .replace("'__PLUGIN_HELPERS_ENTRY__'", JSON.stringify(pluginHelpersEntry)),
    );
    fs.writeFileSync(
      path.join(tmpDir, 'manifest.json'),
      JSON.stringify(
        {
          id: 'csp-export-test-plugin',
          title: 'CSP Export Test',
          description: 'Verifies CSP-safe SVG/PNG portrait inlining.',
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

    const server = await startDevServer({
      pluginDir: tmpDir,
      port: 0,
      watch: true,
    });

    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => consoleErrors.push(err.message));

    try {
      await page.goto(server.url);
      await expect(page.locator('#status-pill')).toHaveText('ready', { timeout: 15_000 });

      // Trigger SVG export -> must inline portrait as data: URI (no blob: left) with zero CSP errors
      await page.getByRole('button', { name: 'Export SVG' }).click();
      await expect(page.locator('#export-preview pre')).toContainText(
        'data:image/svg+xml;base64,',
        {
          timeout: 10_000,
        },
      );
      await expect(page.locator('#export-preview pre')).not.toContainText('href="blob:');
      await expect(page.locator('#export-preview pre')).toContainText('stroke: #1e40af');

      // Trigger PNG export -> must succeed and display rendered PNG preview
      await page.getByRole('button', { name: 'Export PNG' }).click();
      await expect(page.locator('#export-preview')).toContainText('PNG · image/png', {
        timeout: 10_000,
      });
      await expect(page.locator('#export-preview img.export-img')).toBeVisible();

      expect(consoleErrors).toEqual([]);
    } finally {
      await server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
