// Copied to the external consumer by test-consumer.mjs before execution.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { createBuiltInDataSources, RICH_DEMO_GEDCOM } from '@oaksjs/devtools/mock-datasources';
import { MAX_REGISTRY_BUNDLE_BYTES } from '@oaksjs/devtools/pack';

assert.equal(
  realpathSync('smoke.mjs'),
  realpathSync(new URL(import.meta.url)),
  'Run via test-consumer.mjs',
);
for (const specifier of [
  'plugin',
  'plugin/helpers',
  'plugin/types',
  'plugin/assets',
  'plugin/manifest',
  'shell',
  'datasource',
  'devtools',
  'devtools/manifest',
  'devtools/server',
  'devtools/test-harness',
]) {
  await import(`@oaksjs/${specifier}`);
}
assert.equal(createRequire(import.meta.url)('@oaksjs/plugin/manifest-schema').type, 'object');
assert.match(RICH_DEMO_GEDCOM, /0 HEAD/);
assert.ok(createBuiltInDataSources().rich);
const cli = './node_modules/.bin/oaks';
const run = (...args) => execFileSync(cli, args, { encoding: 'utf8' });
assert.match(run('--help'), /--registry/);
const manifest = 'dist/manifest.json';
const bundle = 'dist/plugin.js';
const pack = ['pack', '--entry', 'index.ts', '--manifest-out', manifest];
run(...pack);
run('validate', '--artifact', '--manifest', manifest);
const server = spawn(cli, ['dev', '--no-watch', '--port', '0', '--manifest', manifest], {
  stdio: ['ignore', 'pipe', 'inherit'],
});
const exit = once(server, 'exit');
const timeout = setTimeout(() => server.kill('SIGKILL'), 15000);
try {
  const lines = createInterface({ input: server.stdout });
  let base;
  for await (const line of lines) {
    base = line.match(/running at (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
    if (base) break;
  }
  assert.ok(base, 'Dev Shell failed to start');
  const get = async (path) => {
    const response = await fetch(new URL(path, base));
    assert.equal(response.status, 200, `Missing asset: ${path}`);
    return response;
  };
  for (const path of ['/', '/app.js', '/styles.css'])
    assert.ok((await (await get(path)).text()).length);
  const { manifestUrl, watching } = await (await get('/__oaks_dev/config.json')).json();
  assert.equal(watching, false);
  assert.equal(manifestUrl, '/__plugin/dist/manifest.json');
  const built = await get(manifestUrl);
  const { bundleUrl, sha256 } = await built.json();
  const bytes = await (await get(new URL(bundleUrl, built.url))).arrayBuffer();
  assert.equal(createHash('sha256').update(Buffer.from(bytes)).digest('hex'), sha256);
  // Negative control: the same check must detect a missing packaged asset.
  rmSync('node_modules/@oaksjs/devtools/dist/ui/styles.css');
  await assert.rejects(get('/styles.css'), /Missing asset/);
} finally {
  server.kill();
  await exit;
  clearTimeout(timeout);
}
run(...pack, '--bundle-url', 'https://example.org/plugin.js');
run('validate', '--registry', '--manifest', manifest, '--bundle', bundle);
for (const size of [MAX_REGISTRY_BUNDLE_BYTES, MAX_REGISTRY_BUNDLE_BYTES + 1]) {
  writeFileSync(bundle, Buffer.alloc(size, 32));
  run('pack', '--hash-only', '--out', bundle, '--manifest-out', manifest);
  for (const flag of ['--artifact', '--registry']) {
    const { status, stderr } = spawnSync(cli, ['validate', flag, '--manifest', manifest], {
      encoding: 'utf8',
    });
    const over = size > MAX_REGISTRY_BUNDLE_BYTES;
    assert.equal(status, over && flag === '--registry' ? 1 : 0, stderr);
    assert.equal(stderr.includes('exceeds the 3 MB'), over);
  }
}
