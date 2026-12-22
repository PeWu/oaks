import type { SimpleDate, SimpleDateParts, SimpleDateQualifier } from '@oaksjs/plugin/types';

const MONTHS = new Map<string, number>([
  ['jan', 1],
  ['feb', 2],
  ['mar', 3],
  ['apr', 4],
  ['may', 5],
  ['jun', 6],
  ['jul', 7],
  ['aug', 8],
  ['sep', 9],
  ['oct', 10],
  ['nov', 11],
  ['dec', 12],
]);

function hasWrappingParens(text: string): boolean {
  if (!text.startsWith('(') || !text.endsWith(')')) return false;
  let depth = 0;
  for (let i = 0; i < text.length - 1; i++) {
    const ch = text[i];
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return false;
    }
  }
  return depth === 1;
}

function parseSingleParts(rawTokens: string[]): {
  parts?: SimpleDateParts;
  qualifier?: SimpleDateQualifier;
} {
  let tokens = rawTokens.filter(Boolean);
  if (tokens.length === 0) return {};

  const joined = tokens.join(' ');
  if (hasWrappingParens(joined)) {
    const inner = joined.slice(1, -1).trim();
    if (!inner) return {};
    tokens = inner.split(/\s+/).filter(Boolean);
  }

  let qualifier: SimpleDateQualifier | undefined;
  const firstLower = tokens[0]!.toLowerCase().replace(/\.$/, '');
  if (
    firstLower === 'abt' ||
    firstLower === 'about' ||
    firstLower === 'circa' ||
    firstLower === 'ca'
  ) {
    qualifier = 'about';
    tokens = tokens.slice(1);
  } else if (firstLower === 'cal' || firstLower === 'calculated') {
    qualifier = 'calculated';
    tokens = tokens.slice(1);
  } else if (firstLower === 'est' || firstLower === 'estimated') {
    qualifier = 'estimated';
    tokens = tokens.slice(1);
  }

  // ISO-style single token e.g. 1901-05-12 or 1901-05-00 (WikiTree)
  if (tokens.length === 1 && /^\d{4}-\d{2}-\d{2}$/.test(tokens[0]!)) {
    const [yStr, mStr, dStr] = tokens[0]!.split('-');
    const year = Number(yStr);
    const month = Number(mStr);
    const day = Number(dStr);
    if (year === 0) return {};
    const parts: SimpleDateParts = { year };
    if (month >= 1 && month <= 12) parts.month = month;
    if (day >= 1 && day <= 31 && parts.month !== undefined) parts.day = day;
    return { parts, qualifier };
  }

  const parts: SimpleDateParts = {};

  if (tokens.length > 0 && /^\d{1,4}$/.test(tokens[tokens.length - 1]!)) {
    const year = Number(tokens[tokens.length - 1]!);
    if (year > 0) {
      parts.year = year;
      tokens = tokens.slice(0, -1);
    }
  }

  if (tokens.length > 0) {
    const monthNum = MONTHS.get(tokens[tokens.length - 1]!.toLowerCase().replace(/\.$/, ''));
    if (monthNum !== undefined) {
      parts.month = monthNum;
      tokens = tokens.slice(0, -1);
    }
  }

  if (parts.month !== undefined && tokens.length > 0 && /^\d\d?$/.test(tokens[0]!)) {
    const day = Number(tokens[0]!);
    if (day >= 1 && day <= 31) {
      parts.day = day;
      tokens = tokens.slice(1);
    }
  }

  if (tokens.length > 0) {
    return {};
  }
  if (parts.year === undefined && parts.month === undefined && parts.day === undefined) {
    return {};
  }
  return { parts, qualifier };
}

function hasAnyPart(parts: SimpleDateParts | undefined): parts is SimpleDateParts {
  return (
    parts !== undefined &&
    (parts.year !== undefined || parts.month !== undefined || parts.day !== undefined)
  );
}

/** Parses 1..`maxDigits` ASCII digits in `s[start..end)` without slicing, or returns `-1`. */
function parseUnsignedInt(s: string, start: number, end: number, maxDigits: number): number {
  const count = end - start;
  if (count <= 0 || count > maxDigits) return -1;
  let val = 0;
  for (let i = start; i < end; i++) {
    const d = s.charCodeAt(i) - 48; // '0'
    if (d < 0 || d > 9) return -1;
    val = val * 10 + d;
  }
  return val;
}

/**
 * Matches a 3-letter ASCII month abbreviation (case-insensitive) in `s[start..end)`
 * by folding A-Z to a-z via `| 32` and packing all 3 bytes into a 24-bit switch key.
 */
function parseMonth3(s: string, start: number, end: number): number {
  if (end - start !== 3) return 0;
  const c0 = s.charCodeAt(start);
  const c1 = s.charCodeAt(start + 1);
  const c2 = s.charCodeAt(start + 2);
  // Guard prevents non-ASCII chars from overflowing into adjacent packed byte lanes
  if (c0 > 122 || c1 > 122 || c2 > 122) return 0;
  const key = ((c0 | 32) << 16) | ((c1 | 32) << 8) | (c2 | 32);
  switch (key) {
    case 0x6a616e:
      return 1; // jan
    case 0x666562:
      return 2; // feb
    case 0x6d6172:
      return 3; // mar
    case 0x617072:
      return 4; // apr
    case 0x6d6179:
      return 5; // may
    case 0x6a756e:
      return 6; // jun
    case 0x6a756c:
      return 7; // jul
    case 0x617567:
      return 8; // aug
    case 0x736570:
      return 9; // sep
    case 0x6f6374:
      return 10; // oct
    case 0x6e6f76:
      return 11; // nov
    case 0x646563:
      return 12; // dec
    default:
      return 0;
  }
}

/**
 * Matches single-date 3-letter GEDCOM qualifiers (`ABT`, `CAL`, `EST`, `BEF`, `AFT`).
 * Range keywords (`BET`, `FROM`, `TO`) intentionally return `undefined` so they fall
 * through to the full range parser.
 */
function parseQualifier3(s: string, start: number, end: number): SimpleDateQualifier | undefined {
  if (end - start !== 3) return undefined;
  const c0 = s.charCodeAt(start);
  const c1 = s.charCodeAt(start + 1);
  const c2 = s.charCodeAt(start + 2);
  if (c0 > 122 || c1 > 122 || c2 > 122) return undefined;
  const key = ((c0 | 32) << 16) | ((c1 | 32) << 8) | (c2 | 32);
  switch (key) {
    case 0x616274:
      return 'about'; // abt
    case 0x63616c:
      return 'calculated'; // cal
    case 0x657374:
      return 'estimated'; // est
    case 0x626566:
      return 'before'; // bef
    case 0x616674:
      return 'after'; // aft
    default:
      return undefined;
  }
}

function isAsciiWs(c: number): boolean {
  // ' ', '\t', '\n', '\r', '\v', '\f'
  return c === 32 || c === 9 || c === 10 || c === 13 || c === 11 || c === 12;
}

/**
 * Allocation-free fast path for common ASCII GEDCOM dates
 * (e.g. `14 MAY 1892`, `JAN 1900`, `1850`, `ABT 1850`, `BEF 12 MAR 1910`)
 * and WikiTree ISO dates (`1852-03-14`, `1852-06-00`).
 *
 * Return contract:
 * - `SimpleDate`: parsed date
 * - `undefined`: empty input or zero-year ISO date (`0000-MM-DD`)
 * - `null`: unhandled syntax (ranges, calendar escapes, parens, Unicode whitespace) — fall back to full parser
 */
function parseGedcomDateFast(raw: string): SimpleDate | undefined | null {
  const len = raw.length;

  // Fast path 1: ISO `YYYY-MM-DD` (45 = '-', e.g. WikiTree "1852-03-14" or "1852-06-00")
  if (len === 10 && raw.charCodeAt(4) === 45 && raw.charCodeAt(7) === 45) {
    const year = parseUnsignedInt(raw, 0, 4, 4);
    const month = parseUnsignedInt(raw, 5, 7, 2);
    const day = parseUnsignedInt(raw, 8, 10, 2);
    if (year >= 0 && month >= 0 && day >= 0) {
      if (year === 0) return undefined;
      const out: SimpleDate = { qualifier: 'exact', year, raw };
      if (month >= 1 && month <= 12) {
        out.month = month;
        if (day >= 1 && day <= 31) {
          out.day = day;
        }
      }
      return out;
    }
  }

  // Fast path 2: plain ASCII tokens without @calendar@ escapes or (...) phrases
  if (raw.indexOf('@') !== -1 || raw.indexOf('(') !== -1) {
    return null;
  }

  // Scan up to 4 ASCII token slices into scalar locals (avoiding `split()` array allocation).
  // Any non-ASCII char (>= 128) bails out so Unicode whitespace matches `/\s+/` in the full parser.
  let s0 = 0;
  let e0 = 0;
  let s1 = 0;
  let e1 = 0;
  let s2 = 0;
  let e2 = 0;
  let s3 = 0;
  let e3 = 0;
  let count = 0;
  let i = 0;

  while (i < len) {
    while (i < len) {
      const c = raw.charCodeAt(i);
      if (c >= 128) return null;
      if (!isAsciiWs(c)) break;
      i++;
    }
    if (i >= len) break;
    const tStart = i;
    while (i < len) {
      const c = raw.charCodeAt(i);
      if (c >= 128) return null;
      if (isAsciiWs(c)) break;
      i++;
    }
    if (count === 0) {
      s0 = tStart;
      e0 = i;
    } else if (count === 1) {
      s1 = tStart;
      e1 = i;
    } else if (count === 2) {
      s2 = tStart;
      e2 = i;
    } else if (count === 3) {
      s3 = tStart;
      e3 = i;
    } else {
      return null;
    }
    count++;
  }

  if (count === 0) return undefined;

  let qualifier: SimpleDateQualifier = 'exact';
  let rs0 = s0;
  let re0 = e0;
  let rs1 = s1;
  let re1 = e1;
  let rs2 = s2;
  let re2 = e2;
  let rem = count;

  // Strip an optional leading 3-letter qualifier, leaving 1..3 date tokens
  if (count >= 2) {
    const q = parseQualifier3(raw, s0, e0);
    if (q !== undefined) {
      qualifier = q;
      rs0 = s1;
      re0 = e1;
      rs1 = s2;
      re1 = e2;
      rs2 = s3;
      re2 = e3;
      rem = count - 1;
    } else if (count === 4) {
      // 4 tokens without a recognized 3-letter qualifier (e.g. "BET 1820 AND 1825")
      return null;
    }
  }

  // rem === 1: "<year>" or "<month>"
  if (rem === 1) {
    const year = parseUnsignedInt(raw, rs0, re0, 4);
    if (year > 0) return { qualifier, year, raw };
    const month = parseMonth3(raw, rs0, re0);
    if (month > 0) return { qualifier, month, raw };
    return null;
  }

  // rem === 2: "<month> <year>" or "<day> <month>"
  if (rem === 2) {
    const month0 = parseMonth3(raw, rs0, re0);
    if (month0 > 0) {
      const year = parseUnsignedInt(raw, rs1, re1, 4);
      if (year > 0) return { qualifier, year, month: month0, raw };
      return null;
    }
    const day = parseUnsignedInt(raw, rs0, re0, 2);
    if (day >= 1 && day <= 31) {
      const month1 = parseMonth3(raw, rs1, re1);
      if (month1 > 0) return { qualifier, month: month1, day, raw };
    }
    return null;
  }

  // rem === 3: "<day> <month> <year>"
  const day = parseUnsignedInt(raw, rs0, re0, 2);
  if (day >= 1 && day <= 31) {
    const month = parseMonth3(raw, rs1, re1);
    if (month > 0) {
      const year = parseUnsignedInt(raw, rs2, re2, 4);
      if (year > 0) return { qualifier, year, month, day, raw };
    }
  }
  return null;
}

/**
 * Parses GEDCOM date strings (and WikiTree ISO dates like `1845-06-00`) into
 * OAKS v1 `SimpleDate` objects.
 */
export function parseGedcomDateToSimple(rawInput: string | undefined): SimpleDate | undefined {
  if (!rawInput) return undefined;
  const raw = rawInput.trim();
  if (!raw || raw === '0000-00-00') return undefined;

  const fast = parseGedcomDateFast(raw);
  if (fast !== null) return fast;

  // Strip GEDCOM calendar escape prefixes like `@#DJULIAN@`
  const cleaned = raw.replace(/@#?[^@]*@/g, '').trim();
  if (!cleaned) return { raw };

  // Handle ISO date directly (e.g. WikiTree "1852-03-14" or "1852-00-00")
  if (/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) {
    const single = parseSingleParts([cleaned]);
    if (hasAnyPart(single.parts)) {
      return {
        qualifier: 'exact',
        ...single.parts,
        raw,
      };
    }
    return undefined;
  }

  const tokens = cleaned.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return undefined;

  const firstLower = tokens[0]!.toLowerCase().replace(/\.$/, '');

  // BET ... AND ...
  if (firstLower === 'bet' || firstLower === 'between') {
    const andIdx = tokens.findIndex((t) => t.toLowerCase() === 'and');
    if (andIdx !== -1) {
      const start = parseSingleParts(tokens.slice(1, andIdx));
      const end = parseSingleParts(tokens.slice(andIdx + 1));
      if (hasAnyPart(start.parts) || hasAnyPart(end.parts)) {
        return {
          qualifier: 'between',
          ...(start.parts ?? {}),
          ...(hasAnyPart(end.parts) ? { end: end.parts } : {}),
          raw,
        };
      }
      return { raw };
    }
    const fallback = parseSingleParts(tokens.slice(1));
    if (hasAnyPart(fallback.parts)) {
      return { qualifier: 'between', ...fallback.parts, raw };
    }
    return { raw };
  }

  // FROM ... TO ...
  if (firstLower === 'from') {
    const toIdx = tokens.findIndex((t) => t.toLowerCase() === 'to');
    if (toIdx !== -1) {
      const start = parseSingleParts(tokens.slice(1, toIdx));
      const end = parseSingleParts(tokens.slice(toIdx + 1));
      if (hasAnyPart(start.parts) || hasAnyPart(end.parts)) {
        return {
          qualifier: 'from_to',
          ...(start.parts ?? {}),
          ...(hasAnyPart(end.parts) ? { end: end.parts } : {}),
          raw,
        };
      }
      return { raw };
    }
    const startOnly = parseSingleParts(tokens.slice(1));
    if (hasAnyPart(startOnly.parts)) {
      return { qualifier: 'from_to', ...startOnly.parts, raw };
    }
    return { raw };
  }

  // TO ...
  if (firstLower === 'to') {
    const endOnly = parseSingleParts(tokens.slice(1));
    if (hasAnyPart(endOnly.parts)) {
      return { qualifier: 'from_to', end: endOnly.parts, raw };
    }
    return { raw };
  }

  // BEF / BEFORE / AFT / AFTER
  if (firstLower === 'bef' || firstLower === 'before') {
    const parsed = parseSingleParts(tokens.slice(1));
    if (hasAnyPart(parsed.parts)) {
      return { qualifier: 'before', ...parsed.parts, raw };
    }
    return { raw };
  }
  if (firstLower === 'aft' || firstLower === 'after') {
    const parsed = parseSingleParts(tokens.slice(1));
    if (hasAnyPart(parsed.parts)) {
      return { qualifier: 'after', ...parsed.parts, raw };
    }
    return { raw };
  }

  // Single date (optional ABT / CAL / EST)
  const single = parseSingleParts(tokens);
  if (hasAnyPart(single.parts)) {
    return {
      qualifier: single.qualifier ?? 'exact',
      ...single.parts,
      raw,
    };
  }

  return { raw };
}
