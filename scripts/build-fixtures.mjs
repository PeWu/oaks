import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const entries = [
  {
    name: 'reference-plugin',
    entry: 'fixtures/reference-plugin/src/index.ts',
    out: 'fixtures/dist/reference-plugin.js',
  },
  {
    name: 'network-test-plugin',
    entry: 'fixtures/network-test-plugin/src/index.ts',
    out: 'fixtures/dist/network-test-plugin.js',
  },
  {
    name: 'egress-probe',
    entry: 'fixtures/adversarial-plugins/egress-probe.ts',
    out: 'fixtures/dist/egress-probe.js',
  },
  {
    name: 'sandbox-escape-probe',
    entry: 'fixtures/adversarial-plugins/sandbox-escape-probe.ts',
    out: 'fixtures/dist/sandbox-escape-probe.js',
  },
  {
    name: 'hang-plugin',
    entry: 'fixtures/adversarial-plugins/hang-plugin.ts',
    out: 'fixtures/dist/hang-plugin.js',
  },
  {
    name: 'harness-client',
    entry: 'tests/harness-client.ts',
    out: 'fixtures/dist/harness-client.js',
  },
];

fs.mkdirSync(path.join(rootDir, 'fixtures/dist'), { recursive: true });

const rawTextPlugin = {
  name: 'raw-text-loader',
  setup(b) {
    b.onResolve({ filter: /\?raw$/ }, (args) => ({
      path: path.resolve(args.resolveDir, args.path.replace(/\?raw$/, '')),
      namespace: 'raw-text',
    }));
    b.onLoad({ filter: /.*/, namespace: 'raw-text' }, (args) => ({
      contents: fs.readFileSync(args.path, 'utf8'),
      loader: 'text',
    }));
  },
};

const hashes = {};
for (const item of entries) {
  const outfile = path.join(rootDir, item.out);
  await build({
    entryPoints: [path.join(rootDir, item.entry)],
    outfile,
    bundle: true,
    format: item.name === 'harness-client' ? 'esm' : 'iife',
    platform: 'browser',
    target: ['es2022'],
    minify: false,
    plugins: [rawTextPlugin],
  });
  const bytes = fs.readFileSync(outfile);
  hashes[item.name] = crypto.createHash('sha256').update(bytes).digest('hex');
}

fs.writeFileSync(
  path.join(rootDir, 'fixtures/dist/hashes.json'),
  JSON.stringify(hashes, null, 2) + '\n',
);
console.log('[build-fixtures] Built all fixtures:', Object.keys(hashes).join(', '));
