#!/usr/bin/env node
/**
 * `oaks` CLI — provided by @oaksjs/devtools.
 *
 * Subcommands:
 *   oaks dev       Launch the local OAKS Dev Shell with MessagePort inspector & in-memory auto-rebuild
 *   oaks pack      Bundle a plugin into a single IIFE, stamp SHA-256, and validate manifest.json
 *   oaks validate  Validate manifest.json, bundle SHA-256, and 3 MB registry size budget
 */
import {
  packPlugin,
  validateBundleManifest,
  type JsxMode,
  type LegalCommentsMode,
  type SourcemapMode,
} from './pack.js';
import { startDevServer } from './server.js';

const BOOLEAN_FLAGS = new Set([
  'help',
  'update-manifest',
  'print-registry',
  'hash-only',
  'artifact',
  'registry',
  'allow-local-http',
  'no-watch',
  'watch',
]);

const ALLOWED_FLAGS_BY_CMD: Record<string, ReadonlySet<string>> = {
  dev: new Set([
    'help',
    'dir',
    'manifest',
    'readme',
    'changelog',
    'entry',
    'out',
    'dev-url',
    'port',
    'host',
    'no-watch',
    'watch',
    'minify',
    'legal-comments',
    'jsx',
    'sourcemap',
    'allow-local-http',
  ]),
  pack: new Set([
    'help',
    'entry',
    'out',
    'manifest',
    'manifest-out',
    'update-manifest',
    'bundle-url',
    'version',
    'release-date',
    'readme',
    'changelog',
    'print-registry',
    'minify',
    'legal-comments',
    'jsx',
    'sourcemap',
    'hash-only',
    'allow-local-http',
  ]),
  validate: new Set(['artifact', 'registry', 'help', 'manifest', 'bundle', 'allow-local-http']),
};

function parseFlags(argv: string[]): Record<string, string | boolean> {
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === '-h') {
      flags.help = true;
      continue;
    }
    if (!token.startsWith('--')) continue;
    const eqIdx = token.indexOf('=');
    if (eqIdx !== -1) {
      const key = token.slice(2, eqIdx);
      const val = token.slice(eqIdx + 1);
      flags[key] = val;
      continue;
    }
    const key = token.slice(2);
    if (BOOLEAN_FLAGS.has(key)) {
      flags[key] = true;
      continue;
    }
    const next = argv[i + 1];
    if (!next || next.startsWith('--') || next === '-h') {
      flags[key] = true;
    } else {
      flags[key] = next;
      i++;
    }
  }
  return flags;
}

function strFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const val = flags[key];
  return typeof val === 'string' ? val : undefined;
}

function boolFlag(
  flags: Record<string, string | boolean>,
  key: string,
  defaultValue = false,
): boolean {
  const val = flags[key];
  if (val === undefined) return defaultValue;
  if (typeof val === 'boolean') return val;
  const lower = val.trim().toLowerCase();
  if (lower === 'false' || lower === '0' || lower === 'no') return false;
  if (lower === 'true' || lower === '1' || lower === 'yes') return true;
  throw new Error(`Invalid boolean value for --${key}: "${val}"`);
}

function parseSourcemapFlag(flags: Record<string, string | boolean>): SourcemapMode | undefined {
  const raw = flags.sourcemap;
  if (raw === undefined || raw === false) return undefined;
  if (raw === true) return 'inline';
  const lower = raw.trim().toLowerCase();
  if (lower === 'false' || lower === '0') return false;
  if (lower === 'true' || lower === '1') return 'inline';
  return raw as SourcemapMode;
}

function warnUnknownFlags(cmd: string, flags: Record<string, string | boolean>): void {
  const allowed = ALLOWED_FLAGS_BY_CMD[cmd];
  if (!allowed) return;
  for (const key of Object.keys(flags)) {
    if (!allowed.has(key)) {
      console.warn(`[oaks ${cmd}] WARN: Unknown flag --${key}`);
    }
  }
}

function printHelp(): void {
  console.log(`OAKS v1 Developer Tools (@oaksjs/devtools)

Usage:
  oaks dev [options]        Start local Dev Shell (MessagePort inspector + sandbox/HMR toggle)
  oaks pack [options]       Bundle plugin into single IIFE, stamp SHA-256 & validate manifest
  oaks validate [options]   Validate manifest.json & bundle SHA-256 without rebuilding

Options for \`oaks dev\`:
  --dir <path>              Plugin directory (default: .)
  --manifest <path>         Manifest path relative to --dir (default: manifest.json)
  --readme <path>           Markdown file for manifest.readme (auto: sibling PLUGIN_README.md)
  --changelog <path>        Keep-a-Changelog file for manifest.changelog (auto: sibling CHANGELOG.md)
  --entry <path>            Entry file to watch & rebuild in memory (auto-detected from src/index.*)
  --out <path>              Output bundle path to ignore during watch (default: dist/plugin.js)
  --dev-url <url>           Connect directly to a Vite HMR server (e.g. http://localhost:5174)
  --port <number>           Dev Shell port 0-65535 (default: 4173)
  --host <addr>             Bind address (default: 127.0.0.1)
  --no-watch                Disable auto-rebuilding on file changes
  --minify <true|false>     Minify watch builds (default: false)
  --legal-comments <mode>   eof | inline | none (default: eof)
  --jsx <mode>              JSX transform mode: automatic | transform | preserve
  --sourcemap [mode]        inline | false (default: inline)
  --allow-local-http        Allow http://localhost and http://127.0.0.1 in manifest.networkAccess

Options for \`oaks pack\`:
  --entry <path>            Plugin entry file (auto-detected from src/index.* if omitted)
  --out <path>              Output bundle path (default: manifest.bundleUrl or dist/plugin.js)
  --manifest <path>         Source manifest path (default: manifest.json)
  --manifest-out <path>     Emit assembled manifest JSON to a separate file (e.g. dist/manifest.json)
  --update-manifest         Stamp computed SHA-256 into source manifest.json in place
  --bundle-url <url>        Override manifest.bundleUrl in the emitted manifest (e.g. release URL)
  --version <ver>           Override manifest.version (fallback: package.json#version)
  --release-date <date>     Override manifest.releaseDate (YYYY-MM-DD; fallback: latest changelog date)
  --readme <path>           Markdown file for manifest.readme (auto: sibling PLUGIN_README.md)
  --changelog <path>        Keep-a-Changelog file for manifest.changelog (auto: sibling CHANGELOG.md)
  --print-registry          Print validated manifest JSON to stdout
  --minify <true|false>     Minify output bundle (default: true)
  --legal-comments <mode>   eof | inline | linked | none | external (default: eof)
  --jsx <mode>              automatic | transform | preserve
  --sourcemap [mode]        inline | linked | external | both (flag alone = inline; default: off)
  --hash-only               Skip bundling; only hash & validate existing --out
  --allow-local-http        Allow http://localhost and http://127.0.0.1 in manifest.networkAccess

Options for \`oaks validate\`:
  --manifest <path>         Manifest path (default: manifest.json)
  --artifact                Require a complete manifest as written (no source defaults)
  --registry                Require --artifact checks and enforce the 3 MiB size limit
  --bundle <path>           Override local bundle path
  --allow-local-http        Allow http://localhost and http://127.0.0.1 in manifest.networkAccess
`);
}

async function main(): Promise<void> {
  const [, , cmd, ...rest] = process.argv;
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') {
    printHelp();
    return;
  }

  const flags = parseFlags(rest);
  if (flags.help) {
    printHelp();
    return;
  }

  if (cmd === 'pack') {
    warnUnknownFlags('pack', flags);
    const res = await packPlugin({
      entry: strFlag(flags, 'entry'),
      out: strFlag(flags, 'out'),
      manifest: strFlag(flags, 'manifest'),
      manifestOut: strFlag(flags, 'manifest-out'),
      updateManifest: boolFlag(flags, 'update-manifest', false),
      bundleUrl: strFlag(flags, 'bundle-url'),
      version: strFlag(flags, 'version'),
      releaseDate: strFlag(flags, 'release-date'),
      readme: strFlag(flags, 'readme'),
      changelog: strFlag(flags, 'changelog'),
      minify: boolFlag(flags, 'minify', true),
      legalComments: strFlag(flags, 'legal-comments') as LegalCommentsMode | undefined,
      jsx: strFlag(flags, 'jsx') as JsxMode | undefined,
      sourcemap: parseSourcemapFlag(flags),
      hashOnly: boolFlag(flags, 'hash-only', false),
      allowLocalHttp: boolFlag(flags, 'allow-local-http', false),
    });

    for (const w of res.warnings) {
      console.warn(`[oaks pack] WARN: ${w}`);
    }
    if (res.manifest) {
      console.log(`[oaks pack] OK ${res.manifest.id}: ${res.bytes} bytes, sha256=${res.sha256}`);
      if (boolFlag(flags, 'print-registry', false)) {
        console.log(JSON.stringify(res.manifest, null, 2));
      }
    } else {
      console.log(`[oaks pack] Bundled ${res.outPath}: ${res.bytes} bytes, sha256=${res.sha256}`);
    }
    return;
  }

  if (cmd === 'validate') {
    warnUnknownFlags('validate', flags);
    const mode = boolFlag(flags, 'registry')
      ? 'registry'
      : boolFlag(flags, 'artifact')
        ? 'artifact'
        : 'source';
    const res = await validateBundleManifest({
      mode,
      manifest: strFlag(flags, 'manifest'),
      bundle: strFlag(flags, 'bundle'),
      allowLocalHttp: boolFlag(flags, 'allow-local-http', false),
    });
    for (const w of res.warnings) {
      console.warn(`[oaks validate] WARN: ${w}`);
    }
    console.log(
      `[oaks validate] OK (${mode}, digest ${res.digest}) ${res.manifest?.id ?? res.outPath}: ${res.bytes} bytes, sha256=${res.sha256}`,
    );
    return;
  }

  if (cmd === 'dev') {
    warnUnknownFlags('dev', flags);
    const portStr = strFlag(flags, 'port');
    let port = 4173;
    if (portStr !== undefined) {
      if (!/^\d+$/.test(portStr.trim())) {
        throw new Error(`Invalid --port value: "${portStr}" (expected integer 0-65535)`);
      }
      port = Number(portStr.trim());
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new Error(`Invalid --port value: "${portStr}" (expected integer 0-65535)`);
      }
    }
    const host = strFlag(flags, 'host') ?? '127.0.0.1';
    const watch = boolFlag(flags, 'no-watch', false) ? false : boolFlag(flags, 'watch', true);

    const handle = await startDevServer({
      pluginDir: strFlag(flags, 'dir'),
      manifest: strFlag(flags, 'manifest'),
      readme: strFlag(flags, 'readme'),
      changelog: strFlag(flags, 'changelog'),
      entry: strFlag(flags, 'entry'),
      out: strFlag(flags, 'out'),
      devUrl: strFlag(flags, 'dev-url'),
      host,
      port,
      watch,
      minify: boolFlag(flags, 'minify', false),
      legalComments: strFlag(flags, 'legal-comments') as LegalCommentsMode | undefined,
      jsx: strFlag(flags, 'jsx') as JsxMode | undefined,
      sourcemap: parseSourcemapFlag(flags),
      allowLocalHttp: boolFlag(flags, 'allow-local-http', false),
    });

    console.log(`\n  OAKS Dev Shell running at ${handle.url}`);
    const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
    if (isLoopback) {
      console.log(
        '  DEV ONLY — bound to loopback; in-memory watch builds do not modify manifest.json on disk.\n',
      );
    } else {
      console.warn(
        `  WARN: Bound to non-loopback interface "${host}". Only expose the Dev Shell on trusted networks.\n`,
      );
    }

    let shuttingDown = false;
    const shutdown = async () => {
      if (shuttingDown) return;
      shuttingDown = true;
      await handle.close();
      process.exit(0);
    };
    process.on('SIGINT', () => void shutdown());
    process.on('SIGTERM', () => void shutdown());
    return;
  }

  console.error(`Unknown command: ${cmd}\n`);
  printHelp();
  process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
