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
  SettingsSchema,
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
  /** Month style when month is present. Defaults to `'short'` (or `'numeric'` when `compact` is `true`). */
  monthStyle?: 'numeric' | 'short' | 'long';
  /** Include qualifier prefixes (`c.`, `bef.`, `aft.`, etc.). Defaults to `true`. */
  includeQualifier?: boolean;
  /** Render a narrow-pane-friendly compact date (numeric month/day and short qualifier symbols). Defaults to `false`. */
  compact?: boolean;
}

type QualifierToken = string | { readonly text: string; readonly suffix?: boolean };

interface QualifierLabels {
  about: QualifierToken;
  before: QualifierToken;
  after: QualifierToken;
  calculated: QualifierToken;
  estimated: QualifierToken;
  betweenPrefix: string;
  betweenJoin: string;
  betweenSuffix?: string;
  fromPrefix: string;
  fromJoin: string;
  born: string;
  died: string;
}

const QUALIFIER_LABELS: Record<string, QualifierLabels> = {
  bg: {
    about: 'ок. ',
    before: 'преди ',
    after: 'след ',
    calculated: 'прибл. ',
    estimated: 'оц. ',
    betweenPrefix: 'между ',
    betweenJoin: ' и ',
    fromPrefix: '',
    fromJoin: '–',
    born: 'род. ',
    died: 'поч. ',
  },
  cs: {
    about: 'okolo ',
    before: 'před ',
    after: 'po ',
    calculated: 'vypočt. ',
    estimated: 'odhadem ',
    betweenPrefix: 'mezi ',
    betweenJoin: ' a ',
    fromPrefix: '',
    fromJoin: '–',
    born: '* ',
    died: '† ',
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
  es: {
    about: 'aprox. ',
    before: 'antes de ',
    after: 'después de ',
    calculated: 'calc. ',
    estimated: 'est. ',
    betweenPrefix: 'entre ',
    betweenJoin: ' y ',
    fromPrefix: '',
    fromJoin: '–',
    born: 'n. ',
    died: 'f. ',
  },
  fi: {
    about: 'n. ',
    before: 'ennen ',
    after: { text: ' jälkeen', suffix: true },
    calculated: 'lask. ',
    estimated: 'arv. ',
    betweenPrefix: '',
    betweenJoin: '–',
    betweenSuffix: ' välillä',
    fromPrefix: '',
    fromJoin: '–',
    born: 's. ',
    died: 'k. ',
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
  hu: {
    about: 'kb. ',
    before: { text: ' előtt', suffix: true },
    after: { text: ' után', suffix: true },
    calculated: 'szám. ',
    estimated: 'becs. ',
    betweenPrefix: '',
    betweenJoin: ' és ',
    betweenSuffix: ' között',
    fromPrefix: '',
    fromJoin: '–',
    born: 'szül. ',
    died: '† ',
  },
  it: {
    about: 'circa ',
    before: 'prima del ',
    after: 'dopo il ',
    calculated: 'calc. ',
    estimated: 'stim. ',
    betweenPrefix: 'tra ',
    betweenJoin: ' e ',
    fromPrefix: '',
    fromJoin: '–',
    born: 'n. ',
    died: 'm. ',
  },
  nl: {
    about: 'ca. ',
    before: 'voor ',
    after: 'na ',
    calculated: 'ber. ',
    estimated: 'gesch. ',
    betweenPrefix: 'tussen ',
    betweenJoin: ' en ',
    fromPrefix: '',
    fromJoin: '–',
    born: 'geb. ',
    died: 'overl. ',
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
  pt: {
    about: 'aprox. ',
    before: 'antes de ',
    after: 'após ',
    calculated: 'calc. ',
    estimated: 'est. ',
    betweenPrefix: 'entre ',
    betweenJoin: ' e ',
    fromPrefix: '',
    fromJoin: '–',
    born: 'n. ',
    died: 'f. ',
  },
  ru: {
    about: 'ок. ',
    before: 'до ',
    after: 'после ',
    calculated: 'выч. ',
    estimated: 'оцен. ',
    betweenPrefix: 'между ',
    betweenJoin: ' и ',
    fromPrefix: '',
    fromJoin: '–',
    born: 'род. ',
    died: 'ум. ',
  },
  sv: {
    about: 'ung. ',
    before: 'före ',
    after: 'efter ',
    calculated: 'ber. ',
    estimated: 'uppsk. ',
    betweenPrefix: 'mellan ',
    betweenJoin: ' och ',
    fromPrefix: '',
    fromJoin: '–',
    born: 'f. ',
    died: 'd. ',
  },
  uk: {
    about: 'бл. ',
    before: 'до ',
    after: 'після ',
    calculated: 'обчисл. ',
    estimated: 'орієнт. ',
    betweenPrefix: 'між ',
    betweenJoin: ' і ',
    fromPrefix: '',
    fromJoin: '–',
    born: 'нар. ',
    died: 'пом. ',
  },
};

const COMPACT_QUALIFIER_LABELS: QualifierLabels = {
  about: '~',
  before: '<',
  after: '>',
  calculated: '~',
  estimated: '~',
  betweenPrefix: '',
  betweenJoin: '–',
  fromPrefix: '',
  fromJoin: '–',
  born: '*',
  died: '†',
};

function getQualifierLabels(locale: string, compact = false): QualifierLabels {
  if (compact) return COMPACT_QUALIFIER_LABELS;
  const base = locale.toLowerCase().split(/[-_]/)[0] ?? 'en';
  return QUALIFIER_LABELS[base] ?? QUALIFIER_LABELS.en!;
}

function daysInCalendarMonth(year: number | undefined, month: number): number {
  const probe = new Date(0);
  probe.setUTCFullYear(year ?? 2000, month, 0);
  return probe.getUTCDate();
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

  if (month !== undefined && Number.isInteger(month) && month >= 1 && month <= 12) {
    const maxDay = daysInCalendarMonth(year, month);
    const validDay =
      day !== undefined && Number.isInteger(day) && day >= 1 && day <= maxDay ? day : undefined;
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

function formatQualified(value: string, token: QualifierToken): string {
  if (typeof token === 'string') return `${token}${value}`;
  return token.suffix ? `${value}${token.text}` : `${token.text}${value}`;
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
      return formatQualified(startText, labels.about);
    case 'before':
      return formatQualified(startText, labels.before);
    case 'after':
      return formatQualified(startText, labels.after);
    case 'calculated':
      return formatQualified(startText, labels.calculated);
    case 'estimated':
      return formatQualified(startText, labels.estimated);
    case 'between':
      return endText
        ? `${labels.betweenPrefix}${startText}${labels.betweenJoin}${endText}${labels.betweenSuffix ?? ''}`
        : `${labels.betweenPrefix}${startText}${labels.betweenSuffix ?? ''}`;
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
  const compact = Boolean(options.compact);
  const monthStyle = options.monthStyle ?? (compact ? 'numeric' : 'short');
  const includeQualifier = options.includeQualifier ?? true;

  const startText = formatDateParts(date, locale, monthStyle);
  if (!startText) {
    return date.raw?.trim() ?? '';
  }

  const endText = date.end ? formatDateParts(date.end, locale, monthStyle) : '';
  if (!includeQualifier) {
    return endText ? `${startText}–${endText}` : startText;
  }
  return applyQualifier(startText, date.qualifier, endText, getQualifierLabels(locale, compact));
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
  return applyQualifier(
    startText,
    date.qualifier,
    endText,
    getQualifierLabels(locale, options.compact),
  );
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
  const labels = getQualifierLabels(options.locale ?? 'en', options.compact);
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
  type Subscriber = (url: string | null) => void;
  const inflight = new Map<string, { controller: AbortController; subscribers: Set<Subscriber> }>();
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
      const signal = opts?.signal;
      if (signal?.aborted) return null;
      const key = keyFor(mediaId, opts);
      if (resolved.has(key)) return resolved.get(key) ?? null;
      const pending = inflight.get(key);
      const request = pending ?? {
        controller: new AbortController(),
        subscribers: new Set<Subscriber>(),
      };
      const { controller, subscribers } = request;
      const result = new Promise<string | null>((resolve) => {
        const finish: Subscriber = (url) => {
          signal?.removeEventListener('abort', cancel);
          subscribers.delete(finish);
          resolve(url);
        };
        const cancel = () => {
          finish(null);
          if (!subscribers.size) {
            inflight.delete(key);
            controller.abort();
          }
        };
        subscribers.add(finish);
        signal?.addEventListener('abort', cancel, { once: true });
      });
      if (pending) return result;
      inflight.set(key, request);
      const myGen = generation;
      const load = async () => {
        let value: string | null = null;
        try {
          const url = await ctx.getMediaObjectUrl(mediaId, {
            maxWidth: opts?.maxWidth ?? defaults.maxWidth,
            maxHeight: opts?.maxHeight ?? defaults.maxHeight,
            signal: controller.signal,
          });
          if (myGen !== generation || controller.signal.aborted) {
            ctx.revokeMediaObjectUrl(url);
          } else {
            resolved.set(key, url);
            value = url;
          }
        } catch (err) {
          if (myGen === generation && !controller.signal.aborted && !isCancelledError(err)) {
            resolved.set(key, null);
          }
        } finally {
          if (inflight.get(key) === request) inflight.delete(key);
          for (const finish of subscribers) finish(value);
        }
      };
      void load();
      return result;
    },
    clear() {
      generation += 1;
      for (const url of resolved.values()) {
        if (url) ctx.revokeMediaObjectUrl(url);
      }
      resolved.clear();
      for (const { controller, subscribers } of inflight.values()) {
        for (const finish of subscribers) finish(null);
        controller.abort();
      }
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
  /** Resolve `--oaks-*` CSS custom properties into the embedded `<style>` for standalone exports. */
  resolveCssVariables?: boolean;
  /** Theme used when resolving `--oaks-*` CSS custom properties (defaults to active document theme or `'light'`). */
  theme?: ThemeMode;
  /** Optional CSS selectors of interactive chrome elements to strip from the exported clone. */
  stripSelectors?: string[];
  /** Explicit pixel width to stamp on the cloned `<svg>`. */
  width?: number;
  /** Explicit pixel height to stamp on the cloned `<svg>`. */
  height?: number;
}

const OAKS_LIGHT_TOKENS: Readonly<Record<string, string>> = {
  '--oaks-bg': '#ffffff',
  '--oaks-canvas': '#f8fafc',
  '--oaks-surface': 'rgba(255, 255, 255, 0.94)',
  '--oaks-surface-solid': '#f8fafc',
  '--oaks-surface-hover': '#f1f5f9',
  '--oaks-text': '#0f172a',
  '--oaks-text-secondary': '#334155',
  '--oaks-text-muted': '#475569',
  '--oaks-border': '#e2e8f0',
  '--oaks-border-strong': '#cbd5e1',
  '--oaks-accent': '#2563eb',
  '--oaks-accent-soft': 'rgba(37, 99, 235, 0.14)',
  '--oaks-accent-text': '#1d4ed8',
  '--oaks-selection': '#0f172a',
  '--oaks-selection-soft': 'rgba(15, 23, 42, 0.14)',
  '--oaks-selection-shadow': 'drop-shadow(0 0 4px rgba(15, 23, 42, 0.48))',
  '--oaks-shadow': '0 2px 12px rgba(15, 23, 42, 0.1)',
  '--oaks-warn-bg': '#fffbeb',
  '--oaks-warn-border': '#f59e0b',
  '--oaks-warn-text': '#92400e',
  '--oaks-error-bg': '#fef2f2',
  '--oaks-error-border': '#fca5a5',
  '--oaks-error-text': '#991b1b',
  '--oaks-info-bg': '#eff6ff',
  '--oaks-info-border': '#bfdbfe',
  '--oaks-info-text': '#1e40af',
  '--oaks-radius': '8px',
};

const OAKS_DARK_TOKENS: Readonly<Record<string, string>> = {
  '--oaks-bg': '#0f172a',
  '--oaks-canvas': '#0f172a',
  '--oaks-surface': 'rgba(30, 41, 59, 0.94)',
  '--oaks-surface-solid': '#1e293b',
  '--oaks-surface-hover': '#334155',
  '--oaks-text': '#f1f5f9',
  '--oaks-text-secondary': '#cbd5e1',
  '--oaks-text-muted': '#94a3b8',
  '--oaks-border': '#334155',
  '--oaks-border-strong': '#475569',
  '--oaks-accent': '#60a5fa',
  '--oaks-accent-soft': 'rgba(96, 165, 250, 0.2)',
  '--oaks-accent-text': '#93c5fd',
  '--oaks-selection': '#f8fafc',
  '--oaks-selection-soft': 'rgba(248, 250, 252, 0.22)',
  '--oaks-selection-shadow': 'drop-shadow(0 0 5px rgba(248, 250, 252, 0.55))',
  '--oaks-shadow': '0 2px 14px rgba(0, 0, 0, 0.45)',
  '--oaks-warn-bg': '#292014',
  '--oaks-warn-border': '#d97706',
  '--oaks-warn-text': '#fcd34d',
  '--oaks-error-bg': '#450a0a',
  '--oaks-error-border': '#dc2626',
  '--oaks-error-text': '#fecaca',
  '--oaks-info-bg': '#172554',
  '--oaks-info-border': '#1d4ed8',
  '--oaks-info-text': '#bfdbfe',
  '--oaks-radius': '8px',
};

/**
 * Produces a standalone CSS block defining all `--oaks-*` custom properties
 * for the requested (or active document) theme so exported SVGs/PNGs resolve
 * theme variables outside the iframe.
 */
export function resolveOaksCssVariables(theme?: ThemeMode): string {
  const activeDocTheme: ThemeMode =
    typeof document !== 'undefined' && document.documentElement?.dataset?.theme === 'dark'
      ? 'dark'
      : 'light';
  const mode: ThemeMode = theme ?? activeDocTheme;
  const fallback = mode === 'dark' ? OAKS_DARK_TOKENS : OAKS_LIGHT_TOKENS;
  const computed =
    !theme && typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
      ? window.getComputedStyle(document.documentElement)
      : null;

  const decls: string[] = [];
  for (const [key, fallbackVal] of Object.entries(fallback)) {
    const liveVal = computed?.getPropertyValue(key).trim();
    decls.push(`${key}: ${liveVal || fallbackVal};`);
  }
  return `:root, svg {\n  ${decls.join('\n  ')}\n}`;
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

  const cssParts: string[] = [];
  if (options.resolveCssVariables) {
    cssParts.push(resolveOaksCssVariables(options.theme));
  }
  if (options.css) {
    cssParts.push(options.css);
  }
  if (cssParts.length > 0) {
    const styleEl = document.createElementNS('http://www.w3.org/2000/svg', 'style');
    styleEl.textContent = cssParts.join('\n');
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
  /** Resolve `--oaks-*` CSS custom properties before rasterizing. Defaults to `true`. */
  resolveCssVariables?: boolean;
  /** Theme used when resolving `--oaks-*` CSS custom properties. */
  theme?: ThemeMode;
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
    resolveCssVariables: options.resolveCssVariables ?? true,
    theme: options.theme,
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

/** Options for `wrapPrintHtml`. */
export interface WrapPrintHtmlOptions {
  title: string;
  locale?: string;
  orientation?: 'portrait' | 'landscape';
  /** Optional CSS rules appended to the print document `<style>` block. */
  css?: string;
}

/**
 * Wraps arbitrary body HTML in a clean, light-paper printable HTML document
 * suitable for returning from `onExport('print-html')`.
 */
export function wrapPrintHtml(bodyHtml: string, options: WrapPrintHtmlOptions): string {
  const langAttr = options.locale ? ` lang="${escapeHtml(options.locale)}"` : '';
  const orientation = options.orientation === 'landscape' ? 'landscape' : 'portrait';
  const title = escapeHtml(options.title);
  const extraCss = options.css ? `\n${options.css}` : '';
  return `<!DOCTYPE html>
<html${langAttr}>
<head>
<meta charset="utf-8">
<title>${title}</title>
<style>
@page { size: ${orientation}; margin: 12mm; }
html, body { margin: 0; padding: 0; background: #ffffff; color: #0f172a; font-family: system-ui, -apple-system, sans-serif; }${extraCss}
</style>
</head>
<body>
${bodyHtml}
</body>
</html>`;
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
  return wrapPrintHtml(svgText, {
    title: options.title,
    locale: options.locale,
    orientation: options.orientation === 'portrait' ? 'portrait' : 'landscape',
    css: `body { display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 100vh; padding: 12px; box-sizing: border-box; }
svg { max-width: 100%; max-height: 100%; height: auto; display: block; }`,
  });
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
  --oaks-text-secondary: #334155;
  --oaks-text-muted: #475569;
  --oaks-border: #e2e8f0;
  --oaks-border-strong: #cbd5e1;
  --oaks-accent: #2563eb;
  --oaks-accent-soft: rgba(37, 99, 235, 0.14);
  --oaks-accent-text: #1d4ed8;
  --oaks-selection: #0f172a;
  --oaks-selection-soft: rgba(15, 23, 42, 0.14);
  --oaks-selection-shadow: drop-shadow(0 0 4px rgba(15, 23, 42, 0.48));
  --oaks-shadow: 0 2px 12px rgba(15, 23, 42, 0.1);
  --oaks-warn-bg: #fffbeb;
  --oaks-warn-border: #f59e0b;
  --oaks-warn-text: #92400e;
  --oaks-error-bg: #fef2f2;
  --oaks-error-border: #fca5a5;
  --oaks-error-text: #991b1b;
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
  --oaks-text-secondary: #cbd5e1;
  --oaks-text-muted: #94a3b8;
  --oaks-border: #334155;
  --oaks-border-strong: #475569;
  --oaks-accent: #60a5fa;
  --oaks-accent-soft: rgba(96, 165, 250, 0.2);
  --oaks-accent-text: #93c5fd;
  --oaks-selection: #f8fafc;
  --oaks-selection-soft: rgba(248, 250, 252, 0.22);
  --oaks-selection-shadow: drop-shadow(0 0 5px rgba(248, 250, 252, 0.55));
  --oaks-shadow: 0 2px 14px rgba(0, 0, 0, 0.45);
  --oaks-warn-bg: #292014;
  --oaks-warn-border: #d97706;
  --oaks-warn-text: #fcd34d;
  --oaks-error-bg: #450a0a;
  --oaks-error-border: #dc2626;
  --oaks-error-text: #fecaca;
  --oaks-info-bg: #172554;
  --oaks-info-border: #1d4ed8;
  --oaks-info-text: #bfdbfe;
}
:focus:not(:focus-visible) {
  outline: none;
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
@media (pointer: coarse) {
  .oaks-toolbar-btn {
    min-width: 44px;
    height: 44px;
  }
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
  box-sizing: border-box;
  max-width: min(360px, calc(100% - 240px));
  flex-wrap: wrap;
  overflow: hidden;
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
  flex: 0 1 auto;
  max-width: 100%;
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
@media (max-width: 600px) {
  .oaks-selection-pill {
    bottom: 76px;
    max-width: calc(100% - 28px);
  }
  .oaks-pill-btn {
    white-space: normal;
    text-align: center;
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
  user-select: text;
}
.oaks-notice.oaks-notice-warn {
  background: var(--oaks-warn-bg);
  border-color: var(--oaks-warn-border);
  color: var(--oaks-warn-text);
}
.oaks-notice.oaks-notice-error {
  background: var(--oaks-error-bg);
  border-color: var(--oaks-error-border);
  color: var(--oaks-error-text);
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
  user-select: text;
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
  toolbar?: string;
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
  /** Accessible `aria-label` for the toolbar container. Defaults to `labels.toolbar ?? 'Canvas controls'`. */
  ariaLabel?: string;
}

export interface CanvasToolbarHandle {
  element: HTMLDivElement;
  setLabels(labels: CanvasToolbarLabels): void;
}

/** Creates a consistent bottom-right pan/zoom toolbar (`−`, `⤢`, `+`, and optional `⌖`). */
export function createCanvasToolbar(options: CanvasToolbarOptions): CanvasToolbarHandle {
  const el = document.createElement('div');
  el.className = 'oaks-toolbar';
  el.setAttribute('role', 'toolbar');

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
    el.setAttribute('aria-label', labels.toolbar ?? options.ariaLabel ?? 'Canvas controls');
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

  const labelEl = document.createElement('span');
  labelEl.className = 'oaks-pill-label';

  const metaEl = document.createElement('span');
  metaEl.className = 'oaks-pill-meta';

  const btnEl = document.createElement('button');
  btnEl.type = 'button';
  btnEl.className = 'oaks-pill-btn';

  let currentOnAction: (() => void) | null = null;
  btnEl.addEventListener('click', () => {
    currentOnAction?.();
  });

  return {
    element: el,
    update(state) {
      if (!state) {
        currentOnAction = null;
        el.hidden = true;
        return;
      }

      labelEl.textContent = state.label;
      if (labelEl.parentNode !== el) {
        el.insertBefore(labelEl, el.firstChild);
      }

      if (state.meta) {
        metaEl.textContent = state.meta;
        if (metaEl.parentNode !== el) {
          el.insertBefore(metaEl, labelEl.nextSibling);
        }
      } else if (metaEl.parentNode === el) {
        metaEl.remove();
      }

      if (state.actionLabel && state.onAction) {
        currentOnAction = state.onAction;
        btnEl.textContent = state.actionLabel;
        if (btnEl.parentNode !== el) {
          el.append(btnEl);
        }
      } else {
        currentOnAction = null;
        if (btnEl.parentNode === el) {
          btnEl.remove();
        }
      }

      el.hidden = false;
    },
  };
}

export type NoticeTone = 'info' | 'warn' | 'error';

export interface NoticeBannerOptions {
  /** Layout variant: `'overlay'` (default top-left floating pill) or `'inline'` (normal document flow). */
  variant?: 'overlay' | 'inline';
  /** Visual and ARIA severity tone. Defaults to `'info'`. */
  tone?: NoticeTone;
}

export interface NoticeBannerShowOptions {
  tone?: NoticeTone;
}

export interface NoticeBannerHandle {
  element: HTMLDivElement;
  show(message: string, dismissLabel: string, options?: NoticeBannerShowOptions): void;
  hide(): void;
  isDismissed(): boolean;
  resetDismissed(): void;
}

/** Creates a consistent dismissible status/partial-dataset banner (`'overlay'` or `'inline'`). */
export function createNoticeBanner(options?: NoticeBannerOptions): NoticeBannerHandle {
  const el = document.createElement('div');
  const baseClass =
    options?.variant === 'inline' ? 'oaks-notice oaks-notice-inline' : 'oaks-notice';
  const defaultTone: NoticeTone = options?.tone ?? 'info';
  el.hidden = true;
  let dismissed = false;

  const textEl = document.createElement('span');
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'oaks-notice-close';
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', () => {
    dismissed = true;
    el.hidden = true;
  });
  el.append(textEl, closeBtn);

  const applyTone = (tone: NoticeTone) => {
    el.className =
      tone === 'error'
        ? `${baseClass} oaks-notice-error`
        : tone === 'warn'
          ? `${baseClass} oaks-notice-warn`
          : baseClass;
    el.setAttribute('role', tone === 'error' ? 'alert' : 'status');
  };

  applyTone(defaultTone);

  return {
    element: el,
    show(message, dismissLabel, showOpts) {
      const tone = showOpts?.tone ?? defaultTone;
      applyTone(tone);
      if (dismissed) {
        el.hidden = true;
        return;
      }
      textEl.textContent = message;
      closeBtn.title = dismissLabel;
      closeBtn.setAttribute('aria-label', dismissLabel);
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
  const result: Record<string, boolean | number | string> = { ...defaults };
  if (incoming) {
    for (const [key, value] of Object.entries(incoming)) {
      if (value !== undefined) {
        result[key] = value;
      }
    }
  }
  return result as T;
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
  if (res.scope?.truncated === false) return false;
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
  /** Optional 4th toolbar button (`⌖`) to recenter on the root/focused person. */
  onCenter?: () => void;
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
  setNotice(message: string | null, dismissLabel?: string, options?: NoticeBannerShowOptions): void;
  resetNoticeDismissed(): void;
  showEmpty(message: string): void;
  hideEmpty(): void;
  setAriaLabel(label: string): void;
  setToolbarLabels(labels: CanvasToolbarLabels): void;
  setSelectionPill(state: SelectionPillState | null): void;
  destroy(): void;
}

const SVG_VIEWPORT_BASE_CSS = `#app,
.oaks-viewport-host {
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
  touch-action: none;
}
.oaks-svg-viewport:focus-visible {
  outline: 2px solid var(--oaks-accent);
  outline-offset: -2px;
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

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * Creates a reusable pan/zoom SVG viewport controller with pointer-drag panning
 * (including `setPointerCapture`, `pointercancel`, multi-touch pinch-to-zoom, and
 * drag-threshold click suppression), smooth `deltaY`-scaled wheel zoom, keyboard
 * pan/zoom, `prefers-reduced-motion` support, center-anchored `+/-` toolbar buttons,
 * `ResizeObserver` auto-refit, selection pill, optional notice banner, centered empty
 * state, and clean teardown.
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
  const activePointers = new Map<number, { x: number; y: number }>();
  let pinchDistance: number | null = null;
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

  const getPinchMetrics = (): { dist: number; midX: number; midY: number } | null => {
    if (activePointers.size < 2) return null;
    const pts = Array.from(activePointers.values());
    const a = pts[0]!;
    const b = pts[1]!;
    return {
      dist: Math.hypot(b.x - a.x, b.y - a.y),
      midX: (a.x + b.x) / 2,
      midY: (a.y + b.y) / 2,
    };
  };

  const onPointerMove = (e: PointerEvent) => {
    if (activePointers.has(e.pointerId)) {
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    if (activePointers.size >= 2 && viewportEl) {
      const metrics = getPinchMetrics();
      if (metrics && metrics.dist > 0) {
        if (pinchDistance !== null && pinchDistance > 0) {
          const rect = viewportEl.getBoundingClientRect();
          const factor = Math.min(2, Math.max(0.5, metrics.dist / pinchDistance));
          zoomAt(factor, metrics.midX - rect.left, metrics.midY - rect.top);
        }
        pinchDistance = metrics.dist;
      }
      return;
    }

    if (!dragging || e.pointerId !== activePointerId) return;
    if (!hasDraggedPastThreshold) {
      if (Math.hypot(e.clientX - downClientX, e.clientY - downClientY) < dragThresholdPx) {
        return;
      }
      hasDraggedPastThreshold = true;
      hasUserZoomed = true;
      viewportEl?.classList.add('is-dragging');
      try {
        viewportEl?.setPointerCapture?.(e.pointerId);
      } catch {
        // ignore if pointer capture is unsupported in test environments
      }
    }
    panX = e.clientX - startX;
    panY = e.clientY - startY;
    applyTransform();
  };

  const endDrag = (e: PointerEvent) => {
    activePointers.delete(e.pointerId);
    if (activePointers.size < 2) {
      pinchDistance = null;
    }
    try {
      if (viewportEl?.hasPointerCapture?.(e.pointerId)) {
        viewportEl.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore if pointer capture is unavailable or already released
    }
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

  const onViewportKeydown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target as Element | null;
    const tag = target?.tagName?.toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') return;

    if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      zoomCenter(1.18);
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      zoomCenter(0.85);
    } else if (e.key === '0') {
      e.preventDefault();
      hasUserZoomed = false;
      fitToViewport({ animate: true });
    } else if (
      (target === viewportEl || target === svgEl) &&
      (e.key === 'ArrowUp' ||
        e.key === 'ArrowDown' ||
        e.key === 'ArrowLeft' ||
        e.key === 'ArrowRight')
    ) {
      e.preventDefault();
      const step = e.shiftKey ? 120 : 48;
      if (e.key === 'ArrowUp') panY += step;
      else if (e.key === 'ArrowDown') panY -= step;
      else if (e.key === 'ArrowLeft') panX += step;
      else if (e.key === 'ArrowRight') panX -= step;
      hasUserZoomed = true;
      applyTransform();
    }
  };

  function applyTransform(opts?: { animate?: boolean }) {
    if (!svgEl) return;
    svgEl.style.transition =
      opts?.animate && !prefersReducedMotion() ? animationTransition : 'none';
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
    app.classList.add('oaks-viewport-host');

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
      ...(options.onCenter ? { onCenter: options.onCenter } : {}),
    });

    viewportEl = document.createElement('div');
    viewportEl.className = options.viewportClass
      ? `oaks-svg-viewport ${options.viewportClass}`
      : 'oaks-svg-viewport';
    viewportEl.tabIndex = 0;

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
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      if (dragIgnoreSelector && (e.target as Element | null)?.closest(dragIgnoreSelector)) return;
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (activePointers.size >= 2) {
        for (const pid of activePointers.keys()) {
          try {
            viewportEl?.setPointerCapture?.(pid);
          } catch {
            // ignore if pointer capture is unsupported in test environments
          }
        }
        dragging = false;
        activePointerId = null;
        hasDraggedPastThreshold = false;
        viewportEl?.classList.remove('is-dragging');
        pinchDistance = getPinchMetrics()?.dist ?? null;
        return;
      }

      if (activePointerId !== null) return;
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
    viewportEl.addEventListener('keydown', onViewportKeydown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);

    viewportEl.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        let normalizedDelta = e.deltaY;
        if (e.deltaMode === 1) {
          normalizedDelta *= 16;
        } else if (e.deltaMode === 2) {
          normalizedDelta *= viewportEl?.clientHeight || 600;
        }
        const intensity = e.ctrlKey ? 0.01 : 0.002;
        const factor = Math.min(2, Math.max(0.5, Math.exp(-normalizedDelta * intensity)));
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

  function setNotice(
    message: string | null,
    dismissLabel = 'Dismiss',
    noticeOpts?: NoticeBannerShowOptions,
  ) {
    if (!notice) return;
    if (!message || notice.isDismissed()) {
      notice.hide();
      return;
    }
    notice.show(message, dismissLabel, noticeOpts);
  }

  function resetNoticeDismissed() {
    notice?.resetDismissed();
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
    viewportEl?.removeEventListener('keydown', onViewportKeydown);
    hostContainer?.classList.remove('oaks-viewport-host');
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
    activePointers.clear();
    pinchDistance = null;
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
    resetNoticeDismissed,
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

const NAMED_CSS_RGB: Readonly<Record<string, [number, number, number]>> = {
  aqua: [0, 255, 255],
  beige: [245, 245, 220],
  black: [0, 0, 0],
  blue: [0, 0, 255],
  brown: [165, 42, 42],
  coral: [255, 127, 80],
  crimson: [220, 20, 60],
  cyan: [0, 255, 255],
  darkblue: [0, 0, 139],
  darkgray: [169, 169, 169],
  darkgreen: [0, 100, 0],
  darkgrey: [169, 169, 169],
  darkred: [139, 0, 0],
  dimgray: [105, 105, 105],
  dimgrey: [105, 105, 105],
  fuchsia: [255, 0, 255],
  gold: [255, 215, 0],
  gray: [128, 128, 128],
  green: [0, 128, 0],
  grey: [128, 128, 128],
  indigo: [75, 0, 130],
  ivory: [255, 255, 240],
  lightblue: [173, 216, 230],
  lightgray: [211, 211, 211],
  lightgreen: [144, 238, 144],
  lightgrey: [211, 211, 211],
  lightyellow: [255, 255, 224],
  lime: [0, 255, 0],
  magenta: [255, 0, 255],
  maroon: [128, 0, 0],
  midnightblue: [25, 25, 112],
  navy: [0, 0, 128],
  olive: [128, 128, 0],
  orange: [255, 165, 0],
  pink: [255, 192, 203],
  purple: [128, 0, 128],
  red: [255, 0, 0],
  silver: [192, 192, 192],
  snow: [255, 250, 250],
  teal: [0, 128, 128],
  violet: [238, 130, 238],
  white: [255, 255, 255],
  whitesmoke: [245, 245, 245],
  yellow: [255, 255, 0],
};

function parseAlphaToken(raw: string | undefined): number {
  if (!raw) return 1;
  const trimmed = raw.trim();
  if (trimmed.endsWith('%')) {
    const pct = Number(trimmed.slice(0, -1));
    return Number.isFinite(pct) ? Math.min(1, Math.max(0, pct / 100)) : 1;
  }
  const num = Number(trimmed);
  return Number.isFinite(num) ? Math.min(1, Math.max(0, num)) : 1;
}

function parseRgbChannel(raw: string): number {
  const trimmed = raw.trim();
  if (trimmed.endsWith('%')) {
    const pct = Number(trimmed.slice(0, -1));
    return Number.isFinite(pct) ? Math.min(255, Math.max(0, (pct / 100) * 255)) : NaN;
  }
  const num = Number(trimmed);
  return Number.isFinite(num) ? Math.min(255, Math.max(0, num)) : NaN;
}

function hslToRgb(hDeg: number, sPct: number, lPct: number): [number, number, number] {
  const h = ((hDeg % 360) + 360) % 360;
  const s = Math.min(1, Math.max(0, sPct / 100));
  const l = Math.min(1, Math.max(0, lPct / 100));
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (h < 60) [r1, g1, b1] = [c, x, 0];
  else if (h < 120) [r1, g1, b1] = [x, c, 0];
  else if (h < 180) [r1, g1, b1] = [0, c, x];
  else if (h < 240) [r1, g1, b1] = [0, x, c];
  else if (h < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  return [Math.round((r1 + m) * 255), Math.round((g1 + m) * 255), Math.round((b1 + m) * 255)];
}

/**
 * Returns `true` when a CSS hex (`#RGB`/`#RGBA`/`#RRGGBB`/`#RRGGBBAA`),
 * `rgb()`/`rgba()` (numeric or percentage), `hsl()`/`hsla()`, or common named
 * color has low relative luminance (< 0.5). Returns `fallbackDark` when the
 * color is transparent (alpha < 0.5) or unrecognized (e.g. `var(...)`).
 */
export function isColorDark(color: string, fallbackDark = false): boolean {
  const trimmed = color.trim();
  const lower = trimmed.toLowerCase();
  if (!lower || lower === 'transparent') return fallbackDark;

  let r: number;
  let g: number;
  let b: number;
  let alpha = 1;

  if (SAFE_HEX_COLOR_RE.test(trimmed)) {
    const hex = trimmed.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      r = parseInt(hex[0]! + hex[0]!, 16);
      g = parseInt(hex[1]! + hex[1]!, 16);
      b = parseInt(hex[2]! + hex[2]!, 16);
      if (hex.length === 4) {
        alpha = parseInt(hex[3]! + hex[3]!, 16) / 255;
      }
    } else {
      r = parseInt(hex.slice(0, 2), 16);
      g = parseInt(hex.slice(2, 4), 16);
      b = parseInt(hex.slice(4, 6), 16);
      if (hex.length === 8) {
        alpha = parseInt(hex.slice(6, 8), 16) / 255;
      }
    }
  } else if (lower in NAMED_CSS_RGB) {
    [r, g, b] = NAMED_CSS_RGB[lower]!;
  } else {
    const rgbMatch =
      /^rgba?\(\s*([0-9.]+%?)\s*[,\s]\s*([0-9.]+%?)\s*[,\s]\s*([0-9.]+%?)(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/i.exec(
        trimmed,
      );
    if (rgbMatch) {
      r = parseRgbChannel(rgbMatch[1]!);
      g = parseRgbChannel(rgbMatch[2]!);
      b = parseRgbChannel(rgbMatch[3]!);
      alpha = parseAlphaToken(rgbMatch[4]);
      if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
        return fallbackDark;
      }
    } else {
      const hslMatch =
        /^hsla?\(\s*(-?[0-9.]+)(deg|rad|turn)?\s*[,\s]\s*([0-9.]+)%\s*[,\s]\s*([0-9.]+)%(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/i.exec(
          trimmed,
        );
      if (!hslMatch) return fallbackDark;
      let hue = Number(hslMatch[1]);
      const unit = hslMatch[2]?.toLowerCase();
      if (unit === 'rad') hue = (hue * 180) / Math.PI;
      else if (unit === 'turn') hue *= 360;
      const sat = Number(hslMatch[3]);
      const light = Number(hslMatch[4]);
      alpha = parseAlphaToken(hslMatch[5]);
      if (!Number.isFinite(hue) || !Number.isFinite(sat) || !Number.isFinite(light)) {
        return fallbackDark;
      }
      [r, g, b] = hslToRgb(hue, sat, light);
    }
  }

  if (alpha < 0.5) return fallbackDark;
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance < 0.5;
}

// ---------------------------------------------------------------------------
// Declarative Settings Schema Validator
// ---------------------------------------------------------------------------

/** Outcome returned by `validateSettingsSchema`. */
export interface SettingsSchemaValidationResult {
  valid: boolean;
  errors: string[];
}

const VALID_FIELD_TYPES = new Set(['boolean', 'select', 'number', 'string', 'color']);

/**
 * Validates a plugin's declarative `SettingsSchema` for duplicate keys/section IDs,
 * missing labels, invalid numeric bounds (`min > max`, `step <= 0`, out-of-range
 * default), or select defaults that do not match any declared option value.
 */
export function validateSettingsSchema(schema: unknown): SettingsSchemaValidationResult {
  const errors: string[] = [];
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return { valid: false, errors: ['settingsSchema must be an object'] };
  }
  const s = schema as Partial<SettingsSchema>;
  if (!Array.isArray(s.sections)) {
    return { valid: false, errors: ['settingsSchema.sections must be an array'] };
  }

  const seenSectionIds = new Set<string>();
  const seenFieldKeys = new Set<string>();

  for (let si = 0; si < s.sections.length; si++) {
    const sec = s.sections[si] as Record<string, unknown> | undefined;
    const secLabel = `sections[${si}]`;
    if (!sec || typeof sec !== 'object' || Array.isArray(sec)) {
      errors.push(`${secLabel} must be an object`);
      continue;
    }
    if (typeof sec.id !== 'string' || !sec.id.trim()) {
      errors.push(`${secLabel}.id must be a non-empty string`);
    } else if (seenSectionIds.has(sec.id)) {
      errors.push(`Duplicate section id "${sec.id}"`);
    } else {
      seenSectionIds.add(sec.id);
    }
    if (typeof sec.title !== 'string' || !sec.title.trim()) {
      errors.push(`${secLabel}.title must be a non-empty string`);
    }
    if (!Array.isArray(sec.fields)) {
      errors.push(`${secLabel}.fields must be an array`);
      continue;
    }

    for (let fi = 0; fi < sec.fields.length; fi++) {
      const field = sec.fields[fi] as Record<string, unknown> | undefined;
      const fLabel = `${secLabel}.fields[${fi}]`;
      if (!field || typeof field !== 'object' || Array.isArray(field)) {
        errors.push(`${fLabel} must be an object`);
        continue;
      }
      if (typeof field.key !== 'string' || !field.key.trim()) {
        errors.push(`${fLabel}.key must be a non-empty string`);
      } else if (seenFieldKeys.has(field.key)) {
        errors.push(`Duplicate field key "${field.key}"`);
      } else {
        seenFieldKeys.add(field.key);
      }
      if (typeof field.label !== 'string' || !field.label.trim()) {
        errors.push(`${fLabel}.label must be a non-empty string`);
      }
      if (typeof field.type !== 'string' || !VALID_FIELD_TYPES.has(field.type)) {
        errors.push(`${fLabel}.type must be one of boolean, select, number, string, color`);
        continue;
      }

      switch (field.type) {
        case 'boolean':
          if (typeof field.default !== 'boolean') {
            errors.push(`${fLabel}.default must be a boolean`);
          }
          break;
        case 'string':
        case 'color':
          if (typeof field.default !== 'string') {
            errors.push(`${fLabel}.default must be a string`);
          }
          break;
        case 'number': {
          if (typeof field.default !== 'number' || !Number.isFinite(field.default)) {
            errors.push(`${fLabel}.default must be a finite number`);
          }
          const hasMin = field.min !== undefined;
          const hasMax = field.max !== undefined;
          if (hasMin && (typeof field.min !== 'number' || !Number.isFinite(field.min))) {
            errors.push(`${fLabel}.min must be a finite number`);
          }
          if (hasMax && (typeof field.max !== 'number' || !Number.isFinite(field.max))) {
            errors.push(`${fLabel}.max must be a finite number`);
          }
          if (
            typeof field.min === 'number' &&
            typeof field.max === 'number' &&
            field.min > field.max
          ) {
            errors.push(`${fLabel}.min (${field.min}) must be <= max (${field.max})`);
          }
          if (
            field.step !== undefined &&
            (typeof field.step !== 'number' || !Number.isFinite(field.step) || field.step <= 0)
          ) {
            errors.push(`${fLabel}.step must be a positive finite number`);
          }
          if (typeof field.default === 'number' && Number.isFinite(field.default)) {
            if (typeof field.min === 'number' && field.default < field.min) {
              errors.push(`${fLabel}.default (${field.default}) is below min (${field.min})`);
            }
            if (typeof field.max === 'number' && field.default > field.max) {
              errors.push(`${fLabel}.default (${field.default}) exceeds max (${field.max})`);
            }
          }
          break;
        }
        case 'select': {
          if (!Array.isArray(field.options) || field.options.length === 0) {
            errors.push(`${fLabel}.options must be a non-empty array`);
          } else {
            const values = new Set<string>();
            for (let oi = 0; oi < field.options.length; oi++) {
              const opt = field.options[oi] as Record<string, unknown> | undefined;
              if (!opt || typeof opt !== 'object' || typeof opt.value !== 'string') {
                errors.push(`${fLabel}.options[${oi}].value must be a string`);
              } else {
                values.add(opt.value);
              }
              if (!opt || typeof opt.label !== 'string' || !opt.label.trim()) {
                errors.push(`${fLabel}.options[${oi}].label must be a non-empty string`);
              }
            }
            if (typeof field.default !== 'string' || !values.has(field.default)) {
              errors.push(`${fLabel}.default must match one of the declared select option values`);
            }
          }
          break;
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}
