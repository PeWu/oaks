import { GedcomDataSource } from './gedcom-source.js';

/**
 * Normalizes Google Drive share URLs into direct download URLs.
 */
export function normalizeGedcomUrl(rawUrl: string): string {
  let url = rawUrl.trim();
  const driveMatch1 = /^https:\/\/drive\.google\.com\/file\/d\/([^/?#]+)\//.exec(url);
  if (driveMatch1) {
    url = `https://drive.google.com/uc?id=${driveMatch1[1]}&export=download`;
  } else {
    const driveMatch2 = /^https:\/\/drive\.google\.com\/open\?id=([^&#]+)/.exec(url);
    if (driveMatch2) {
      url = `https://drive.google.com/uc?id=${driveMatch2[1]}&export=download`;
    }
  }
  return url;
}

/** Options for fetching a remote `.ged` or `.gdz` file via `loadGedcomFromUrl`. */
export interface LoadGedcomUrlOptions {
  url: string;
  /** Force CORS proxy immediately (requires `corsProxyUrl`); if false/omitted, tries direct fetch first and falls back when `corsProxyUrl` is set and `allowCorsProxyFallback !== false`. */
  useCorsProxy?: boolean;
  allowCorsProxyFallback?: boolean;
  /** Optional prefix-style CORS proxy URL (e.g. `https://proxy.example/`). */
  corsProxyUrl?: string;
  label?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

/** Loaded `GedcomDataSource` and fetch metadata returned by `loadGedcomFromUrl`. */
export interface LoadGedcomUrlResult {
  dataSource: GedcomDataSource;
  normalizedUrl: string;
  usedCorsProxy: boolean;
  proxyOrigin?: string;
}

function buildProxiedUrl(proxyPrefix: string, targetUrl: string): string {
  const prefix = proxyPrefix.endsWith('/') ? proxyPrefix : `${proxyPrefix}/`;
  return `${prefix}${targetUrl}`;
}

function extractOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

/**
 * Loads a GEDCOM or GEDZIP (`.gdz`) file from a user-provided HTTPS (or local test HTTP) URL,
 * trying direct CORS fetch first and optionally falling back to a caller-supplied CORS proxy
 * with explicit provenance flags.
 */
export async function loadGedcomFromUrl(
  options: LoadGedcomUrlOptions,
): Promise<LoadGedcomUrlResult> {
  const normalizedUrl = normalizeGedcomUrl(options.url);
  let parsed: URL;
  try {
    parsed = new URL(normalizedUrl);
  } catch {
    throw new Error(`Invalid GEDCOM URL: "${options.url}"`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Unsupported URL protocol "${parsed.protocol}": expected https://`);
  }

  const fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));
  const corsProxyUrl = options.corsProxyUrl?.trim() || undefined;
  const allowFallback = Boolean(corsProxyUrl) && options.allowCorsProxyFallback !== false;

  const fetchBuffer = async (target: string): Promise<ArrayBuffer> => {
    const resp = await fetchImpl(target, { signal: options.signal });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} ${resp.statusText} loading ${target}`);
    }
    return resp.arrayBuffer();
  };

  let buffer: ArrayBuffer;
  let usedCorsProxy = false;
  let proxyOrigin: string | undefined;

  if (options.useCorsProxy) {
    if (!corsProxyUrl) {
      throw new Error('useCorsProxy requires a configured corsProxyUrl');
    }
    buffer = await fetchBuffer(buildProxiedUrl(corsProxyUrl, normalizedUrl));
    usedCorsProxy = true;
    proxyOrigin = extractOrigin(corsProxyUrl);
  } else {
    try {
      buffer = await fetchBuffer(normalizedUrl);
    } catch (directErr) {
      if (options.signal?.aborted || !allowFallback || !corsProxyUrl) {
        throw directErr;
      }
      buffer = await fetchBuffer(buildProxiedUrl(corsProxyUrl, normalizedUrl));
      usedCorsProxy = true;
      proxyOrigin = extractOrigin(corsProxyUrl);
    }
  }

  const label =
    options.label ??
    (decodeURIComponent(parsed.pathname.split('/').pop() || '') || parsed.hostname);

  const dataSource = GedcomDataSource.fromBuffer(`url:${normalizedUrl}`, label, buffer, {
    baseUrl: normalizedUrl,
    usedCorsProxy,
    proxyOrigin,
    corsProxyUrl,
    allowCorsProxyFallback: allowFallback,
    fetchImpl,
  });

  return {
    dataSource,
    normalizedUrl,
    usedCorsProxy,
    proxyOrigin,
  };
}
