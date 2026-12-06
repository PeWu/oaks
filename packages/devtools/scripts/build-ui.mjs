#!/usr/bin/env node
/**
 * Bundles the @oaksjs/devtools browser Dev Shell UI into dist/ui/ and
 * compiles mock-datasources.js with its `.ged?raw` fixtures inlined so
 * `@oaksjs/devtools/mock-datasources` works identically in Node ESM and browsers.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');
const uiSrc = path.join(pkgRoot, 'src', 'ui');
const uiDist = path.join(pkgRoot, 'dist', 'ui');

const rawTextPlugin = {
  name: 'raw-text-loader',
  setup(b) {
    b.onResolve({ filter: /\?raw$/ }, (args) => {
      const cleanPath = args.path.replace(/\?raw$/, '');
      return {
        path: path.resolve(args.resolveDir, cleanPath),
        namespace: 'raw-text',
      };
    });
    b.onLoad({ filter: /.*/, namespace: 'raw-text' }, (args) => ({
      contents: fs.readFileSync(args.path, 'utf8'),
      loader: 'text',
    }));
  },
};

fs.mkdirSync(uiDist, { recursive: true });

await build({
  entryPoints: [path.join(uiSrc, 'app.ts')],
  outfile: path.join(uiDist, 'app.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2022'],
  minify: true,
  sourcemap: false,
  plugins: [rawTextPlugin],
});

// Inline `.ged?raw` imports into dist/mock-datasources.js while keeping package imports external.
await build({
  entryPoints: [path.join(pkgRoot, 'src', 'mock-datasources.ts')],
  outfile: path.join(pkgRoot, 'dist', 'mock-datasources.js'),
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: ['es2022'],
  packages: 'external',
  sourcemap: true,
  plugins: [rawTextPlugin],
});

fs.copyFileSync(path.join(uiSrc, 'index.html'), path.join(uiDist, 'index.html'));
fs.copyFileSync(path.join(uiSrc, 'styles.css'), path.join(uiDist, 'styles.css'));

// Make CLI entrypoint executable on POSIX
const cliPath = path.join(pkgRoot, 'dist', 'cli.js');
if (fs.existsSync(cliPath)) {
  try {
    fs.chmodSync(cliPath, 0o755);
  } catch {
    // ignore on platforms without chmod
  }
}

console.log('[devtools] Built Dev Shell UI -> dist/ui/');
