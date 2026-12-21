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
  /** Fetch timeout in ms when no `signal` is provided (or combined with `signal`). Defaults to 30,000 ms. */
  timeoutMs?: number;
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

const DEFAULT_FETCH_TIMEOUT_MS = 30_000;

function looksLikeHtmlBuffer(buffer: ArrayBuffer): boolean {
  const bytes = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 512));
  const head = new TextDecoder('utf-8', { fatal: false })
    .decode(bytes)
    .replace(/^\uFEFF/, '')
    .trimStart()
    .toLowerCase();
  return head.startsWith('<!doctype html') || head.startsWith('<html');
}

function createFetchTimeoutSignal(
  userSignal: AbortSignal | undefined,
  timeoutMs: number | undefined,
): { signal: AbortSignal | undefined; cleanup: () => void; timedOut: () => boolean } {
  const effectiveTimeout = timeoutMs ?? (userSignal ? undefined : DEFAULT_FETCH_TIMEOUT_MS);
  if (
    effectiveTimeout === undefined ||
    !Number.isFinite(effectiveTimeout) ||
    effectiveTimeout <= 0
  ) {
    return { signal: userSignal, cleanup: () => {}, timedOut: () => false };
  }
  const controller = new AbortController();
  let didTimeout = false;
  const timer = setTimeout(() => {
    didTimeout = true;
    controller.abort(new Error(`Timed out loading GEDCOM URL after ${effectiveTimeout} ms`));
  }, effectiveTimeout);

  const onUserAbort = () => controller.abort(userSignal?.reason);
  if (userSignal) {
    if (userSignal.aborted) {
      clearTimeout(timer);
      controller.abort(userSignal.reason);
    } else {
      userSignal.addEventListener('abort', onUserAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      userSignal?.removeEventListener('abort', onUserAbort);
    },
    timedOut: () => didTimeout,
  };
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
    const { signal, cleanup, timedOut } = createFetchTimeoutSignal(
      options.signal,
      options.timeoutMs,
    );
    try {
      const resp = await fetchImpl(target, { signal });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} ${resp.statusText} loading ${target}`);
      }
      const contentType = (resp.headers?.get('content-type') ?? '').toLowerCase();
      const buf = await resp.arrayBuffer();
      if (
        contentType.includes('text/html') ||
        contentType.includes('application/xhtml+xml') ||
        looksLikeHtmlBuffer(buf)
      ) {
        throw new Error(
          `The URL returned an HTML web page instead of a GEDCOM (.ged/.gdz) file. Provide a direct download URL to the raw file.`,
        );
      }
      return buf;
    } catch (err) {
      if (timedOut()) {
        const timeoutErr = new Error(
          `Timed out loading GEDCOM URL after ${options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS} ms`,
        ) as Error & { code?: string };
        timeoutErr.code = 'TIMEOUT';
        throw timeoutErr;
      }
      throw err;
    } finally {
      cleanup();
    }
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
