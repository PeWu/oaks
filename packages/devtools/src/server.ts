import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validatePluginManifest } from '@oaksjs/plugin/manifest';
import { buildHostFrameSrcDirective } from '@oaksjs/shell';
import { assembleManifest } from './manifest.js';
import {
  buildPluginBundleInMemory,
  detectDefaultEntry,
  type JsxMode,
  type LegalCommentsMode,
  type SourcemapMode,
} from './pack.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
};

/** Latest in-memory bundle build status broadcast to the Dev Shell UI. */
export interface BuildStatus {
  ok: boolean;
  timestamp: number;
  bytes?: number;
  sha256?: string;
  warnings?: string[];
  error?: string;
}

/** Configuration options for `startDevServer` (local sandboxed OAKS Dev Shell server). */
export interface DevServerOptions {
  /** Directory containing the plugin being developed. Defaults to `process.cwd()`. */
  pluginDir?: string;
  /** Path to `manifest.json` relative to `pluginDir`. Defaults to `'manifest.json'`. */
  manifest?: string;
  /** Optional Markdown file to embed as `manifest.readme` (auto-discovers sibling `PLUGIN_README.md`). */
  readme?: string;
  /** Optional Keep-a-Changelog file to parse into `manifest.changelog` (auto-discovers sibling `CHANGELOG.md`). */
  changelog?: string;
  /** Optional entry file to watch & rebuild on save (auto-detected if omitted). */
  entry?: string;
  /** Output bundle path relative to `pluginDir` (used to ignore output changes if watched). */
  out?: string;
  /** Optional external Vite / dev server URL (e.g. `http://localhost:5174`) for HMR mode. */
  devUrl?: string;
  /** Host interface to bind. Defaults to `'127.0.0.1'` (loopback only). */
  host?: string;
  /** Port to listen on (`0` for ephemeral). Defaults to `4173`. */
  port?: number;
  /** Enable automatic in-memory watch & rebuild when an entry file is present. Defaults to `true`. */
  watch?: boolean;
  /** Minify watch builds. Defaults to `false` for faster dev debugging. */
  minify?: boolean;
  legalComments?: LegalCommentsMode;
  jsx?: JsxMode;
  sourcemap?: SourcemapMode;
  /** Allow `http://localhost` in `networkAccess` during local dev. Defaults to `false`. */
  allowLocalHttp?: boolean;
  /** Custom UI directory override (defaults to packaged `dist/ui`). */
  uiDir?: string;
}

/** Running Dev Shell server handle returned by `startDevServer`. */
export interface DevServerHandle {
  url: string;
  port: number;
  host: string;
  rebuild: () => Promise<BuildStatus>;
  close: () => Promise<void>;
}

function formatHostForUrl(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

function isLoopbackHost(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, '').toLowerCase();
  return clean === '127.0.0.1' || clean === 'localhost' || clean === '::1';
}

function isAllowedLoopbackHostHeader(headerValue: string | undefined, port: number): boolean {
  if (!headerValue) return false;
  const trimmed = headerValue.trim().toLowerCase();
  return (
    trimmed === `127.0.0.1:${port}` ||
    trimmed === `localhost:${port}` ||
    trimmed === `[::1]:${port}` ||
    trimmed === '127.0.0.1' ||
    trimmed === 'localhost' ||
    trimmed === '[::1]'
  );
}

function safeResolveUnder(
  rootDir: string,
  urlPathname: string,
  options: { blockSensitive?: boolean } = {},
): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPathname);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) {
    return null;
  }
  const segments = decoded.split('/').filter(Boolean);
  for (const seg of segments) {
    if (seg === '..' || seg === '.') return null;
    if (options.blockSensitive) {
      if (seg.startsWith('.') || seg === 'node_modules') {
        return null;
      }
    }
  }

  let realRoot: string;
  try {
    realRoot = fs.realpathSync(rootDir);
  } catch {
    realRoot = path.resolve(rootDir);
  }
  const candidate = path.resolve(realRoot, segments.join(path.sep));
  const rootWithSep = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
  if (candidate !== realRoot && !candidate.startsWith(rootWithSep)) {
    return null;
  }

  // Verify symlink targets also stay strictly inside realRoot
  if (fs.existsSync(candidate)) {
    try {
      const realCandidate = fs.realpathSync(candidate);
      if (realCandidate !== realRoot && !realCandidate.startsWith(rootWithSep)) {
        return null;
      }
      return realCandidate;
    } catch {
      return null;
    }
  }
  return candidate;
}

/** Starts the local OAKS Dev Shell HTTP server with live watch-rebuilds, mock datasets, and protocol inspection. */
export async function startDevServer(options: DevServerOptions = {}): Promise<DevServerHandle> {
  const pluginDir = path.resolve(options.pluginDir ?? process.cwd());
  const host = options.host ?? '127.0.0.1';
  const requestedPort = options.port ?? 4173;
  const manifestPathAbs = path.resolve(pluginDir, options.manifest ?? 'manifest.json');
  const manifestRelToPlugin = path.relative(pluginDir, manifestPathAbs).split(path.sep).join('/');
  const outPathAbs = path.resolve(pluginDir, options.out ?? 'dist/plugin.js');
  const entryRel = options.entry ?? detectDefaultEntry(pluginDir);
  const watchEnabled = (options.watch ?? true) && Boolean(entryRel);
  const uiDir = path.resolve(options.uiDir ?? path.join(__dirname, 'ui'));
  const allowLocalHttp = Boolean(options.allowLocalHttp);
  const devToken = crypto.randomBytes(16).toString('hex');

  const strictSandboxCsp = `${buildHostFrameSrcDirective({ devMode: false })};`;
  const hmrDevCsp = `${buildHostFrameSrcDirective({ devMode: true })};`;
  const sseClients = new Set<http.ServerResponse>();

  let lastBuild: BuildStatus | null = null;
  let inMemoryBundle: Uint8Array | null = null;
  let inMemorySha256: string | null = null;
  let buildInFlight: Promise<BuildStatus> | null = null;
  let rebuildPending = false;
  let actualPort = requestedPort;

  const broadcast = (event: string, payload: unknown) => {
    const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(frame);
      } catch {
        sseClients.delete(res);
      }
    }
  };

  const buildDevManifestJson = (): { ok: true; json: string } | { ok: false; error: string } => {
    if (!fs.existsSync(manifestPathAbs)) {
      return { ok: false, error: `Manifest not found at ${manifestPathAbs}` };
    }
    try {
      const assembled = assembleManifest({
        manifestPath: manifestPathAbs,
        cwd: pluginDir,
        bundleUrl: inMemorySha256 ? '/__oaks_dev/bundle.js' : undefined,
        sha256: inMemorySha256 ?? undefined,
        overrideSha256: Boolean(inMemorySha256),
        readmePath: options.readme,
        changelogPath: options.changelog,
      });
      const validation = validatePluginManifest(assembled.manifest, {
        allowLocalHttpNetworkAccess: allowLocalHttp,
      });
      if (!validation.valid || !validation.manifest) {
        return { ok: false, error: `Manifest validation failed: ${validation.errors.join('; ')}` };
      }
      return { ok: true, json: JSON.stringify(validation.manifest, null, 2) };
    } catch (err) {
      return {
        ok: false,
        error: `Failed to assemble manifest.json: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  };

  const runBuild = async (): Promise<BuildStatus> => {
    if (!entryRel) {
      const status: BuildStatus = { ok: true, timestamp: Date.now() };
      lastBuild = status;
      return status;
    }
    if (buildInFlight) {
      rebuildPending = true;
      return buildInFlight;
    }

    const executeOne = async (): Promise<BuildStatus> => {
      try {
        const res = await buildPluginBundleInMemory({
          cwd: pluginDir,
          entry: entryRel,
          minify: options.minify ?? false,
          legalComments: options.legalComments ?? 'eof',
          jsx: options.jsx,
          sourcemap: options.sourcemap ?? 'inline',
        });
        inMemoryBundle = res.bundleBytes;
        inMemorySha256 = res.sha256;

        // Validate manifest against in-memory bundle without mutating files on disk
        if (fs.existsSync(manifestPathAbs)) {
          const manifestCheck = buildDevManifestJson();
          if (!manifestCheck.ok) {
            throw new Error(manifestCheck.error);
          }
        }

        const status: BuildStatus = {
          ok: true,
          timestamp: Date.now(),
          bytes: res.bytes,
          sha256: res.sha256,
          warnings: res.warnings,
        };
        lastBuild = status;
        broadcast('rebuilt', status);
        return status;
      } catch (err) {
        const status: BuildStatus = {
          ok: false,
          timestamp: Date.now(),
          error: err instanceof Error ? err.message : String(err),
        };
        lastBuild = status;
        broadcast('build-error', status);
        return status;
      }
    };

    buildInFlight = (async () => {
      let latest = await executeOne();
      while (rebuildPending) {
        rebuildPending = false;
        latest = await executeOne();
      }
      buildInFlight = null;
      return latest;
    })();
    return buildInFlight;
  };

  if (watchEnabled) {
    await runBuild();
  }

  const watchers: fs.FSWatcher[] = [];
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleBuild = () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      void runBuild();
    }, 120);
  };

  const shouldIgnoreWatchEvent = (watchDir: string, filename: string | Buffer | null): boolean => {
    if (!filename) return false;
    const rel = String(filename).replace(/\\/g, '/');
    const parts = rel.split('/').filter(Boolean);
    if (parts.some((p) => p === 'node_modules' || p === '.git' || p === 'dist')) {
      return true;
    }
    const abs = path.resolve(watchDir, rel);
    if (abs === outPathAbs || abs === `${outPathAbs}.map` || abs === `${outPathAbs}.LEGAL.txt`) {
      return true;
    }
    return false;
  };

  if (watchEnabled && entryRel) {
    const watchRoot = path.dirname(path.resolve(pluginDir, entryRel));
    if (fs.existsSync(watchRoot)) {
      try {
        const w = fs.watch(watchRoot, { recursive: true }, (_ev, filename) => {
          if (shouldIgnoreWatchEvent(watchRoot, filename)) return;
          scheduleBuild();
        });
        watchers.push(w);
      } catch {
        try {
          const w = fs.watch(watchRoot, (_ev, filename) => {
            if (shouldIgnoreWatchEvent(watchRoot, filename)) return;
            scheduleBuild();
          });
          watchers.push(w);
        } catch {
          // ignore if fs.watch unsupported
        }
      }
    }
    // Watch manifestDir (and any separate aux file directories) by directory + filename filter
    // so atomic-save editors (write temp + rename) keep triggering rebuilds reliably.
    const manifestDir = path.dirname(manifestPathAbs);
    const auxByDir = new Map<string, Set<string>>();
    const addWatchedFile = (filePath: string) => {
      const dir = path.dirname(filePath);
      const name = path.basename(filePath);
      let set = auxByDir.get(dir);
      if (!set) {
        set = new Set<string>();
        auxByDir.set(dir, set);
      }
      set.add(name);
    };
    addWatchedFile(manifestPathAbs);
    addWatchedFile(path.join(manifestDir, 'package.json'));
    addWatchedFile(
      options.readme
        ? path.resolve(pluginDir, options.readme)
        : path.join(manifestDir, 'PLUGIN_README.md'),
    );
    addWatchedFile(
      options.changelog
        ? path.resolve(pluginDir, options.changelog)
        : path.join(manifestDir, 'CHANGELOG.md'),
    );
    for (const [dir, names] of auxByDir.entries()) {
      if (!fs.existsSync(dir)) continue;
      const isManifestDir = dir === manifestDir;
      try {
        const mw = fs.watch(dir, (_ev, filename) => {
          if (!filename) {
            scheduleBuild();
            return;
          }
          const base = path.basename(String(filename));
          if (names.has(base) || (isManifestDir && /^PLUGIN_README\.(.+)\.md$/.test(base))) {
            scheduleBuild();
          }
        });
        watchers.push(mw);
      } catch {
        // ignore
      }
    }
  }

  const serveFile = (
    res: http.ServerResponse,
    filePath: string,
    extraHeaders: Record<string, string> = {},
  ) => {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    if (!stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const mime = MIME_BY_EXT[ext] ?? 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': mime,
      'Cache-Control': 'no-store',
      ...extraHeaders,
    });
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      }
      if (!res.writableEnded) {
        res.end('Internal read error');
      }
    });
    res.on('close', () => {
      stream.destroy();
    });
    stream.pipe(res);
  };

  const server = http.createServer((req, res) => {
    // Prevent DNS rebinding when bound to loopback
    if (isLoopbackHost(host) && !isAllowedLoopbackHostHeader(req.headers.host, actualPort)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden: invalid Host header');
      return;
    }

    let reqUrl: URL;
    try {
      reqUrl = new URL(req.url ?? '/', `http://${formatHostForUrl(host)}:${actualPort}`);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }
    const pathname = reqUrl.pathname;

    if (pathname === '/__oaks_dev/config.json') {
      const hasManifest = fs.existsSync(manifestPathAbs);
      const manifestIsInsidePluginDir =
        !manifestRelToPlugin.startsWith('..') && !path.isAbsolute(manifestRelToPlugin);
      const manifestUrl = hasManifest
        ? watchEnabled
          ? '/__oaks_dev/manifest.json'
          : manifestIsInsidePluginDir
            ? `/__plugin/${manifestRelToPlugin}`
            : '/__oaks_dev/manifest.json'
        : null;

      const payload = {
        mode: options.devUrl ? 'dev' : 'sandbox',
        devUrl: options.devUrl ?? null,
        manifestUrl,
        entry: entryRel ?? null,
        watching: watchers.length > 0,
        allowLocalHttp,
        devToken,
        lastBuild,
      };
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(payload));
      return;
    }

    if (pathname === '/__oaks_dev/manifest.json') {
      void (async () => {
        if (buildInFlight) await buildInFlight;
        const built = buildDevManifestJson();
        if (!built.ok) {
          res.writeHead(500, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(JSON.stringify({ error: built.error }));
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(built.json);
      })();
      return;
    }

    if (pathname === '/__oaks_dev/bundle.js') {
      void (async () => {
        if (buildInFlight) await buildInFlight;
        if (!inMemoryBundle) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('No in-memory dev bundle available');
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(inMemoryBundle);
      })();
      return;
    }

    if (pathname === '/__oaks_dev/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.write(`event: connected\ndata: ${JSON.stringify({ lastBuild })}\n\n`);
      sseClients.add(res);
      const cleanup = () => sseClients.delete(res);
      req.on('close', cleanup);
      res.on('close', cleanup);
      res.on('error', cleanup);
      return;
    }

    if (pathname === '/__oaks_dev/rebuild' && req.method === 'POST') {
      // CSRF protection: require per-session token and same-origin Origin (when sent)
      const tokenHeader = req.headers['x-oaks-dev-token'];
      const origin = req.headers.origin;
      const expectedOrigin = `http://${formatHostForUrl(host)}:${actualPort}`;
      const originAllowed =
        !origin ||
        origin === expectedOrigin ||
        (isLoopbackHost(host) &&
          (origin === `http://localhost:${actualPort}` ||
            origin === `http://127.0.0.1:${actualPort}` ||
            origin === `http://[::1]:${actualPort}`));
      if (tokenHeader !== devToken || !originAllowed) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Forbidden: invalid dev token or origin' }));
        return;
      }
      void runBuild().then((status) => {
        res.writeHead(status.ok ? 200 : 500, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify(status));
      });
      return;
    }

    if (pathname.startsWith('/__plugin/')) {
      const subPath = pathname.slice('/__plugin/'.length);
      const resolved = safeResolveUnder(pluginDir, subPath, { blockSensitive: true });
      if (!resolved) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }
      serveFile(res, resolved);
      return;
    }

    // Serve Dev Shell UI assets (same-origin)
    const uiRelPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const resolvedUi = safeResolveUnder(uiDir, uiRelPath, { blockSensitive: true });
    if (!resolvedUi) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }
    const headers: Record<string, string> = {};
    if (uiRelPath.toLowerCase() === 'index.html') {
      const modeParam = reqUrl.searchParams.get('mode');
      const devParam = reqUrl.searchParams.get('dev');
      const useHmrCsp =
        modeParam === 'dev' ||
        Boolean(devParam) ||
        (Boolean(options.devUrl) && modeParam !== 'sandbox');
      headers['Content-Security-Policy'] = useHmrCsp ? hmrDevCsp : strictSandboxCsp;
    }
    serveFile(res, resolvedUi, headers);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(requestedPort, host, () => {
      server.off('error', reject);
      const addr = server.address();
      if (typeof addr === 'object' && addr) {
        actualPort = addr.port;
      }
      resolve();
    });
  });

  const url = `http://${formatHostForUrl(host)}:${actualPort}/`;

  return {
    url,
    port: actualPort,
    host,
    rebuild: runBuild,
    close: async () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      for (const w of watchers) {
        try {
          w.close();
        } catch {
          // ignore
        }
      }
      watchers.length = 0;
      for (const client of sseClients) {
        try {
          client.end();
        } catch {
          // ignore
        }
      }
      sseClients.clear();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
