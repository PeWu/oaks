#!/usr/bin/env node
/**
 * oaks-pack — Monorepo wrapper delegating to `@oaksjs/devtools` (`packPlugin`).
 *
 * Usage:
 *   node oaks-pack.mjs --entry src/index.ts --out dist/plugin.js --manifest manifest.json
 *     [--update-manifest] [--print-registry] [--minify false]
 *     [--legal-comments eof|inline|linked|none|external]
 *     [--jsx automatic|transform|preserve]
 *     [--sourcemap inline|linked|external]
 *     [--hash-only] [--allow-local-http]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const devtoolsPackPath = path.resolve(__dirname, '../packages/devtools/dist/pack.js');

if (!fs.existsSync(devtoolsPackPath)) {
  console.error(
    '[oaks-pack] @oaksjs/devtools is not built yet. Run `pnpm --dir oaks build` first.',
  );
  process.exit(1);
}

const { packPlugin } = await import(devtoolsPackPath);

const BOOLEAN_FLAGS = new Set([
  'help',
  'update-manifest',
  'print-registry',
  'hash-only',
  'allow-local-http',
]);

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h') {
      args.help = true;
      continue;
    }
    if (!a.startsWith('--')) continue;
    const eqIdx = a.indexOf('=');
    if (eqIdx !== -1) {
      args[a.slice(2, eqIdx)] = a.slice(eqIdx + 1);
      continue;
    }
    const key = a.slice(2);
    if (BOOLEAN_FLAGS.has(key)) {
      args[key] = true;
      continue;
    }
    const next = argv[i + 1];
    if (!next || next.startsWith('--') || next === '-h') {
      args[key] = true;
    } else {
      args[key] = next;
      i++;
    }
  }
  return args;
}

function toBool(val, defaultVal = false) {
  if (val === undefined) return defaultVal;
  if (typeof val === 'boolean') return val;
  const s = String(val).trim().toLowerCase();
  if (s === 'false' || s === '0' || s === 'no') return false;
  if (s === 'true' || s === '1' || s === 'yes') return true;
  throw new Error(`Invalid boolean flag value: "${val}"`);
}

const args = parseArgs(process.argv);

if (args.help) {
  console.log(
    'Usage: oaks-pack [--entry <file>] [--out <bundle.js>] [--manifest <manifest.json>] [--update-manifest] [--print-registry] [--minify false] [--legal-comments eof] [--jsx automatic] [--sourcemap inline] [--hash-only] [--allow-local-http]',
  );
  process.exit(0);
}

let sourcemap;
if (args.sourcemap === true || args.sourcemap === 'true') {
  sourcemap = 'inline';
} else if (typeof args.sourcemap === 'string' && args.sourcemap !== 'false') {
  sourcemap = args.sourcemap;
}

try {
  const res = await packPlugin({
    entry: typeof args.entry === 'string' ? args.entry : undefined,
    out: typeof args.out === 'string' ? args.out : undefined,
    manifest: typeof args.manifest === 'string' ? args.manifest : undefined,
    updateManifest: toBool(args['update-manifest'], false),
    minify: toBool(args.minify, true),
    legalComments: typeof args['legal-comments'] === 'string' ? args['legal-comments'] : undefined,
    jsx: typeof args.jsx === 'string' ? args.jsx : undefined,
    sourcemap,
    hashOnly: toBool(args['hash-only'], false),
    allowLocalHttp: toBool(args['allow-local-http'], false),
  });

  for (const w of res.warnings) {
    console.warn(`[oaks-pack] WARN: ${w}`);
  }
  if (res.manifest) {
    console.log(`[oaks-pack] OK ${res.manifest.id}: ${res.bytes} bytes, sha256=${res.sha256}`);
    if (toBool(args['print-registry'], false)) {
      console.log(JSON.stringify(res.manifest, null, 2));
    }
  } else {
    console.log(`[oaks-pack] Bundled ${res.outPath}: ${res.bytes} bytes, sha256=${res.sha256}`);
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
