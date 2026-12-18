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
