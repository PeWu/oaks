/**
 * Optional, tree-shakeable helper utilities for OAKS v1 visualization plugins.
 * Import via `@oaksjs/plugin/helpers` so plugins that don't need them pay 0 bytes.
 * Zero runtime dependencies.
 */
import { getTrackedMediaBlob, OaksProtocolError, type OaksPluginContext } from './client.js';
import type {
  DataFormat,
  SimpleData,
  SimpleDate,
  SimpleDateParts,
  SimpleDateQualifier,
  SimpleEvent,
  SimpleFamily,
  SimpleIndividual,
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

/** Options controlling SVG rasterization and PNG encoding in `svgToPngArrayBuffer`. */
export interface SvgToPngOptions {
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
 * Rasterizes an `SVGSVGElement` to a PNG `ArrayBuffer` (suitable for zero-copy
 * transfer from `onExport('png')`).
 */
export async function svgToPngArrayBuffer(
  svgElement: SVGSVGElement,
  options: SvgToPngOptions = {},
): Promise<ArrayBuffer> {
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
    throw new Error('PNG export scale must be a positive finite number');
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

    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Canvas PNG encoding failed'))),
        'image/png',
      );
    });
    return await pngBlob.arrayBuffer();
  } finally {
    URL.revokeObjectURL(url);
  }
}
