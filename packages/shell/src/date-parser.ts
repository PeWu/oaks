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

/**
 * Parses GEDCOM date strings (and WikiTree ISO dates like `1845-06-00`) into
 * OAKS v1 `SimpleDate` objects.
 */
export function parseGedcomDateToSimple(rawInput: string | undefined): SimpleDate | undefined {
  if (!rawInput) return undefined;
  const raw = rawInput.trim();
  if (!raw || raw === '0000-00-00') return undefined;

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
      return { qualifier: 'after', ...startOnly.parts, raw };
    }
    return { raw };
  }

  // TO ...
  if (firstLower === 'to') {
    const endOnly = parseSingleParts(tokens.slice(1));
    if (hasAnyPart(endOnly.parts)) {
      return { qualifier: 'before', ...endOnly.parts, raw };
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
