import type { GedcomData, GedcomRecord } from '@oaksjs/plugin/types';

function findTag(tree: readonly GedcomRecord[] | undefined, tag: string): GedcomRecord | undefined {
  if (!tree) return undefined;
  for (let i = 0; i < tree.length; i++) {
    if (tree[i]!.tag === tag) return tree[i]!;
  }
  return undefined;
}

/**
 * Returns `true` if a raw GEDCOM version string (e.g. `'7.0'`, `'7.0.14'`)
 * represents GEDCOM 7.0 or newer.
 */
export function isGedcom7Version(raw: string | undefined): boolean {
  if (!raw) return false;
  const major = parseInt(raw.trim(), 10);
  return !Number.isNaN(major) && major >= 7;
}

/**
 * Extracts the raw GEDCOM version string from `GedcomData.gedcomVersion` or
 * from `HEAD -> GEDC -> VERS` in a `GedcomRecord` / `GedcomRecord[]`.
 */
export function getGedcomVersion(
  input: GedcomRecord | readonly GedcomRecord[] | GedcomData | undefined,
): string | undefined {
  if (!input) return undefined;
  if (!Array.isArray(input) && 'records' in input) {
    if (input.gedcomVersion !== undefined) {
      return input.gedcomVersion.trim() || undefined;
    }
    return getGedcomVersion(input.records);
  }
  const head = Array.isArray(input) ? findTag(input, 'HEAD') : (input as GedcomRecord);
  if (!head || head.tag !== 'HEAD') return undefined;
  const gedc = findTag(head.tree, 'GEDC');
  const vers = findTag(gedc?.tree, 'VERS');
  return vers?.data?.trim() || undefined;
}

/**
 * Returns `true` if the GEDCOM version declared in `GedcomData.gedcomVersion`
 * or `HEAD -> GEDC -> VERS` is 7.0 or newer. Defaults to `false` (GEDCOM 5.5.1
 * rules) when version metadata is absent.
 */
export function isGedcom7(
  input: GedcomRecord | readonly GedcomRecord[] | GedcomData | undefined,
): boolean {
  return isGedcom7Version(getGedcomVersion(input));
}

/**
 * Decodes GEDCOM `@` escape sequences in a single line's value.
 *
 * - GEDCOM 5.5.1 and earlier (`gedcom7 = false`): every literal `@` is
 *   escaped as `@@`.
 * - GEDCOM 7.0+ (`gedcom7 = true`): only a leading `@` at the start of a
 *   line value is escaped as `@@`; mid-line `@` and `@@` are literal.
 */
export function unescapeGedcomText(text: string, gedcom7 = false): string {
  if (gedcom7) {
    return text.length >= 2 && text.charCodeAt(0) === 64 && text.charCodeAt(1) === 64
      ? text.slice(1)
      : text;
  }
  return text.indexOf('@@') === -1 ? text : text.replace(/@@/g, '@');
}

const URI_SCHEME_RE = /^[a-z][a-z\d+.-]*:/i;
const HTTP_PREFIX_RE = /^https?:\/\//i;

function trimmedRecordValue(entry: GedcomRecord | undefined, gedcom7: boolean): string {
  if (!entry) return '';
  const tree = entry.tree;
  if (!tree || tree.length === 0) {
    return unescapeGedcomText(entry.data ?? '', gedcom7).trim();
  }
  let text = unescapeGedcomText(entry.data ?? '', gedcom7);
  for (let i = 0; i < tree.length; i++) {
    const child = tree[i]!;
    if (child.tag === 'CONC') text += unescapeGedcomText(child.data ?? '', gedcom7);
    else if (child.tag === 'CONT') text += `\n${unescapeGedcomText(child.data ?? '', gedcom7)}`;
  }
  return text.trim();
}

/** Resolved representation of a GEDCOM `EXID` structure. */
export interface ResolvedExid {
  /** Full URI when `TYPE` has a URI scheme (`type + id`), otherwise the bare identifier. */
  value: string;
  /** `true` when `value` parses as an `http:` or `https:` URL (eligible for `externalLinks`). */
  isHttpUrl: boolean;
}

/**
 * Resolves a GEDCOM `EXID` entry into its display value and whether it is a valid
 * `http:` / `https:` URL. GEDCOM 7 recommends choosing the `TYPE` URI so appending
 * the identifier yields the record URI (e.g. `https://www.wikitree.com/wiki/` +
 * `Sklodowska-2`). Returns `null` when the identifier is empty.
 */
export function resolveGedcomExid(entry: GedcomRecord, gedcom7 = false): ResolvedExid | null {
  const id = trimmedRecordValue(entry, gedcom7);
  if (!id) return null;
  const type = trimmedRecordValue(findTag(entry.tree, 'TYPE'), gedcom7);
  const value = type && URI_SCHEME_RE.test(type) ? type + id : id;
  let isHttpUrl = false;
  if (HTTP_PREFIX_RE.test(value)) {
    try {
      const parsed = new URL(value);
      isHttpUrl = parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      isHttpUrl = false;
    }
  }
  return { value, isHttpUrl };
}
