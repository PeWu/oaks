import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { build, type Loader } from 'esbuild';
import { validatePluginManifest } from '@oaksjs/plugin/manifest';
import type { PluginManifest } from '@oaksjs/plugin/types';
import { assembleManifest } from './manifest.js';

/** Recommended maximum size (3 MB) for a single-file OAKS registry plugin bundle. */
export const MAX_REGISTRY_BUNDLE_BYTES = 3 * 1024 * 1024;

/** esbuild legal-comment handling mode supported by `packPlugin` and `oaks pack`. */
export type LegalCommentsMode = 'none' | 'inline' | 'eof' | 'linked' | 'external';
/** esbuild JSX transform mode supported by `packPlugin` and `oaks pack`. */
export type JsxMode = 'transform' | 'preserve' | 'automatic';
/** esbuild sourcemap output mode supported by `packPlugin` and `oaks pack`. */
export type SourcemapMode = boolean | 'linked' | 'inline' | 'external' | 'both';

/** Allowed string values for `--legal-comments`. */
export const VALID_LEGAL_COMMENTS: ReadonlySet<string> = new Set([
  'none',
  'inline',
  'eof',
  'linked',
  'external',
]);
/** Allowed string values for `--jsx`. */
export const VALID_JSX_MODES: ReadonlySet<string> = new Set(['transform', 'preserve', 'automatic']);
/** Allowed string values for `--sourcemap`. */
export const VALID_SOURCEMAPS: ReadonlySet<string> = new Set([
  'linked',
  'inline',
  'external',
  'both',
]);

/** Default esbuild asset loaders inlining CSS, SVG, images, and fonts into single-file offline bundles. */
export const DEFAULT_ASSET_LOADERS: Record<string, Loader> = {
  '.css': 'text',
  '.svg': 'text',
  '.png': 'dataurl',
  '.jpg': 'dataurl',
  '.jpeg': 'dataurl',
  '.webp': 'dataurl',
  '.gif': 'dataurl',
  '.woff': 'dataurl',
  '.woff2': 'dataurl',
  '.ttf': 'dataurl',
};

/** Auto-detects the first existing plugin entry file (`src/index.{ts,tsx,js,jsx}`) under `cwd`. */
export function detectDefaultEntry(cwd: string): string | undefined {
  for (const candidate of ['src/index.ts', 'src/index.tsx', 'src/index.js', 'src/index.jsx']) {
    if (fs.existsSync(path.join(cwd, candidate))) {
      return candidate;
    }
  }
  return undefined;
}

/** Common esbuild bundling options shared by `buildPluginBundleInMemory` and `packPlugin`. */
export interface BundleBuildOptions {
  entry?: string;
  cwd?: string;
  minify?: boolean;
  legalComments?: LegalCommentsMode;
  jsx?: JsxMode;
  sourcemap?: SourcemapMode;
}

/** Result of bundling a plugin entry in memory via `buildPluginBundleInMemory`. */
export interface InMemoryBundleResult {
  entryPath: string;
  bundleBytes: Uint8Array;
  bundleText: string;
  bytes: number;
  sha256: string;
  exceedsBudget: boolean;
  warnings: string[];
}

function resolveBuildFlags(options: BundleBuildOptions): {
  entryPath: string;
  legalComments: LegalCommentsMode;
  jsx?: JsxMode;
  sourcemap?: 'linked' | 'inline' | 'external' | 'both';
  warnings: string[];
} {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const entryRel = options.entry ?? detectDefaultEntry(cwd);
  if (!entryRel) {
    throw new Error(
      `No entry file specified and none auto-detected in ${cwd} (expected src/index.{ts,tsx,js,jsx}).`,
    );
  }
  const entryPath = path.resolve(cwd, entryRel);
  if (!fs.existsSync(entryPath)) {
    throw new Error(`Entry file not found: ${entryPath}`);
  }

  const warnings: string[] = [];
  const legalComments: LegalCommentsMode = options.legalComments ?? 'eof';
  if (!VALID_LEGAL_COMMENTS.has(legalComments)) {
    throw new Error(
      `Invalid legalComments "${legalComments}". Allowed: ${[...VALID_LEGAL_COMMENTS].join(', ')}`,
    );
  }
  if (legalComments === 'linked' || legalComments === 'external') {
    warnings.push(
      `legalComments="${legalComments}" emits a sidecar file that cannot load inside OAKS single-file blob: iframes; prefer "eof" or "inline".`,
    );
  }

  if (options.jsx && !VALID_JSX_MODES.has(options.jsx)) {
    throw new Error(`Invalid jsx "${options.jsx}". Allowed: ${[...VALID_JSX_MODES].join(', ')}`);
  }

  let sourcemap: 'linked' | 'inline' | 'external' | 'both' | undefined;
  if (options.sourcemap === true) {
    sourcemap = 'inline';
  } else if (typeof options.sourcemap === 'string') {
    if (!VALID_SOURCEMAPS.has(options.sourcemap)) {
      throw new Error(
        `Invalid sourcemap "${options.sourcemap}". Allowed: ${[...VALID_SOURCEMAPS].join(', ')}`,
      );
    }
    sourcemap = options.sourcemap;
    if (sourcemap === 'linked' || sourcemap === 'external') {
      warnings.push(
        `sourcemap="${sourcemap}" emits a sidecar .map file that cannot load inside OAKS blob: iframes; prefer "inline".`,
      );
    }
  }

  return { entryPath, legalComments, jsx: options.jsx, sourcemap, warnings };
}

const FETCH_BLOB_RE = /\bfetch\s*\(\s*['"`]blob:/i;

function checkBundleAntiPatterns(bundleText: string): string[] {
  const warnings: string[] = [];
  if (FETCH_BLOB_RE.test(bundleText)) {
    warnings.push(
      `Bundle appears to call fetch('blob:...') which is blocked under OAKS's zero-egress CSP; use blobUrlToDataUrl() from @oaksjs/plugin/helpers instead.`,
    );
  }
  return warnings;
}

/**
 * Bundles a plugin completely in memory (zero disk writes) — used by `oaks dev`
 * so live dev sessions never mutate `manifest.json` or clobber `dist/plugin.js`.
 */
export async function buildPluginBundleInMemory(
  options: BundleBuildOptions,
): Promise<InMemoryBundleResult> {
  const { entryPath, legalComments, jsx, sourcemap, warnings } = resolveBuildFlags(options);
  const safeSourcemap = sourcemap === 'linked' || sourcemap === 'external' ? 'inline' : sourcemap;
  const safeLegal =
    legalComments === 'linked' || legalComments === 'external' ? 'eof' : legalComments;

  const result = await build({
    entryPoints: [entryPath],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: ['es2022'],
    minify: options.minify ?? false,
    loader: DEFAULT_ASSET_LOADERS,
    legalComments: safeLegal,
    ...(jsx ? { jsx } : {}),
    ...(safeSourcemap ? { sourcemap: safeSourcemap } : {}),
  });

  const outFile = result.outputFiles[0];
  if (!outFile) {
    throw new Error('esbuild produced no output bundle');
  }
  const bundleBytes = outFile.contents;
  const sha256 = crypto.createHash('sha256').update(bundleBytes).digest('hex');
  const exceedsBudget = bundleBytes.byteLength > MAX_REGISTRY_BUNDLE_BYTES;
  if (exceedsBudget) {
    warnings.push(
      `Bundle size (${bundleBytes.byteLength} bytes) exceeds the 3 MB OAKS registry budget (${MAX_REGISTRY_BUNDLE_BYTES} bytes).`,
    );
  }
  warnings.push(...checkBundleAntiPatterns(outFile.text));

  return {
    entryPath,
    bundleBytes,
    bundleText: outFile.text,
    bytes: bundleBytes.byteLength,
    sha256,
    exceedsBudget,
    warnings,
  };
}

/** Options for bundling, validating, and stamping SHA-256 via `packPlugin`. */
export interface PackPluginOptions extends BundleBuildOptions {
  /** Output bundle path. Defaults to local `manifest.bundleUrl` or `dist/plugin.js`. */
  out?: string;
  /** Source manifest path. Defaults to `manifest.json`. */
  manifest?: string;
  /** Emit assembled, validated manifest JSON to a separate output file (e.g. `dist/manifest.json`) without mutating source `manifest.json`. */
  manifestOut?: string;
  /** Overwrite `manifest.json#sha256` in place with the computed digest (mutually exclusive with `manifestOut`). */
  updateManifest?: boolean;
  /** Override `manifest.bundleUrl` in the assembled manifest (e.g. immutable release URL in CI). */
  bundleUrl?: string;
  /** Override `manifest.version` in the assembled manifest. */
  version?: string;
  /** Override `manifest.releaseDate` (`YYYY-MM-DD`) in the assembled manifest. */
  releaseDate?: string;
  /** Markdown file to embed as `manifest.readme` (auto-discovers sibling `PLUGIN_README.md` if omitted). */
  readme?: string;
  /** Keep-a-Changelog Markdown file to parse into `manifest.changelog` (auto-discovers sibling `CHANGELOG.md` if omitted). */
  changelog?: string;
  /** Skip bundling and only hash + validate an existing output bundle. */
  hashOnly?: boolean;
  /** Allow `http://localhost` in `manifest.networkAccess` during local testing only. */
  allowLocalHttp?: boolean;
}

/** Output metadata and warnings returned by `packPlugin` and `validateBundleManifest`. */
export interface PackPluginResult {
  outPath: string;
  manifestPath?: string;
  /** Path where the assembled manifest was written when `manifestOut` was provided. */
  manifestOutPath?: string;
  bytes: number;
  sha256: string;
  manifest?: PluginManifest;
  exceedsBudget: boolean;
  warnings: string[];
}

function writeFileAtomic(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

/** Bundles a plugin entry into a single offline IIFE JS file, assembles & validates `manifest.json`, and emits or updates the manifest. */
export async function packPlugin(options: PackPluginOptions): Promise<PackPluginResult> {
  if (options.manifestOut && options.updateManifest) {
    throw new Error(
      'Cannot combine --manifest-out with --update-manifest; use --manifest-out to emit a built manifest without mutating the source manifest.',
    );
  }

  const cwd = path.resolve(options.cwd ?? process.cwd());
  const manifestExplicit = options.manifest !== undefined || options.manifestOut !== undefined;
  const manifestPath = path.resolve(cwd, options.manifest ?? 'manifest.json');
  const manifestOutPath = options.manifestOut ? path.resolve(cwd, options.manifestOut) : undefined;
  if (manifestExplicit && !fs.existsSync(manifestPath)) {
    throw new Error(`Manifest file not found: ${manifestPath}`);
  }

  // Infer default --out from local manifest.bundleUrl when --out is omitted
  let defaultOut = 'dist/plugin.js';
  if (!options.out && fs.existsSync(manifestPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { bundleUrl?: unknown };
      if (typeof parsed.bundleUrl === 'string' && !/^https?:\/\//i.test(parsed.bundleUrl)) {
        defaultOut = path.resolve(path.dirname(manifestPath), parsed.bundleUrl);
      }
    } catch {
      // let full validation report malformed JSON below
    }
  }
  const outPath = path.resolve(cwd, options.out ?? defaultOut);
  const warnings: string[] = [];

  if (!options.hashOnly) {
    const resolved = resolveBuildFlags(options);
    warnings.push(...resolved.warnings);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    await build({
      entryPoints: [resolved.entryPath],
      outfile: outPath,
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: ['es2022'],
      minify: options.minify ?? true,
      loader: DEFAULT_ASSET_LOADERS,
      legalComments: resolved.legalComments,
      ...(resolved.jsx ? { jsx: resolved.jsx } : {}),
      ...(resolved.sourcemap ? { sourcemap: resolved.sourcemap } : {}),
    });
  }

  const { bytes, sha256, exceedsBudget } = inspectBundle(outPath, warnings);

  let validatedManifest: PluginManifest | undefined;
  let resolvedManifestPath: string | undefined;

  if (fs.existsSync(manifestPath)) {
    resolvedManifestPath = manifestPath;
    const assembled = assembleManifest({
      manifestPath,
      cwd,
      manifestOutDir: manifestOutPath ? path.dirname(manifestOutPath) : undefined,
      bundleOutPath: outPath,
      sha256,
      overrideSha256: Boolean(options.updateManifest || manifestOutPath),
      bundleUrl: options.bundleUrl,
      version: options.version,
      releaseDate: options.releaseDate,
      readmePath: options.readme,
      changelogPath: options.changelog,
    });
    warnings.push(...assembled.warnings);

    const validation = validatePluginManifest(assembled.manifest, {
      allowLocalHttpNetworkAccess: Boolean(options.allowLocalHttp),
    });
    if (!validation.valid || !validation.manifest) {
      throw new Error(`Manifest validation failed:\n- ${validation.errors.join('\n- ')}`);
    }
    if (validation.manifest.sha256 !== sha256) {
      throw new Error(
        `SHA-256 mismatch: manifest has ${validation.manifest.sha256}, bundle is ${sha256}`,
      );
    }

    if (manifestOutPath) {
      fs.mkdirSync(path.dirname(manifestOutPath), { recursive: true });
      writeFileAtomic(manifestOutPath, JSON.stringify(validation.manifest, null, 2) + '\n');
    } else if (options.updateManifest && assembled.rawManifest.sha256 !== sha256) {
      const updatedSource = { ...assembled.rawManifest, sha256 };
      writeFileAtomic(manifestPath, JSON.stringify(updatedSource, null, 2) + '\n');
    }
    validatedManifest = validation.manifest;
  }

  return {
    outPath,
    ...(resolvedManifestPath ? { manifestPath: resolvedManifestPath } : {}),
    ...(manifestOutPath ? { manifestOutPath } : {}),
    bytes,
    sha256,
    ...(validatedManifest ? { manifest: validatedManifest } : {}),
    exceedsBudget,
    warnings,
  };
}

function inspectBundle(outPath: string, warnings: string[], enforceBudget = false) {
  if (!fs.existsSync(outPath)) {
    throw new Error(`Bundle file not found: ${outPath}`);
  }

  const bundleBytes = fs.readFileSync(outPath);
  const sha256 = crypto.createHash('sha256').update(bundleBytes).digest('hex');
  const exceedsBudget = bundleBytes.byteLength > MAX_REGISTRY_BUNDLE_BYTES;

  if (exceedsBudget) {
    const message = `Bundle size (${bundleBytes.byteLength} bytes) exceeds the 3 MB OAKS registry budget (${MAX_REGISTRY_BUNDLE_BYTES} bytes).`;
    if (enforceBudget) throw new Error(message);
    warnings.push(message);
  }
  warnings.push(...checkBundleAntiPatterns(bundleBytes.toString('utf8')));

  return { bytes: bundleBytes.byteLength, sha256, exceedsBudget };
}

/** Options for validating a plugin `manifest.json` and bundle digest via `validateBundleManifest`. */
export interface ValidateBundleOptions {
  /** Source allows assembly; artifact validates raw JSON; registry also enforces size. */
  mode?: 'source' | 'artifact' | 'registry';
  manifest?: string;
  bundle?: string;
  cwd?: string;
  allowLocalHttp?: boolean;
}

/** Validates `manifest.json` (source or assembled) against the OAKS v1 schema and verifies its `sha256` against the local bundle bytes. */
export async function validateBundleManifest(
  options: ValidateBundleOptions = {},
): Promise<PackPluginResult & { digest: 'compared' | 'inferred' }> {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const manifestPath = path.resolve(cwd, options.manifest ?? 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Manifest file not found: ${manifestPath}`);
  }
  const rawParsed: unknown = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!rawParsed || typeof rawParsed !== 'object' || Array.isArray(rawParsed)) {
    throw new Error(`Manifest must be a JSON object: ${manifestPath}`);
  }
  const rawManifest = rawParsed as Record<string, unknown>;

  const mode = options.mode ?? 'source';
  const validation =
    mode === 'source'
      ? undefined
      : validatePluginManifest(rawManifest, {
          allowLocalHttpNetworkAccess: Boolean(options.allowLocalHttp),
        });
  if (validation && (!validation.valid || !validation.manifest)) {
    throw new Error(`Manifest validation failed:\n- ${validation.errors.join('\n- ')}`);
  }

  let outPath: string;
  if (options.bundle) {
    outPath = path.resolve(cwd, options.bundle);
  } else if (typeof rawManifest.bundleUrl === 'string' && rawManifest.bundleUrl.trim()) {
    if (/^https?:\/\//i.test(rawManifest.bundleUrl)) {
      throw new Error(
        `Manifest bundleUrl is remote (${rawManifest.bundleUrl}); pass --bundle <local-file> to verify locally.`,
      );
    }
    outPath = path.resolve(path.dirname(manifestPath), rawManifest.bundleUrl);
  } else {
    outPath = path.resolve(cwd, 'dist/plugin.js');
  }

  if (validation?.manifest) {
    const warnings: string[] = [];
    const result = inspectBundle(outPath, warnings, mode === 'registry');
    if (validation.manifest.sha256 !== result.sha256) {
      throw new Error(
        `SHA-256 mismatch: manifest has ${validation.manifest.sha256}, bundle is ${result.sha256}`,
      );
    }
    return {
      ...result,
      digest: 'compared',
      outPath,
      manifestPath,
      manifest: validation.manifest,
      warnings,
    };
  }

  const result = await packPlugin({
    cwd,
    manifest: manifestPath,
    out: outPath,
    hashOnly: true,
    allowLocalHttp: options.allowLocalHttp,
  });
  if (rawManifest.sha256 === undefined)
    result.warnings.push('Source sha256 inferred from bundle; no supplied digest to compare.');
  if (rawManifest.bundleUrl === undefined)
    result.warnings.push('Source bundleUrl inferred from local bundle path.');
  return { ...result, digest: rawManifest.sha256 === undefined ? 'inferred' : 'compared' };
}
