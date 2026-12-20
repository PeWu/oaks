/**
 * Optional, tree-shakeable helper utilities for OAKS v1 visualization plugins.
 * Import via `@oaksjs/plugin/helpers` so plugins that don't need them pay 0 bytes.
 * Zero runtime dependencies.
 */
import {
  createPlugin,
  getTrackedMediaBlob,
  OaksProtocolError,
  type OaksPluginCallbacks,
  type OaksPluginContext,
  type OaksPluginHandle,
} from './client.js';
import type {
  DataFormat,
  SettingsValues,
  Sex,
  SimpleData,
  SimpleDate,
  SimpleDateParts,
  SimpleDateQualifier,
  SimpleEvent,
  SimpleFamily,
  SimpleIndividual,
  SourceInfo,
  SubgraphResponse,
  ThemeMode,
} from './types.js';

// ---------------------------------------------------------------------------
// Safe Escaping (XSS / SVG Injection Prevention)
// ---------------------------------------------------------------------------

const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const XML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
};

// eslint-disable-next-line no-control-regex
const ILLEGAL_XML_CONTROL_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

/** Escapes untrusted genealogy strings for safe HTML interpolation. */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}

/** Escapes untrusted genealogy strings for safe SVG / XML text & attribute interpolation, stripping illegal XML 1.0 control characters. */
export function escapeXml(value: string): string {
  return value
    .replace(ILLEGAL_XML_CONTROL_RE, '')
    .replace(/[&<>"']/g, (ch) => XML_ESCAPE_MAP[ch] ?? ch);
}

// ---------------------------------------------------------------------------
// Style Injection (Bundled CSS)
// ---------------------------------------------------------------------------

/**
 * Idempotently injects bundled CSS text into `document.head` (reusing an
 * existing `<style id="...">` element when `id` is provided).
 */
export function injectStyle(css: string, id?: string): HTMLStyleElement {
  if (id) {
    const existing = document.getElementById(id);
    if (existing && existing.tagName.toLowerCase() === 'style') {
      existing.textContent = css;
      return existing as HTMLStyleElement;
    }
  }
  const style = document.createElement('style');
  if (id) style.id = id;
  style.textContent = css;
  (document.head ?? document.documentElement).appendChild(style);
  return style;
}

// ---------------------------------------------------------------------------
// Date & Lifespan Formatting
// ---------------------------------------------------------------------------

/** Formatting options for `formatSimpleDate` and `formatLifespan`. */
export interface FormatDateOptions {
  /** BCP-47 locale tag, e.g. `'en'`, `'pl'`, `'de'`, `'fr'`. Defaults to `'en'`. */
  locale?: string;
  /** Month style when month is present. Defaults to `'short'`. */
  monthStyle?: 'numeric' | 'short' | 'long';
  /** Include qualifier prefixes (`c.`, `bef.`, `aft.`, etc.). Defaults to `true`. */
  includeQualifier?: boolean;
}

interface QualifierLabels {
  about: string;
  before: string;
  after: string;
  calculated: string;
  estimated: string;
  betweenPrefix: string;
  betweenJoin: string;
  fromPrefix: string;
  fromJoin: string;
  born: string;
  died: string;
}

const QUALIFIER_LABELS: Record<string, QualifierLabels> = {
  en: {
    about: 'c. ',
    before: 'bef. ',
    after: 'aft. ',
    calculated: 'calc. ',
    estimated: 'est. ',
    betweenPrefix: 'bet. ',
    betweenJoin: '–',
    fromPrefix: '',
    fromJoin: '–',
    born: 'b. ',
    died: 'd. ',
  },
  pl: {
    about: 'ok. ',
    before: 'przed ',
    after: 'po ',
    calculated: 'obl. ',
    estimated: 'szac. ',
    betweenPrefix: 'między ',
    betweenJoin: ' a ',
    fromPrefix: '',
    fromJoin: '–',
    born: 'ur. ',
    died: 'zm. ',
  },
  de: {
    about: 'ca. ',
    before: 'vor ',
    after: 'nach ',
    calculated: 'ber. ',
    estimated: 'gesch. ',
    betweenPrefix: 'zw. ',
    betweenJoin: ' u. ',
    fromPrefix: '',
    fromJoin: '–',
    born: '* ',
    died: '† ',
  },
  fr: {
    about: 'v. ',
    before: 'av. ',
    after: 'ap. ',
    calculated: 'calc. ',
    estimated: 'est. ',
    betweenPrefix: 'entre ',
    betweenJoin: ' et ',
    fromPrefix: '',
    fromJoin: '–',
    born: 'n. ',
    died: 'd. ',
  },
};

function getQualifierLabels(locale: string): QualifierLabels {
  const base = locale.toLowerCase().split(/[-_]/)[0] ?? 'en';
  return QUALIFIER_LABELS[base] ?? QUALIFIER_LABELS.en!;
}

function formatDateParts(
  parts: SimpleDateParts,
  locale: string,
  monthStyle: 'numeric' | 'short' | 'long',
): string {
  const { year, month, day } = parts;
  if (year === undefined && month === undefined && day === undefined) return '';

  if (year !== undefined && month === undefined && day === undefined) {
    return String(year);
  }

  const validDay =
    day !== undefined && Number.isInteger(day) && day >= 1 && day <= 31 ? day : undefined;

  if (month !== undefined && Number.isInteger(month) && month >= 1 && month <= 12) {
    if (monthStyle === 'numeric') {
      const mm = String(month).padStart(2, '0');
      const dd = validDay !== undefined ? String(validDay).padStart(2, '0') : '';
      if (year !== undefined && dd) return `${year}-${mm}-${dd}`;
      if (year !== undefined) return `${year}-${mm}`;
      return dd ? `${mm}-${dd}` : mm;
    }
    try {
      const d = new Date(0);
      d.setUTCFullYear(year ?? 2000, month - 1, validDay ?? 1);
      const opts: Intl.DateTimeFormatOptions = {
        timeZone: 'UTC',
        month: monthStyle,
        ...(year !== undefined ? { year: 'numeric' } : {}),
        ...(validDay !== undefined ? { day: 'numeric' } : {}),
      };
      return new Intl.DateTimeFormat(locale, opts).format(d);
    } catch {
      const mm = String(month).padStart(2, '0');
      const dd = validDay !== undefined ? `-${String(validDay).padStart(2, '0')}` : '';
      return year !== undefined ? `${year}-${mm}${dd}` : `${mm}${dd}`;
    }
  }

  return year !== undefined ? String(year) : '';
}

function applyQualifier(
  startText: string,
  qualifier: SimpleDateQualifier | undefined,
  endText: string,
  labels: QualifierLabels,
): string {
  if (!qualifier || qualifier === 'exact') {
    return endText ? `${startText}–${endText}` : startText;
  }
  switch (qualifier) {
    case 'about':
      return `${labels.about}${startText}`;
    case 'before':
      return `${labels.before}${startText}`;
    case 'after':
      return `${labels.after}${startText}`;
    case 'calculated':
      return `${labels.calculated}${startText}`;
    case 'estimated':
      return `${labels.estimated}${startText}`;
    case 'between':
      return endText
        ? `${labels.betweenPrefix}${startText}${labels.betweenJoin}${endText}`
        : `${labels.betweenPrefix}${startText}`;
    case 'from_to':
      return endText ? `${labels.fromPrefix}${startText}${labels.fromJoin}${endText}` : startText;
  }
}

/**
 * Formats a `SimpleDate` (year-only, month+year, full date, qualified, or range)
 * into a human-readable string, falling back to `date.raw` for free-form dates.
 */
export function formatSimpleDate(date?: SimpleDate, options: FormatDateOptions = {}): string {
  if (!date) return '';
  const locale = options.locale ?? 'en';
  const monthStyle = options.monthStyle ?? 'short';
  const includeQualifier = options.includeQualifier ?? true;

  const startText = formatDateParts(date, locale, monthStyle);
  if (!startText) {
    return date.raw?.trim() ?? '';
  }

  const endText = date.end ? formatDateParts(date.end, locale, monthStyle) : '';
  if (!includeQualifier) {
    return endText ? `${startText}–${endText}` : startText;
  }
  return applyQualifier(startText, date.qualifier, endText, getQualifierLabels(locale));
}

/**
 * Formats just the year (plus optional qualifier) from a `SimpleDate`,
 * falling back to `date.raw` if no numeric year is available.
 */
export function formatYear(date?: SimpleDate, options: FormatDateOptions = {}): string {
  if (!date) return '';
  if (date.year === undefined) return date.raw?.trim() ?? '';
  const locale = options.locale ?? 'en';
  const includeQualifier = options.includeQualifier ?? true;
  const startText = String(date.year);
  const endText = date.end?.year !== undefined ? String(date.end.year) : '';
  if (!includeQualifier) {
    return endText ? `${startText}–${endText}` : startText;
  }
  return applyQualifier(startText, date.qualifier, endText, getQualifierLabels(locale));
}

function extractDate(value?: SimpleEvent | SimpleDate): SimpleDate | undefined {
  if (!value) return undefined;
  if ('date' in value || 'place' in value || 'type' in value || 'description' in value) {
    return (value as SimpleEvent).date;
  }
  return value as SimpleDate;
}

/**
 * Formats a compact lifespan string (e.g. `"1892–1964"`, `"b. 1990"`, `"d. 1945"`).
 */
export function formatLifespan(
  birth?: SimpleEvent | SimpleDate,
  death?: SimpleEvent | SimpleDate,
  options: FormatDateOptions = {},
): string {
  const b = formatYear(extractDate(birth), options);
  const d = formatYear(extractDate(death), options);
  if (b && d) return `${b}–${d}`;
  const labels = getQualifierLabels(options.locale ?? 'en');
  if (b) return `${labels.born}${b}`;
  if (d) return `${labels.died}${d}`;
  return '';
}

// ---------------------------------------------------------------------------
// SimpleData Graph Indexing, Merging & Traversal
// ---------------------------------------------------------------------------

/** In-memory lookup maps and relation helpers built from a `SimpleData` subgraph. */
export interface SimpleDataIndex {
  readonly peopleById: ReadonlyMap<string, SimpleIndividual>;
  readonly familiesById: ReadonlyMap<string, SimpleFamily>;
  getPerson(id: string | null | undefined): SimpleIndividual | undefined;
  getFamily(id: string | null | undefined): SimpleFamily | undefined;
  getParents(personId: string): SimpleIndividual[];
  getSpouses(personId: string): SimpleIndividual[];
  getChildren(personId: string): SimpleIndividual[];
  getSiblings(personId: string): SimpleIndividual[];
  /** True when any referenced parent family or parent ID is absent from the subgraph. */
  hasUnfetchedParents(personId: string): boolean;
  /** True when any referenced spouse family or member ID is absent from the subgraph. */
  hasUnfetchedSpouseFamilies(personId: string): boolean;
}

/**
 * Deduplicates and merges two `SimpleData` subgraphs (useful for incremental
 * branch expansion on lazy remote data sources).
 */
export function mergeSimpleData(base: SimpleData, incoming: SimpleData): SimpleData {
  const peopleById = new Map<string, SimpleIndividual>();
  for (const ind of base.individuals) {
    peopleById.set(ind.id, ind);
  }
  for (const ind of incoming.individuals) {
    const prev = peopleById.get(ind.id);
    if (!prev) {
      peopleById.set(ind.id, ind);
    } else {
      peopleById.set(ind.id, {
        ...prev,
        ...ind,
        famc: [...new Set([...prev.famc, ...ind.famc])],
        fams: [...new Set([...prev.fams, ...ind.fams])],
        mediaIds: [...new Set([...prev.mediaIds, ...ind.mediaIds])],
      });
    }
  }

  const familiesById = new Map<string, SimpleFamily>();
  for (const fam of base.families) {
    familiesById.set(fam.id, fam);
  }
  for (const fam of incoming.families) {
    const prev = familiesById.get(fam.id);
    if (!prev) {
      familiesById.set(fam.id, fam);
    } else {
      familiesById.set(fam.id, {
        ...prev,
        ...fam,
        husb: fam.husb ?? prev.husb,
        wife: fam.wife ?? prev.wife,
        children: [...new Set([...prev.children, ...fam.children])],
      });
    }
  }

  return {
    individuals: [...peopleById.values()],
    families: [...familiesById.values()],
  };
}

/**
 * Builds an indexed lookup structure over `SimpleData` with deduplicated
 * relationship helpers and unfetched-frontier detection.
 */
export function indexSimpleData(data: SimpleData): SimpleDataIndex {
  const peopleById = new Map<string, SimpleIndividual>();
  for (const ind of data.individuals) {
    peopleById.set(ind.id, ind);
  }
  const familiesById = new Map<string, SimpleFamily>();
  for (const fam of data.families) {
    familiesById.set(fam.id, fam);
  }

  const resolveUnique = (
    ids: Iterable<string | undefined>,
    excludeId?: string,
  ): SimpleIndividual[] => {
    const seen = new Set<string>();
    const out: SimpleIndividual[] = [];
    for (const id of ids) {
      if (!id || id === excludeId || seen.has(id)) continue;
      seen.add(id);
      const person = peopleById.get(id);
      if (person) out.push(person);
    }
    return out;
  };

  return {
    peopleById,
    familiesById,
    getPerson: (id) => (id ? peopleById.get(id) : undefined),
    getFamily: (id) => (id ? familiesById.get(id) : undefined),
    getParents(personId: string) {
      const person = peopleById.get(personId);
      if (!person) return [];
      const ids: (string | undefined)[] = [];
      for (const fid of person.famc) {
        const fam = familiesById.get(fid);
        if (fam) {
          ids.push(fam.husb, fam.wife);
        }
      }
      return resolveUnique(ids, personId);
    },
    getSpouses(personId: string) {
      const person = peopleById.get(personId);
      if (!person) return [];
      const ids: (string | undefined)[] = [];
      for (const fid of person.fams) {
        const fam = familiesById.get(fid);
        if (fam) {
          if (fam.husb && fam.husb !== personId) ids.push(fam.husb);
          if (fam.wife && fam.wife !== personId) ids.push(fam.wife);
        }
      }
      return resolveUnique(ids, personId);
    },
    getChildren(personId: string) {
      const person = peopleById.get(personId);
      if (!person) return [];
      const ids: string[] = [];
      for (const fid of person.fams) {
        const fam = familiesById.get(fid);
        if (fam) {
          ids.push(...fam.children);
        }
      }
      return resolveUnique(ids, personId);
    },
    getSiblings(personId: string) {
      const person = peopleById.get(personId);
      if (!person) return [];
      const ids: string[] = [];
      for (const fid of person.famc) {
        const fam = familiesById.get(fid);
        if (fam) {
          ids.push(...fam.children);
        }
      }
      return resolveUnique(ids, personId);
    },
    hasUnfetchedParents(personId: string) {
      const person = peopleById.get(personId);
      if (!person) return false;
      for (const fid of person.famc) {
        const fam = familiesById.get(fid);
        if (!fam) return true;
        if (fam.husb && !peopleById.has(fam.husb)) return true;
        if (fam.wife && !peopleById.has(fam.wife)) return true;
      }
      return false;
    },
    hasUnfetchedSpouseFamilies(personId: string) {
      const person = peopleById.get(personId);
      if (!person) return false;
      for (const fid of person.fams) {
        const fam = familiesById.get(fid);
        if (!fam) return true;
        if (fam.husb && !peopleById.has(fam.husb)) return true;
        if (fam.wife && !peopleById.has(fam.wife)) return true;
        for (const cid of fam.children) {
          if (!peopleById.has(cid)) return true;
        }
      }
      return false;
    },
  };
}

// ---------------------------------------------------------------------------
// Media Object URL Cache (Deduplicates Concurrent getMedia RPCs)
// ---------------------------------------------------------------------------

/** Default resize constraints for requests issued through a `MediaCache`. */
export interface MediaCacheOptions {
  maxWidth?: number;
  maxHeight?: number;
}

/** Cache and in-flight deduplicator for shell-fetched media `blob:` object URLs. */
export interface MediaCache {
  /** Fetches (or returns cached) `blob:` URL for `mediaId`, returning `null` if unavailable. */
  get(
    mediaId: string,
    options?: { maxWidth?: number; maxHeight?: number; signal?: AbortSignal },
  ): Promise<string | null>;
  /** Synchronously returns a previously resolved `blob:` URL if cached. */
  peek(mediaId: string, options?: MediaCacheOptions): string | null | undefined;
  /** Revokes all cached `blob:` URLs and clears internal state. */
  clear(): void;
}

/**
 * Deduplicates concurrent `ctx.getMediaObjectUrl()` requests, caches resolved
 * `blob:` URLs and misses across re-renders, and revokes URLs cleanly on `clear()`.
 */
export function createMediaCache<F extends DataFormat = DataFormat>(
  ctx: Pick<OaksPluginContext<F>, 'getMediaObjectUrl' | 'revokeMediaObjectUrl'>,
  defaults: MediaCacheOptions = {},
): MediaCache {
  const resolved = new Map<string, string | null>();
  const inflight = new Map<string, Promise<string | null>>();
  let generation = 0;

  const keyFor = (mediaId: string, opts?: MediaCacheOptions): string => {
    const w = opts?.maxWidth ?? defaults.maxWidth ?? '';
    const h = opts?.maxHeight ?? defaults.maxHeight ?? '';
    return `${mediaId}@${w}x${h}`;
  };

  return {
    peek(mediaId, opts) {
      return resolved.get(keyFor(mediaId, opts));
    },
    async get(mediaId, opts) {
      const key = keyFor(mediaId, opts);
      if (resolved.has(key)) return resolved.get(key) ?? null;
      const pending = inflight.get(key);
      if (pending) return pending;

      const myGen = generation;
      const req = ctx
        .getMediaObjectUrl(mediaId, {
          maxWidth: opts?.maxWidth ?? defaults.maxWidth,
          maxHeight: opts?.maxHeight ?? defaults.maxHeight,
          signal: opts?.signal,
        })
        .then((url) => {
          if (myGen !== generation) {
            ctx.revokeMediaObjectUrl(url);
            return null;
          }
          resolved.set(key, url);
          return url;
        })
        .catch((err) => {
          if (myGen === generation && !isCancelledError(err)) {
            resolved.set(key, null);
          }
          return null;
        })
        .finally(() => {
          if (inflight.get(key) === req) {
            inflight.delete(key);
          }
        });

      inflight.set(key, req);
      return req;
    },
    clear() {
      generation += 1;
      for (const url of resolved.values()) {
        if (url) ctx.revokeMediaObjectUrl(url);
      }
      resolved.clear();
      inflight.clear();
    },
  };
}

// ---------------------------------------------------------------------------
// Async Render & Cancellation Guards
// ---------------------------------------------------------------------------

/**
 * Returns `true` if `err` represents an expected query cancellation
 * (`OaksProtocolError` with `code === 'CANCELLED'` or DOM `AbortError`).
 */
export function isCancelledError(err: unknown): boolean {
  if (err instanceof OaksProtocolError && err.code === 'CANCELLED') {
    return true;
  }
  if (err && typeof err === 'object') {
    if ('code' in err && (err as { code: unknown }).code === 'CANCELLED') {
      return true;
    }
    if ('name' in err && (err as { name: unknown }).name === 'AbortError') {
      return true;
    }
  }
  return false;
}

/** Cancellation and staleness token passed to a `RenderController` task. */
export interface RenderToken {
  readonly seq: number;
  readonly signal: AbortSignal;
  isCurrent(): boolean;
}

/** Coordinator that cancels superseded async renders and suppresses expected `CANCELLED` errors. */
export interface RenderController {
  /** Aborts any active render and starts a fresh sequence + `AbortController`. */
  begin(): RenderToken;
  /** Aborts the active render without starting a new one (e.g. in `onDestroy`). */
  cancel(): void;
  /**
   * Runs an async render task, aborting any superseded in-flight render and
   * swallowing expected `CANCELLED` errors while rethrowing real failures.
   */
  run<T>(task: (token: RenderToken) => Promise<T>): Promise<T | undefined>;
}

/**
 * Coordinates async plugin renders so rapid navigation cancels obsolete shell RPCs
 * and never triggers uncaught `CANCELLED` fatal errors or stale DOM updates.
 */
export function createRenderController(): RenderController {
  let seq = 0;
  let activeController: AbortController | null = null;

  const cancel = () => {
    seq += 1;
    activeController?.abort();
    activeController = null;
  };

  const begin = (): RenderToken => {
    activeController?.abort();
    const mySeq = ++seq;
    const controller = new AbortController();
    activeController = controller;
    return {
      seq: mySeq,
      signal: controller.signal,
      isCurrent: () => mySeq === seq && !controller.signal.aborted,
    };
  };

  return {
    begin,
    cancel,
    async run<T>(task: (token: RenderToken) => Promise<T>): Promise<T | undefined> {
      const token = begin();
      try {
        const result = await task(token);
        return token.isCurrent() ? result : undefined;
      } catch (err) {
        if (!token.isCurrent() || isCancelledError(err)) {
          return undefined;
        }
        throw err;
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Standalone SVG & PNG Export Helpers (CSP-Safe)
// ---------------------------------------------------------------------------

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to encode blob as data URL'));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error('FileReader error'));
    reader.readAsDataURL(blob);
  });
}

function blobImageUrlToDataUrlViaCanvas(blobUrl: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      if (w <= 0 || h <= 0) {
        reject(new Error('Image has zero dimensions'));
        return;
      }
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx2d = canvas.getContext('2d');
      if (!ctx2d) {
        reject(new Error('Could not obtain 2D canvas context'));
        return;
      }
      ctx2d.drawImage(img, 0, 0);
      try {
        resolve(canvas.toDataURL('image/png'));
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    };
    img.onerror = () => reject(new Error('Failed to load blob image'));
    img.src = blobUrl;
  });
}

/**
 * Converts an `ArrayBuffer` (e.g. from `ctx.getMedia()`) directly into a `data:` URI
 * without touching `fetch()` or network APIs.
 */
export function arrayBufferToDataUrl(data: ArrayBuffer, mimeType: string): Promise<string> {
  return blobToDataUrl(new Blob([data], { type: mimeType || 'application/octet-stream' }));
}

/**
 * Converts a local `blob:` URL (e.g. from `ctx.getMediaObjectUrl`) into an inline `data:` URI.
 * Works under OAKS's zero-egress `default-src 'none'` CSP without calling `fetch('blob:...')`:
 * reads the tracked `Blob` directly from `@oaksjs/plugin` when available, and otherwise falls
 * back to `<img>` + `<canvas>` (permitted by `img-src blob:`).
 */
export async function blobUrlToDataUrl(blobUrl: string): Promise<string> {
  if (!blobUrl.startsWith('blob:')) {
    throw new Error('blobUrlToDataUrl only accepts local blob: URLs');
  }
  const tracked = getTrackedMediaBlob(blobUrl);
  if (tracked) {
    return blobToDataUrl(tracked);
  }
  if (typeof Image !== 'undefined' && typeof document !== 'undefined') {
    return blobImageUrlToDataUrlViaCanvas(blobUrl);
  }
  const response = await fetch(blobUrl);
  if (!response.ok) {
    throw new Error(`Failed to read blob URL (${response.status})`);
  }
  return blobToDataUrl(await response.blob());
}

/**
 * Clones an `SVGSVGElement` and replaces any `<image href="blob:...">`,
 * `xlink:href="blob:..."`, and `<foreignObject>` `<img src="blob:...">` references
 * with inline `data:` URIs so the exported SVG/PNG renders standalone.
 */
export async function inlineSvgBlobImages(svgElement: SVGSVGElement): Promise<SVGSVGElement> {
  const clone = svgElement.cloneNode(true) as SVGSVGElement;
  const cache = new Map<string, Promise<string>>();

  const resolveBlob = (href: string): Promise<string> => {
    let pending = cache.get(href);
    if (!pending) {
      pending = blobUrlToDataUrl(href);
      cache.set(href, pending);
    }
    return pending;
  };

  const svgImages = Array.from(clone.querySelectorAll('image'));
  const htmlImages = Array.from(clone.querySelectorAll('foreignObject img, img'));

  await Promise.all([
    ...svgImages.map(async (img) => {
      const href =
        img.getAttribute('href') ??
        img.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ??
        '';
      if (!href.startsWith('blob:')) return;
      try {
        const dataUrl = await resolveBlob(href);
        img.setAttribute('href', dataUrl);
        if (img.hasAttributeNS('http://www.w3.org/1999/xlink', 'href')) {
          img.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', dataUrl);
        }
      } catch {
        // Leave untouched if blob was revoked or unreadable
      }
    }),
    ...htmlImages.map(async (img) => {
      const src = img.getAttribute('src') ?? '';
      if (!src.startsWith('blob:')) return;
      try {
        const dataUrl = await resolveBlob(src);
        img.setAttribute('src', dataUrl);
      } catch {
        // Leave untouched if blob was revoked or unreadable
      }
    }),
  ]);

  return clone;
}

/** Options controlling SVG cloning, `blob:` image inlining, and CSS embedding in `serializeSvg`. */
export interface SerializeSvgOptions {
  /** Convert `blob:` `<image>` and `<foreignObject> <img>` hrefs into inline `data:` URIs. Defaults to `true`. */
  inlineBlobImages?: boolean;
  /** Optional CSS string embedded inside `<svg><style>...</style></svg>` for standalone exports. */
  css?: string;
  /** Optional CSS selectors of interactive chrome elements to strip from the exported clone. */
  stripSelectors?: string[];
  /** Explicit pixel width to stamp on the cloned `<svg>`. */
  width?: number;
  /** Explicit pixel height to stamp on the cloned `<svg>`. */
  height?: number;
}

/** Serializes an `SVGSVGElement` into a standalone XML string with namespaces. */
export async function serializeSvg(
  svgElement: SVGSVGElement,
  options: SerializeSvgOptions = {},
): Promise<string> {
  const shouldInline = options.inlineBlobImages ?? true;
  const clone = shouldInline
    ? await inlineSvgBlobImages(svgElement)
    : (svgElement.cloneNode(true) as SVGSVGElement);

  for (const selector of options.stripSelectors ?? []) {
    clone.querySelectorAll(selector).forEach((el) => el.remove());
  }

  if (options.css) {
    const styleEl = document.createElementNS('http://www.w3.org/2000/svg', 'style');
    styleEl.textContent = options.css;
    clone.insertBefore(styleEl, clone.firstChild);
  }

  if (options.width !== undefined && Number.isFinite(options.width) && options.width > 0) {
    clone.setAttribute('width', String(Math.round(options.width)));
  }
  if (options.height !== undefined && Number.isFinite(options.height) && options.height > 0) {
    clone.setAttribute('height', String(Math.round(options.height)));
  }

  if (!clone.getAttribute('xmlns')) {
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  }
  if (!clone.getAttribute('xmlns:xlink')) {
    clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
  }
  return new XMLSerializer().serializeToString(clone);
}

/** Options controlling SVG rasterization onto an `HTMLCanvasElement` in `svgToCanvas`. */
export interface SvgToCanvasOptions {
  /** Pixel scale factor. Defaults to `2`. */
  scale?: number;
  /** Optional canvas background fill (e.g. `'#ffffff'`). Defaults to transparent. */
  backgroundColor?: string;
  /** Override output width in CSS pixels (auto-detected from viewBox/bbox if omitted). */
  width?: number;
  /** Override output height in CSS pixels (auto-detected from viewBox/bbox if omitted). */
  height?: number;
  /** Maximum canvas pixel area (`width * height`) to guard against OOM. Defaults to 64,000,000 (8000x8000). */
  maxCanvasPixels?: number;
  /** Inline `blob:` image hrefs before rasterizing. Defaults to `true`. */
  inlineBlobImages?: boolean;
  /** Optional CSS string embedded into the SVG before rasterizing. */
  css?: string;
  /** Optional CSS selectors of interactive chrome elements to strip before rasterizing. */
  stripSelectors?: string[];
}

/** Options controlling SVG rasterization and PNG encoding in `svgToPngArrayBuffer`. */
export type SvgToPngOptions = SvgToCanvasOptions;

function parsePixelAttribute(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.endsWith('%')) return undefined;
  const match = /^([0-9]+(?:\.[0-9]+)?)(?:px)?$/i.exec(trimmed);
  if (!match) return undefined;
  const num = Number(match[1]);
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

function measureSvgDimensions(svg: SVGSVGElement): { width: number; height: number } {
  const vb = svg.viewBox?.baseVal;
  if (vb && vb.width > 0 && vb.height > 0) {
    return { width: vb.width, height: vb.height };
  }
  const attrW = parsePixelAttribute(svg.getAttribute('width'));
  const attrH = parsePixelAttribute(svg.getAttribute('height'));
  if (attrW !== undefined && attrH !== undefined) {
    return { width: attrW, height: attrH };
  }
  const rect = svg.getBoundingClientRect();
  return {
    width: Math.max(1, Math.round(rect.width || 800)),
    height: Math.max(1, Math.round(rect.height || 600)),
  };
}

/**
 * Rasterizes an `SVGSVGElement` onto an `HTMLCanvasElement` (validating finite
 * positive `scale`/dimensions, guarding 2D context creation, and wrapping image
 * load errors as `Error`).
 */
export async function svgToCanvas(
  svgElement: SVGSVGElement,
  options: SvgToCanvasOptions = {},
): Promise<HTMLCanvasElement> {
  const measured = measureSvgDimensions(svgElement);
  const rawWidth = options.width ?? measured.width;
  const rawHeight = options.height ?? measured.height;
  const rawScale = options.scale ?? 2;

  if (
    !Number.isFinite(rawWidth) ||
    !Number.isFinite(rawHeight) ||
    rawWidth <= 0 ||
    rawHeight <= 0
  ) {
    throw new Error('SVG dimensions must be positive finite numbers');
  }
  if (!Number.isFinite(rawScale) || rawScale <= 0) {
    throw new Error('SVG rasterization scale must be a positive finite number');
  }

  const width = Math.max(1, Math.round(rawWidth));
  const height = Math.max(1, Math.round(rawHeight));
  let scale = Math.max(0.25, rawScale);

  const maxPixels = options.maxCanvasPixels ?? 64_000_000;
  const pixelArea = width * scale * (height * scale);
  if (pixelArea > maxPixels) {
    scale = Math.sqrt(maxPixels / (width * height));
  }

  const svgText = await serializeSvg(svgElement, {
    inlineBlobImages: options.inlineBlobImages ?? true,
    css: options.css,
    stripSelectors: options.stripSelectors,
    width,
    height,
  });
  const svgBlob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to load serialized SVG into Image'));
      el.src = url;
    });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx2d = canvas.getContext('2d');
    if (!ctx2d) {
      throw new Error('Could not obtain 2D canvas context');
    }
    if (options.backgroundColor) {
      ctx2d.fillStyle = options.backgroundColor;
      ctx2d.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx2d.scale(scale, scale);
    ctx2d.drawImage(img, 0, 0, width, height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Rasterizes an `SVGSVGElement` to a PNG `ArrayBuffer` (suitable for zero-copy
 * transfer from `onExport('png')`).
 */
export async function svgToPngArrayBuffer(
  svgElement: SVGSVGElement,
  options: SvgToPngOptions = {},
): Promise<ArrayBuffer> {
  const canvas = await svgToCanvas(svgElement, options);
  const pngBlob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Canvas PNG encoding failed'))),
      'image/png',
    );
  });
  return pngBlob.arrayBuffer();
}

/** Options for `wrapSvgPrintHtml`. */
export interface WrapSvgPrintHtmlOptions {
  title: string;
  locale?: string;
  orientation?: 'portrait' | 'landscape';
}

/**
 * Wraps standalone SVG markup in a clean, light-paper printable HTML document
 * suitable for returning from `onExport('print-html')`.
 */
export function wrapSvgPrintHtml(svgText: string, options: WrapSvgPrintHtmlOptions): string {
  const langAttr = options.locale ? ` lang="${escapeHtml(options.locale)}"` : '';
  const orientation = options.orientation === 'portrait' ? 'portrait' : 'landscape';
  const title = escapeHtml(options.title);
  return `<!DOCTYPE html>
<html${langAttr}>
<head>
<meta charset="utf-8">
<title>${title}</title>
<style>
@page { size: ${orientation}; margin: 12mm; }
html, body { margin: 0; padding: 0; background: #ffffff; color: #0f172a; font-family: system-ui, -apple-system, sans-serif; }
body { display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 100vh; padding: 12px; box-sizing: border-box; }
svg { max-width: 100%; max-height: 100%; height: auto; display: block; }
</style>
</head>
<body>
${svgText}
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// Theme Tokens & Consistent Plugin Chrome Helpers
// ---------------------------------------------------------------------------

/**
 * Standard OAKS light/dark CSS custom properties (`--oaks-*`) and focus/chrome
 * primitives. Injected idempotently by `applyOaksTheme()` so plugins render
 * consistently in both `srcdoc` shells and Vite dev mode.
 */
export const OAKS_THEME_CSS = `:root {
  color-scheme: light;
  --oaks-bg: #ffffff;
  --oaks-canvas: #f8fafc;
  --oaks-surface: rgba(255, 255, 255, 0.94);
  --oaks-surface-solid: #f8fafc;
  --oaks-surface-hover: #f1f5f9;
  --oaks-text: #0f172a;
  --oaks-text-muted: #64748b;
  --oaks-border: #e2e8f0;
  --oaks-border-strong: #cbd5e1;
  --oaks-accent: #2563eb;
  --oaks-accent-soft: rgba(37, 99, 235, 0.14);
  --oaks-accent-text: #1d4ed8;
  --oaks-shadow: 0 2px 12px rgba(15, 23, 42, 0.1);
  --oaks-warn-bg: #fffbeb;
  --oaks-warn-border: #f59e0b;
  --oaks-warn-text: #92400e;
  --oaks-info-bg: #eff6ff;
  --oaks-info-border: #bfdbfe;
  --oaks-info-text: #1e40af;
  --oaks-radius: 8px;
}
[data-theme="dark"] {
  color-scheme: dark;
  --oaks-bg: #0f172a;
  --oaks-canvas: #0f172a;
  --oaks-surface: rgba(30, 41, 59, 0.94);
  --oaks-surface-solid: #1e293b;
  --oaks-surface-hover: #334155;
  --oaks-text: #f1f5f9;
  --oaks-text-muted: #94a3b8;
  --oaks-border: #334155;
  --oaks-border-strong: #475569;
  --oaks-accent: #60a5fa;
  --oaks-accent-soft: rgba(96, 165, 250, 0.2);
  --oaks-accent-text: #93c5fd;
  --oaks-shadow: 0 2px 14px rgba(0, 0, 0, 0.45);
  --oaks-warn-bg: #292014;
  --oaks-warn-border: #d97706;
  --oaks-warn-text: #fcd34d;
  --oaks-info-bg: #172554;
  --oaks-info-border: #1d4ed8;
  --oaks-info-text: #bfdbfe;
}
.oaks-toolbar {
  position: absolute;
  right: 14px;
  bottom: 14px;
  z-index: 10;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 4px;
  border-radius: var(--oaks-radius);
  background: var(--oaks-surface);
  border: 1px solid var(--oaks-border-strong);
  box-shadow: var(--oaks-shadow);
}
.oaks-toolbar-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 28px;
  height: 28px;
  padding: 0 8px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--oaks-text);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.oaks-toolbar-btn:hover {
  background: var(--oaks-surface-hover);
}
.oaks-toolbar-btn:focus-visible,
.oaks-pill-btn:focus-visible,
.oaks-notice-close:focus-visible {
  outline: 2px solid var(--oaks-accent);
  outline-offset: 1px;
}
.oaks-selection-pill {
  position: absolute;
  left: 14px;
  bottom: 14px;
  z-index: 10;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: min(360px, calc(100% - 160px));
  padding: 6px 10px;
  border-radius: var(--oaks-radius);
  background: var(--oaks-surface);
  border: 1px solid var(--oaks-border-strong);
  box-shadow: var(--oaks-shadow);
  color: var(--oaks-text);
  font-size: 12.5px;
}
.oaks-selection-pill[hidden],
.oaks-notice[hidden],
.oaks-empty[hidden] {
  display: none !important;
}
.oaks-pill-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
}
.oaks-pill-meta {
  flex: 0 0 auto;
  font-size: 11px;
  color: var(--oaks-text-muted);
}
.oaks-pill-btn {
  flex: 0 0 auto;
  padding: 4px 9px;
  border-radius: 6px;
  border: 1px solid var(--oaks-accent);
  background: var(--oaks-accent-soft);
  color: var(--oaks-accent-text);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}
.oaks-pill-btn:hover {
  background: var(--oaks-accent);
  color: #ffffff;
}
[data-theme="dark"] .oaks-pill-btn:hover {
  color: #0f172a;
}
@media (max-width: 420px) {
  .oaks-selection-pill {
    bottom: 60px;
    max-width: calc(100% - 28px);
    flex-wrap: wrap;
    overflow: hidden;
  }
}
.oaks-notice {
  position: absolute;
  top: 12px;
  left: 14px;
  z-index: 10;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: min(520px, calc(100% - 28px));
  padding: 6px 10px 6px 12px;
  border-radius: var(--oaks-radius);
  background: var(--oaks-info-bg);
  border: 1px solid var(--oaks-info-border);
  color: var(--oaks-info-text);
  font-size: 12px;
  line-height: 1.35;
  box-shadow: var(--oaks-shadow);
}
.oaks-notice.oaks-notice-inline {
  position: static;
  display: flex;
  justify-content: space-between;
  width: 100%;
  max-width: none;
  box-sizing: border-box;
  box-shadow: none;
}
.oaks-notice-close {
  border: none;
  background: transparent;
  color: inherit;
  font-size: 16px;
  line-height: 1;
  padding: 2px 4px;
  border-radius: 4px;
  cursor: pointer;
  flex-shrink: 0;
}
.oaks-notice-close:hover {
  background: rgba(128, 128, 128, 0.18);
}
.oaks-empty {
  position: absolute;
  inset: 0;
  z-index: 5;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  text-align: center;
  font-size: 14px;
  color: var(--oaks-text-muted);
  pointer-events: none;
}
`;

/**
 * Applies the active OAKS theme (`'light'` or `'dark'`) to `document.documentElement`
 * and idempotently injects the standard `--oaks-*` CSS variables and chrome styles.
 */
export function applyOaksTheme(theme: ThemeMode): void {
  const mode: ThemeMode = theme === 'dark' ? 'dark' : 'light';
  injectStyle(OAKS_THEME_CSS, 'oaks-theme-tokens');
  document.documentElement.dataset.theme = mode;
  document.documentElement.style.colorScheme = mode;
}

export interface CanvasToolbarLabels {
  zoomOut: string;
  zoomFit: string;
  zoomIn: string;
  center?: string;
}

export interface CanvasToolbarOptions {
  labels: CanvasToolbarLabels;
  onZoomOut: () => void;
  onFit: () => void;
  onZoomIn: () => void;
  /** Optional 4th button (`⌖`) to recenter on the root/focused person. */
  onCenter?: () => void;
  /** Fallback accessible label/title for the optional `⌖` button when `labels.center` is omitted. */
  centerLabel?: string;
}

export interface CanvasToolbarHandle {
  element: HTMLDivElement;
  setLabels(labels: CanvasToolbarLabels): void;
}

/** Creates a consistent bottom-right pan/zoom toolbar (`−`, `⤢`, `+`, and optional `⌖`). */
export function createCanvasToolbar(options: CanvasToolbarOptions): CanvasToolbarHandle {
  const el = document.createElement('div');
  el.className = 'oaks-toolbar';

  const outBtn = document.createElement('button');
  outBtn.type = 'button';
  outBtn.className = 'oaks-toolbar-btn';
  outBtn.textContent = '−';
  outBtn.addEventListener('click', options.onZoomOut);

  const fitBtn = document.createElement('button');
  fitBtn.type = 'button';
  fitBtn.className = 'oaks-toolbar-btn';
  fitBtn.textContent = '⤢';
  fitBtn.addEventListener('click', options.onFit);

  const inBtn = document.createElement('button');
  inBtn.type = 'button';
  inBtn.className = 'oaks-toolbar-btn';
  inBtn.textContent = '+';
  inBtn.addEventListener('click', options.onZoomIn);

  let centerBtn: HTMLButtonElement | null = null;
  if (options.onCenter) {
    centerBtn = document.createElement('button');
    centerBtn.type = 'button';
    centerBtn.className = 'oaks-toolbar-btn';
    centerBtn.textContent = '⌖';
    centerBtn.addEventListener('click', options.onCenter);
  }

  const setLabels = (labels: CanvasToolbarLabels) => {
    outBtn.title = labels.zoomOut;
    outBtn.setAttribute('aria-label', labels.zoomOut);
    fitBtn.title = labels.zoomFit;
    fitBtn.setAttribute('aria-label', labels.zoomFit);
    inBtn.title = labels.zoomIn;
    inBtn.setAttribute('aria-label', labels.zoomIn);
    if (centerBtn) {
      const centerText = labels.center ?? options.centerLabel ?? 'Center';
      centerBtn.title = centerText;
      centerBtn.setAttribute('aria-label', centerText);
    }
  };

  setLabels(options.labels);
  if (centerBtn) {
    el.append(outBtn, fitBtn, inBtn, centerBtn);
  } else {
    el.append(outBtn, fitBtn, inBtn);
  }
  return { element: el, setLabels };
}

export interface SelectionPillState {
  label: string;
  meta?: string;
  actionLabel?: string;
  onAction?: () => void;
}

export interface SelectionPillHandle {
  element: HTMLDivElement;
  update(state: SelectionPillState | null): void;
}

/** Creates a consistent bottom-left selection & re-root pill for canvas visualizations. */
export function createSelectionPill(): SelectionPillHandle {
  const el = document.createElement('div');
  el.className = 'oaks-selection-pill';
  el.hidden = true;

  return {
    element: el,
    update(state) {
      if (!state) {
        el.hidden = true;
        el.replaceChildren();
        return;
      }
      el.replaceChildren();
      const labelEl = document.createElement('span');
      labelEl.className = 'oaks-pill-label';
      labelEl.textContent = state.label;
      el.append(labelEl);

      if (state.meta) {
        const metaEl = document.createElement('span');
        metaEl.className = 'oaks-pill-meta';
        metaEl.textContent = state.meta;
        el.append(metaEl);
      }

      if (state.actionLabel && state.onAction) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'oaks-pill-btn';
        btn.textContent = state.actionLabel;
        btn.addEventListener('click', state.onAction);
        el.append(btn);
      }

      el.hidden = false;
    },
  };
}

export interface NoticeBannerOptions {
  /** Layout variant: `'overlay'` (default top-left floating pill) or `'inline'` (normal document flow). */
  variant?: 'overlay' | 'inline';
}

export interface NoticeBannerHandle {
  element: HTMLDivElement;
  show(message: string, dismissLabel: string): void;
  hide(): void;
  isDismissed(): boolean;
  resetDismissed(): void;
}

/** Creates a consistent dismissible status/partial-dataset banner (`'overlay'` or `'inline'`). */
export function createNoticeBanner(options?: NoticeBannerOptions): NoticeBannerHandle {
  const el = document.createElement('div');
  el.className = options?.variant === 'inline' ? 'oaks-notice oaks-notice-inline' : 'oaks-notice';
  el.setAttribute('role', 'status');
  el.hidden = true;
  let dismissed = false;

  return {
    element: el,
    show(message, dismissLabel) {
      if (dismissed) {
        el.hidden = true;
        return;
      }
      el.replaceChildren();
      const textEl = document.createElement('span');
      textEl.textContent = message;
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'oaks-notice-close';
      closeBtn.textContent = '×';
      closeBtn.title = dismissLabel;
      closeBtn.setAttribute('aria-label', dismissLabel);
      closeBtn.addEventListener('click', () => {
        dismissed = true;
        el.hidden = true;
      });
      el.append(textEl, closeBtn);
      el.hidden = false;
    },
    hide() {
      el.hidden = true;
    },
    isDismissed() {
      return dismissed;
    },
    resetDismissed() {
      dismissed = false;
    },
  };
}

export interface EmptyStateHandle {
  element: HTMLDivElement;
  show(message: string): void;
  hide(): void;
}

/** Creates a consistent centered empty/loading state overlay. */
export function createEmptyState(): EmptyStateHandle {
  const el = document.createElement('div');
  el.className = 'oaks-empty';
  el.setAttribute('role', 'status');
  el.setAttribute('aria-live', 'polite');
  el.hidden = true;

  return {
    element: el,
    show(message) {
      el.textContent = message;
      el.hidden = false;
    },
    hide() {
      el.hidden = true;
    },
  };
}

// ---------------------------------------------------------------------------
// Settings, Partial-Subgraph & Shared SVG Pan/Zoom Viewport Helpers
// ---------------------------------------------------------------------------

/**
 * Merges incoming host settings onto plugin defaults so omitted keys always
 * restore their default values cleanly.
 */
export function mergeSettings<T extends SettingsValues>(
  defaults: T,
  incoming?: SettingsValues | null,
): T {
  return { ...defaults, ...(incoming ?? {}) } as T;
}

/**
 * Determines whether a subgraph response represents a truncated / partial remote
 * dataset that warrants a user-facing notice banner. Scoped queries (`getPeople`,
 * `getAncestors`, `getDescendants`) normally return `complete: false` even on
 * eager local GEDCOM files, so this only flags partial state when `scope.truncated`
 * is true or the source itself is lazy/non-eager.
 */
export function isPartialSubgraph(
  res: Pick<SubgraphResponse<unknown>, 'complete' | 'scope'>,
  sourceInfo?: Pick<SourceInfo, 'isEager'> | null,
): boolean {
  if (res.scope?.truncated === true) return true;
  if (sourceInfo && sourceInfo.isEager === false && res.complete === false) return true;
  return false;
}

export interface SvgViewportOptions {
  /** DOM `id` assigned to the created `<svg>` element. */
  svgId: string;
  /** ARIA role for the `<svg>` element. Defaults to `'region'` (never `'img'` when interactive children exist). */
  svgRole?: string;
  /** Initial `aria-label` for the `<svg>` element. */
  ariaLabel?: string;
  /** Optional CSS class on the pan/zoom wrapper `<div>`. Defaults to `'oaks-svg-viewport'`. */
  viewportClass?: string;
  /** Optional `<style id="...">` for plugin-specific CSS injected after `OAKS_THEME_CSS`. */
  styleId?: string;
  /** Optional plugin-specific CSS string injected on mount. */
  extraCss?: string;
  /** Initial localized labels for the bottom-right zoom/fit toolbar. */
  defaultToolbarLabels: CanvasToolbarLabels;
  /** Include a top-left dismissible notice banner (`createNoticeBanner`). Defaults to `false`. */
  withNoticeBanner?: boolean;
  /** Minimum zoom scale. Defaults to `0.15`. */
  minZoom?: number;
  /** Maximum zoom scale. Defaults to `3`. */
  maxZoom?: number;
  /** Viewport edge padding in CSS pixels used by `fitToViewport`. Defaults to `24`. */
  padding?: number;
  /**
   * Fit strategy when `fitToViewport()` is called without a `focus`/`origin` point:
   * - `'contain'` (default): scales up or down within `[minZoom, maxZoom]` to fill the viewport.
   * - `'clamped'`: caps initial scale at `1` (never upscales past 100%) and clamps to `max(0.2, scale)`.
   */
  fitMode?: 'contain' | 'clamped';
  /** CSS transition string applied when `animate: true`. Defaults to `'transform 350ms ease-in-out'`. */
  animationTransition?: string;
  /**
   * CSS selector matching elements where pointer-drag panning should NOT start.
   * Defaults to `'button,.oaks-no-drag'`.
   */
  dragIgnoreSelector?: string;
  /**
   * Minimum pointer travel (in CSS pixels) before a drag begins, so clicks on
   * cards still work smoothly even when panning can start over cards. Defaults to `3`.
   */
  dragThresholdPx?: number;
  /** Optional mount target override (useful in unit tests); defaults to `document.getElementById('app')`. */
  container?: HTMLElement | null;
}

export interface SvgViewportFitOptions {
  animate?: boolean;
  origin?: [number, number];
  focus?: [number, number];
}

export interface SvgViewportHandle {
  ensureMounted(): void;
  setTheme(theme: ThemeMode): void;
  getSvg(): SVGSVGElement | null;
  getViewport(): HTMLDivElement | null;
  setChartSize(size: [number, number]): void;
  getChartSize(): [number, number];
  resetZoomFlag(): void;
  fitToViewport(options?: SvgViewportFitOptions): void;
  compensateOriginShift(
    nextOrigin: [number, number],
    options?: { animate?: boolean; focus?: [number, number] },
  ): void;
  recenter(options?: { animate?: boolean }): void;
  setNotice(message: string | null, dismissLabel?: string): void;
  showEmpty(message: string): void;
  hideEmpty(): void;
  setAriaLabel(label: string): void;
  setToolbarLabels(labels: CanvasToolbarLabels): void;
  setSelectionPill(state: SelectionPillState | null): void;
  destroy(): void;
}

const SVG_VIEWPORT_BASE_CSS = `#app {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--oaks-canvas);
  color: var(--oaks-text);
  user-select: none;
}
.oaks-svg-viewport {
  width: 100%;
  height: 100%;
  cursor: grab;
  overflow: hidden;
  position: relative;
}
.oaks-svg-viewport.is-dragging {
  cursor: grabbing;
}
.oaks-svg-viewport > svg {
  transform-origin: 0 0;
  display: block;
  overflow: visible;
}
`;

/**
 * Creates a reusable pan/zoom SVG viewport controller with pointer-drag panning
 * (including `pointercancel` and drag-threshold click suppression), cursor-anchored
 * wheel zoom, center-anchored `+/-` toolbar buttons, `ResizeObserver` auto-refit,
 * selection pill, optional notice banner, centered empty state, and clean teardown.
 */
export function createSvgViewport(options: SvgViewportOptions): SvgViewportHandle {
  const minZoom = options.minZoom ?? 0.15;
  const maxZoom = options.maxZoom ?? 3;
  const padding = options.padding ?? 24;
  const fitMode = options.fitMode ?? 'contain';
  const animationTransition = options.animationTransition ?? 'transform 350ms ease-in-out';
  const dragIgnoreSelector = options.dragIgnoreSelector ?? 'button,.oaks-no-drag';
  const dragThresholdPx = options.dragThresholdPx ?? 3;

  let hostContainer: HTMLElement | null = null;
  let svgEl: SVGSVGElement | null = null;
  let viewportEl: HTMLDivElement | null = null;
  let toolbar: CanvasToolbarHandle | null = null;
  let pill: SelectionPillHandle | null = null;
  let notice: NoticeBannerHandle | null = null;
  let emptyState: EmptyStateHandle | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let currentTheme: ThemeMode = 'light';

  let zoom = 1;
  let panX = padding;
  let panY = padding;
  let chartSize: [number, number] = [800, 600];
  let hasChart = false;
  let hasUserZoomed = false;
  let lastOrigin: [number, number] | undefined;
  let lastFocusPoint: [number, number] | undefined;

  let dragging = false;
  let activePointerId: number | null = null;
  let hasDraggedPastThreshold = false;
  let suppressNextClick = false;
  let suppressClickTimer: ReturnType<typeof setTimeout> | null = null;
  let downClientX = 0;
  let downClientY = 0;
  let startX = 0;
  let startY = 0;

  const clearSuppressTimer = () => {
    if (suppressClickTimer !== null) {
      clearTimeout(suppressClickTimer);
      suppressClickTimer = null;
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!dragging || e.pointerId !== activePointerId) return;
    if (!hasDraggedPastThreshold) {
      if (Math.hypot(e.clientX - downClientX, e.clientY - downClientY) < dragThresholdPx) {
        return;
      }
      hasDraggedPastThreshold = true;
      hasUserZoomed = true;
      viewportEl?.classList.add('is-dragging');
    }
    panX = e.clientX - startX;
    panY = e.clientY - startY;
    applyTransform();
  };

  const endDrag = (e: PointerEvent) => {
    if (!dragging || e.pointerId !== activePointerId) return;
    if (hasDraggedPastThreshold) {
      suppressNextClick = true;
      clearSuppressTimer();
      suppressClickTimer = setTimeout(() => {
        suppressNextClick = false;
        suppressClickTimer = null;
      }, 0);
    }
    dragging = false;
    activePointerId = null;
    hasDraggedPastThreshold = false;
    viewportEl?.classList.remove('is-dragging');
  };

  const onCaptureClick = (e: MouseEvent) => {
    if (!suppressNextClick) return;
    clearSuppressTimer();
    suppressNextClick = false;
    e.preventDefault();
    e.stopPropagation();
  };

  function applyTransform(opts?: { animate?: boolean }) {
    if (!svgEl) return;
    svgEl.style.transition = opts?.animate ? animationTransition : 'none';
    svgEl.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
  }

  function zoomAt(factor: number, cx: number, cy: number) {
    const nextZoom = Math.min(maxZoom, Math.max(minZoom, zoom * factor));
    panX = cx - ((cx - panX) / zoom) * nextZoom;
    panY = cy - ((cy - panY) / zoom) * nextZoom;
    zoom = nextZoom;
    hasUserZoomed = true;
    applyTransform();
  }

  function zoomCenter(factor: number) {
    const vw = viewportEl?.clientWidth || 800;
    const vh = viewportEl?.clientHeight || 600;
    zoomAt(factor, vw / 2, vh / 2);
  }

  function setTheme(theme: ThemeMode) {
    currentTheme = theme === 'dark' ? 'dark' : 'light';
    applyOaksTheme(currentTheme);
  }

  function ensureMounted() {
    const app = options.container ?? document.getElementById('app');
    if (!app || viewportEl) return;
    hostContainer = app;

    applyOaksTheme(currentTheme);
    injectStyle(SVG_VIEWPORT_BASE_CSS, 'oaks-svg-viewport-styles');
    if (options.extraCss) {
      injectStyle(options.extraCss, options.styleId);
    }

    app.replaceChildren();

    notice = options.withNoticeBanner ? createNoticeBanner() : null;
    emptyState = createEmptyState();
    pill = createSelectionPill();
    toolbar = createCanvasToolbar({
      labels: options.defaultToolbarLabels,
      onZoomOut: () => zoomCenter(0.85),
      onFit: () => {
        hasUserZoomed = false;
        fitToViewport({ animate: true });
      },
      onZoomIn: () => zoomCenter(1.18),
    });

    viewportEl = document.createElement('div');
    viewportEl.className = options.viewportClass
      ? `oaks-svg-viewport ${options.viewportClass}`
      : 'oaks-svg-viewport';

    svgEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svgEl.id = options.svgId;
    svgEl.setAttribute('role', options.svgRole ?? 'region');
    if (options.ariaLabel) {
      svgEl.setAttribute('aria-label', options.ariaLabel);
    }
    viewportEl.appendChild(svgEl);

    const nodes: Node[] = [viewportEl, emptyState.element];
    if (notice) nodes.push(notice.element);
    nodes.push(pill.element, toolbar.element);
    app.append(...nodes);

    viewportEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || activePointerId !== null) return;
      if (dragIgnoreSelector && (e.target as Element | null)?.closest(dragIgnoreSelector)) return;
      clearSuppressTimer();
      dragging = true;
      activePointerId = e.pointerId;
      hasDraggedPastThreshold = false;
      suppressNextClick = false;
      downClientX = e.clientX;
      downClientY = e.clientY;
      startX = e.clientX - panX;
      startY = e.clientY - panY;
    });
    viewportEl.addEventListener('click', onCaptureClick, true);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);

    viewportEl.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.12 : 0.89;
        const rect = viewportEl!.getBoundingClientRect();
        zoomAt(factor, e.clientX - rect.left, e.clientY - rect.top);
      },
      { passive: false },
    );

    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        if (!hasUserZoomed && hasChart) {
          fitToViewport({ animate: false, origin: lastOrigin, focus: lastFocusPoint });
        }
      });
      resizeObserver.observe(viewportEl);
    }
  }

  function fitToViewport(opts?: SvgViewportFitOptions) {
    if (!viewportEl) return;
    const vw = viewportEl.clientWidth || 800;
    const vh = viewportEl.clientHeight || 600;
    const [cw, ch] = chartSize;
    if (cw <= 0 || ch <= 0) return;

    if (opts?.origin) {
      lastOrigin = opts.origin;
    }
    const target = opts?.focus ?? opts?.origin;
    if (target) {
      lastFocusPoint = target;
      const [fx, fy] = target;
      const minFit = Math.min(1, Math.min((vw - padding * 2) / cw, (vh - padding * 2) / ch));
      zoom = Math.max(minFit, Math.min(zoom, 1.5));
      panX = cw * zoom <= vw - 32 ? (vw - cw * zoom) / 2 : vw / 2 - fx * zoom;
      panY = ch * zoom <= vh - 32 ? (vh - ch * zoom) / 2 : vh / 2 - fy * zoom;
    } else {
      lastFocusPoint = undefined;
      const rawScale = Math.min((vw - padding * 2) / cw, (vh - padding * 2) / ch);
      if (fitMode === 'clamped') {
        zoom = Math.max(Math.max(0.2, minZoom), Math.min(1, rawScale));
        panX = Math.max(padding, (vw - cw * zoom) / 2);
        panY = Math.max(padding, (vh - ch * zoom) / 2);
      } else {
        zoom = Math.min(maxZoom, Math.max(minZoom, rawScale));
        panX = (vw - cw * zoom) / 2;
        panY = (vh - ch * zoom) / 2;
      }
    }
    applyTransform({ animate: opts?.animate });
  }

  function compensateOriginShift(
    nextOrigin: [number, number],
    opts?: { animate?: boolean; focus?: [number, number] },
  ) {
    if (!lastOrigin) {
      lastOrigin = nextOrigin;
      if (opts?.focus) lastFocusPoint = opts.focus;
      return;
    }
    const dx = lastOrigin[0] - nextOrigin[0];
    const dy = lastOrigin[1] - nextOrigin[1];
    lastOrigin = nextOrigin;
    if (opts?.focus) {
      lastFocusPoint = opts.focus;
    } else if (lastFocusPoint && (dx !== 0 || dy !== 0)) {
      lastFocusPoint = [lastFocusPoint[0] - dx, lastFocusPoint[1] - dy];
    }
    if (dx === 0 && dy === 0) return;
    panX += dx * zoom;
    panY += dy * zoom;
    applyTransform({ animate: opts?.animate });
  }

  function recenter(opts?: { animate?: boolean }) {
    const target = lastFocusPoint ?? lastOrigin;
    if (!target) return;
    fitToViewport({ animate: opts?.animate, origin: lastOrigin, focus: target });
  }

  function setNotice(message: string | null, dismissLabel = 'Dismiss') {
    if (!notice) return;
    if (!message || notice.isDismissed()) {
      notice.hide();
      return;
    }
    notice.show(message, dismissLabel);
  }

  function showEmpty(message: string) {
    hasChart = false;
    svgEl?.replaceChildren();
    emptyState?.show(message);
  }

  function hideEmpty() {
    hasChart = true;
    emptyState?.hide();
  }

  function destroy() {
    clearSuppressTimer();
    resizeObserver?.disconnect();
    resizeObserver = null;
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', endDrag);
    window.removeEventListener('pointercancel', endDrag);
    viewportEl?.removeEventListener('click', onCaptureClick, true);
    hostContainer?.replaceChildren();
    hostContainer = null;
    viewportEl = null;
    svgEl = null;
    toolbar = null;
    pill = null;
    notice = null;
    emptyState = null;
    dragging = false;
    activePointerId = null;
    hasDraggedPastThreshold = false;
    suppressNextClick = false;
  }

  return {
    ensureMounted,
    setTheme,
    getSvg: () => svgEl,
    getViewport: () => viewportEl,
    setChartSize: (size) => {
      chartSize = size;
    },
    getChartSize: () => chartSize,
    resetZoomFlag: () => {
      hasUserZoomed = false;
    },
    fitToViewport,
    compensateOriginShift,
    recenter,
    setNotice,
    showEmpty,
    hideEmpty,
    setAriaLabel: (label) => {
      svgEl?.setAttribute('aria-label', label);
    },
    setToolbarLabels: (labels) => {
      toolbar?.setLabels(labels);
    },
    setSelectionPill: (state) => {
      pill?.update(state);
    },
    destroy,
  };
}

// ---------------------------------------------------------------------------
// Auto-Mount, Display Name, Sex & Color Sanitization Helpers
// ---------------------------------------------------------------------------

/**
 * Mounts an OAKS plugin in browser environments while skipping execution under
 * Node / Vitest test runners (avoiding side-effect mounts when importing plugin
 * modules in unit tests).
 */
export function autoMountPlugin<F extends DataFormat = DataFormat>(
  createCallbacks: () => OaksPluginCallbacks<F>,
): OaksPluginHandle | null {
  const g = globalThis as {
    __vitest_worker__?: unknown;
    process?: { env?: Record<string, string | undefined> };
  };
  if (
    typeof window === 'undefined' ||
    Boolean(g.__vitest_worker__) ||
    Boolean(g.process?.env?.VITEST)
  ) {
    return null;
  }
  return createPlugin<F>(createCallbacks());
}

/**
 * Formats a `SimpleIndividual`'s display name consistently across plugins,
 * falling back to `[given, surname]` and finally `fallback` (`'N.N.'`).
 */
export function formatPersonDisplayName(
  ind: Pick<SimpleIndividual, 'name'> | null | undefined,
  fallback = 'N.N.',
): string {
  const full = ind?.name?.full?.trim();
  if (full) return full;
  const parts = [ind?.name?.given?.trim(), ind?.name?.surname?.trim()].filter(Boolean);
  if (parts.length > 0) return parts.join(' ');
  return fallback;
}

/** Normalizes any untrusted sex value to a valid GEDCOM 7.0 `Sex` code (`'M' | 'F' | 'X' | 'U'`). */
export function sanitizeSex(sex: unknown): Sex {
  if (typeof sex === 'string') {
    const upper = sex.trim().toUpperCase();
    if (upper === 'M' || upper === 'F' || upper === 'X' || upper === 'U') {
      return upper;
    }
  }
  return 'U';
}

const SAFE_HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const SAFE_FUNC_COLOR_RE = /^(?:rgba?|hsla?)\(\s*[0-9.%deg\s,/+-]+\s*\)$/i;
const SAFE_VAR_COLOR_RE = /^var\(\s*--[a-zA-Z0-9_-]+(?:\s*,\s*#[0-9a-fA-F]{3,8})?\s*\)$/;
const SAFE_NAMED_COLOR_RE = /^[a-zA-Z]{3,20}$/;

/**
 * Validates an untrusted CSS color string (e.g. from settings) against safe
 * hex, `rgb()`/`rgba()`/`hsl()`/`hsla()`, `var(--...)`, or named color forms,
 * returning `fallback` if invalid or containing unsafe tokens.
 */
export function sanitizeCssColor(color: string | undefined, fallback: string): string {
  if (typeof color !== 'string') return fallback;
  const trimmed = color.trim();
  if (!trimmed || trimmed.length > 80) return fallback;
  if (
    SAFE_HEX_COLOR_RE.test(trimmed) ||
    SAFE_FUNC_COLOR_RE.test(trimmed) ||
    SAFE_VAR_COLOR_RE.test(trimmed) ||
    SAFE_NAMED_COLOR_RE.test(trimmed)
  ) {
    return trimmed;
  }
  return fallback;
}

/**
 * Returns `true` when a CSS hex (`#RGB`/`#RRGGBB`) or `rgb()`/`rgba()` color
 * has low relative luminance (< 0.5), useful for choosing light vs. dark foreground text.
 */
export function isColorDark(color: string): boolean {
  const trimmed = color.trim();
  let r: number;
  let g: number;
  let b: number;

  if (SAFE_HEX_COLOR_RE.test(trimmed)) {
    const hex = trimmed.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      r = parseInt(hex[0]! + hex[0]!, 16);
      g = parseInt(hex[1]! + hex[1]!, 16);
      b = parseInt(hex[2]! + hex[2]!, 16);
    } else {
      r = parseInt(hex.slice(0, 2), 16);
      g = parseInt(hex.slice(2, 4), 16);
      b = parseInt(hex.slice(4, 6), 16);
    }
  } else {
    const rgbMatch = /^rgba?\(\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)/i.exec(trimmed);
    if (!rgbMatch) return false;
    r = Number(rgbMatch[1]);
    g = Number(rgbMatch[2]);
    b = Number(rgbMatch[3]);
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return false;
  }

  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance < 0.5;
}
