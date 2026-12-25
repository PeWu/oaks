import { validatePluginManifest } from '@oaksjs/plugin/manifest';
import type { PluginManifest } from '@oaksjs/plugin/types';
import { sha256Hex } from './crypto.js';

/** Validated plugin manifest paired with its SHA-256-verified JavaScript bundle text. */
export interface VerifiedPluginBundle {
  manifest: PluginManifest;
  bundleText: string;
  resolvedBundleUrl: string;
  sha256: string;
}

/** Configuration options for `PluginBundleLoader` (custom `fetch`, local test overrides). */
export interface BundleLoaderOptions {
  fetchImpl?: typeof fetch;
  allowLocalHttpNetworkAccess?: boolean;
  /** When `true`, reject unknown manifest properties/formats/queries. Defaults to `false` for runtime forward compatibility. */
  strictManifest?: boolean;
}

/**
 * Fetches and validates plugin manifests and single-file JS bundles, verifying
 * exact SHA-256 digests prior to caching and iframe execution.
 */
export class PluginBundleLoader {
  private readonly cache = new Map<string, string>();
  private readonly fetchImpl: typeof fetch;
  private readonly allowLocalHttpNetworkAccess: boolean;
  private readonly strictManifest: boolean;

  constructor(options?: BundleLoaderOptions) {
    this.fetchImpl = options?.fetchImpl ?? ((...args) => fetch(...args));
    this.allowLocalHttpNetworkAccess = Boolean(options?.allowLocalHttpNetworkAccess);
    this.strictManifest = Boolean(options?.strictManifest);
  }

  async fetchManifest(manifestUrl: string): Promise<PluginManifest> {
    const resp = await this.fetchImpl(manifestUrl);
    if (!resp.ok) {
      throw new Error(
        `Failed to fetch manifest (${resp.status} ${resp.statusText}): ${manifestUrl}`,
      );
    }
    const json: unknown = await resp.json();
    const result = validatePluginManifest(json, {
      allowLocalHttpNetworkAccess: this.allowLocalHttpNetworkAccess,
      strict: this.strictManifest,
    });
    if (!result.valid || !result.manifest) {
      throw new Error(`Invalid plugin manifest: ${result.errors.join('; ')}`);
    }
    return result.manifest;
  }

  /**
   * Resolves `manifest.bundleUrl` (relative to `baseUrl` if given), verifies the
   * SHA-256 digest of the raw bytes, and caches the verified bundle text by
   * `(resolvedBundleUrl, sha256)` so DataSource switches never re-fetch.
   */
  async loadVerifiedBundle(
    manifest: PluginManifest,
    baseUrl?: string,
  ): Promise<VerifiedPluginBundle> {
    const validation = validatePluginManifest(manifest, {
      allowLocalHttpNetworkAccess: this.allowLocalHttpNetworkAccess,
      strict: this.strictManifest,
    });
    if (!validation.valid) {
      throw new Error(`Invalid plugin manifest: ${validation.errors.join('; ')}`);
    }

    const resolvedBundleUrl = baseUrl
      ? new URL(manifest.bundleUrl, baseUrl).href
      : manifest.bundleUrl;

    const cacheKey = `${resolvedBundleUrl}::${manifest.sha256}`;
    const cached = this.cache.get(cacheKey);
    if (cached !== undefined) {
      return {
        manifest,
        bundleText: cached,
        resolvedBundleUrl,
        sha256: manifest.sha256,
      };
    }

    const resp = await this.fetchImpl(resolvedBundleUrl);
    if (!resp.ok) {
      throw new Error(
        `Failed to fetch plugin bundle (${resp.status} ${resp.statusText}): ${resolvedBundleUrl}`,
      );
    }

    const bytes = new Uint8Array(await resp.arrayBuffer());
    const actualHash = await sha256Hex(bytes);
    if (actualHash !== manifest.sha256) {
      throw new Error(
        `SHA-256 integrity check failed for "${manifest.id}": expected ${manifest.sha256}, got ${actualHash}`,
      );
    }

    const bundleText = new TextDecoder('utf-8').decode(bytes);
    this.cache.set(cacheKey, bundleText);

    return {
      manifest,
      bundleText,
      resolvedBundleUrl,
      sha256: actualHash,
    };
  }

  /** Pre-populates cache (useful for tests or bundled local fixtures). */
  primeCache(bundleUrl: string, sha256: string, bundleText: string): void {
    this.cache.set(`${bundleUrl}::${sha256}`, bundleText);
  }

  hasCached(bundleUrl: string, sha256: string): boolean {
    return this.cache.has(`${bundleUrl}::${sha256}`);
  }

  clearCache(): void {
    this.cache.clear();
  }
}
