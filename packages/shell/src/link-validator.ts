import type { OpenPersonLinkResult } from '@oaksjs/plugin/types';
import type { DataSource } from './datasource-interface.js';

/** Return true after dispatch (including noopener); false or a legacy null result signals refusal. */
export type WindowOpener = (url: string) => unknown;

/** Extended `OpenPersonLinkResult` including the normalized URL when validation succeeds. */
export interface LinkValidationOutcome extends OpenPersonLinkResult {
  normalizedUrl?: string;
}

function normalizeHttpUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

function defaultWindowOpener(href: string): unknown {
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const a = document.createElement('a');
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.style.display = 'none';
    (document.body ?? document.documentElement)?.appendChild(a);
    try {
      a.click();
    } finally {
      a.remove();
    }
    return true;
  }
  if (typeof window !== 'undefined' && typeof window.open === 'function') {
    window.open(href, '_blank', 'noopener,noreferrer');
    return true;
  }
  return false;
}

/**
 * Validates that `url` is an `http:` or `https:` URL whose normalized `URL.href`
 * matches either `dataSource.getPersonUrl(personId)` or one of
 * `dataSource.getPersonWebLinks(personId)`. Opens it safely with
 * `noopener,noreferrer` and reports `popup_blocked` only for explicit refusal.
 */
export async function validateAndOpenPersonLink(
  dataSource: DataSource,
  personId: string,
  url: string,
  opener?: WindowOpener,
  signal?: AbortSignal,
): Promise<LinkValidationOutcome> {
  const requestedHref = normalizeHttpUrl(url);
  if (!requestedHref) {
    return { opened: false, reason: 'rejected' };
  }

  const allowed = new Set<string>();
  const primary = await dataSource.getPersonUrl(personId);
  if (signal?.aborted) return { opened: false, reason: 'rejected' };
  if (primary) {
    const norm = normalizeHttpUrl(primary);
    if (norm) allowed.add(norm);
  }
  const extra = await dataSource.getPersonWebLinks(personId);
  for (const link of extra) {
    const norm = normalizeHttpUrl(link);
    if (norm) allowed.add(norm);
  }

  if (signal?.aborted || !allowed.has(requestedHref)) {
    return { opened: false, reason: 'rejected' };
  }

  const openFn: WindowOpener = opener ?? defaultWindowOpener;

  if (!openFn(requestedHref)) {
    return { opened: false, reason: 'popup_blocked', normalizedUrl: requestedHref };
  }
  return { opened: true, normalizedUrl: requestedHref };
}
