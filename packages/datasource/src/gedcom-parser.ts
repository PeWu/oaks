import type { GedcomRecord } from '@oaksjs/plugin/types';

// Every non-empty GEDCOM file must start with a level-0 record (e.g. `0 HEAD`).
const FIRST_LINE_RE = /^\s*0 (?:@[^@]+@ )?[A-Za-z_][A-Za-z0-9_]*(?:\s|$)/;
// Fallback regex matching `parse-gedcom` for unusual/non-standard lines.
const LINE_RE = /(?<![0-9])0*([1-9][0-9]*|0) (@[^@]+@ |)([A-Za-z0-9_]+)( [^\n\r]*|)/;

/**
 * Matches non-ASCII ECMAScript `\s` whitespace code points (CR/LF are already
 * consumed as line delimiters).
 */
function isUnicodeWhitespace(c: number): boolean {
  return (
    c === 0x00a0 ||
    c === 0xfeff ||
    (c >= 0x2000 && c <= 0x200a) ||
    c === 0x1680 ||
    c === 0x2028 ||
    c === 0x2029 ||
    c === 0x202f ||
    c === 0x205f ||
    c === 0x3000
  );
}

function isTagChar(c: number): boolean {
  return (
    (c >= 65 && c <= 90) || // A-Z
    (c >= 97 && c <= 122) || // a-z
    (c >= 48 && c <= 57) || // 0-9
    c === 95 // _
  );
}

/**
 * Interns the most common 3- and 4-character ASCII GEDCOM tags without
 * allocating a sliced substring for each line.
 *
 * Packs ASCII bytes big-endian into a 32-bit int so V8 compiles the `switch`
 * to a jump table. Because `isTagChar` restricts inputs to `<= 0x7A`, the
 * high bit is always 0 and left-shifting never sign-extends.
 */
function internTag(src: string, start: number, end: number): string {
  const len = end - start;
  if (len === 4) {
    const key =
      (src.charCodeAt(start) << 24) |
      (src.charCodeAt(start + 1) << 16) |
      (src.charCodeAt(start + 2) << 8) |
      src.charCodeAt(start + 3);
    switch (key) {
      case 0x494e4449:
        return 'INDI';
      case 0x4e414d45:
        return 'NAME';
      case 0x42495254:
        return 'BIRT';
      case 0x44454154:
        return 'DEAT';
      case 0x44415445:
        return 'DATE';
      case 0x504c4143:
        return 'PLAC';
      case 0x46414d43:
        return 'FAMC';
      case 0x46414d53:
        return 'FAMS';
      case 0x48555342:
        return 'HUSB';
      case 0x57494645:
        return 'WIFE';
      case 0x4348494c:
        return 'CHIL';
      case 0x4d415252:
        return 'MARR';
      case 0x534f5552:
        return 'SOUR';
      case 0x4e4f5445:
        return 'NOTE';
      case 0x4f424a45:
        return 'OBJE';
      case 0x46494c45:
        return 'FILE';
      case 0x434f4e43:
        return 'CONC';
      case 0x434f4e54:
        return 'CONT';
      case 0x5449544c:
        return 'TITL';
      case 0x464f524d:
        return 'FORM';
      case 0x50414745:
        return 'PAGE';
      case 0x44415441:
        return 'DATA';
      case 0x54455854:
        return 'TEXT';
      case 0x51554159:
        return 'QUAY';
      case 0x54595045:
        return 'TYPE';
      case 0x4749564e:
        return 'GIVN';
      case 0x5355524e:
        return 'SURN';
      case 0x4e504658:
        return 'NPFX';
      case 0x4e534658:
        return 'NSFX';
      case 0x53504658:
        return 'SPFX';
      case 0x4e49434b:
        return 'NICK';
      case 0x4348414e:
        return 'CHAN';
      case 0x54494d45:
        return 'TIME';
      case 0x48454144:
        return 'HEAD';
      case 0x54524c52:
        return 'TRLR';
      case 0x43484152:
        return 'CHAR';
      case 0x56455253:
        return 'VERS';
      case 0x434f5250:
        return 'CORP';
      case 0x5355424d:
        return 'SUBM';
      case 0x5245504f:
        return 'REPO';
      case 0x4f434355:
        return 'OCCU';
      case 0x52455349:
        return 'RESI';
      case 0x42555249:
        return 'BURI';
      case 0x4241504d:
        return 'BAPM';
      case 0x4556454e:
        return 'EVEN';
      case 0x46414354:
        return 'FACT';
      case 0x45445543:
        return 'EDUC';
      case 0x52454c49:
        return 'RELI';
      case 0x4e415449:
        return 'NATI';
      case 0x44534352:
        return 'DSCR';
      case 0x49444e4f:
        return 'IDNO';
      case 0x41555448:
        return 'AUTH';
      case 0x5055424c:
        return 'PUBL';
      case 0x41424252:
        return 'ABBR';
      case 0x4c415449:
        return 'LATI';
      case 0x4c4f4e47:
        return 'LONG';
      case 0x47454443:
        return 'GEDC';
      case 0x5f554944:
        return '_UID';
    }
  } else if (len === 3) {
    const key =
      (src.charCodeAt(start) << 16) | (src.charCodeAt(start + 1) << 8) | src.charCodeAt(start + 2);
    switch (key) {
      case 0x46414d:
        return 'FAM';
      case 0x534558:
        return 'SEX';
      case 0x575757:
        return 'WWW';
      case 0x4d4150:
        return 'MAP';
      case 0x434852:
        return 'CHR';
      case 0x444956:
        return 'DIV';
      case 0x52494e:
        return 'RIN';
    }
  }
  return src.slice(start, end);
}

/**
 * Parses a GEDCOM string into level-0 `GedcomRecord` AST nodes in a single
 * streaming pass without intermediate line arrays or object property deletions.
 * Throws on invalid input whose first non-empty line is not a level-0 record.
 */
export function parseGedcomRecords(gedcomText: string): GedcomRecord[] {
  const len = gedcomText.length;
  // Skip leading UTF-8 BOM in place without copying the input string
  let pos = len > 0 && gedcomText.charCodeAt(0) === 0xfeff ? 1 : 0;

  // Track next CR and LF positions to scan LF, CRLF, CR, and mixed line endings
  // via SIMD `indexOf` without allocating a `.replace()` copy or `.split()` array
  let nextCr = gedcomText.indexOf('\r', pos);
  let nextNl = gedcomText.indexOf('\n', pos);

  const records: GedcomRecord[] = [];
  // Active ancestor path with strictly increasing `.level` values (`stack[0..stackLen-1]`).
  // Avoids attaching/deleting temporary `.up` pointers that force V8 dictionary mode.
  const stack: GedcomRecord[] = [];
  let stackLen = 0;
  let sawNonEmptyLine = false;

  while (pos < len) {
    let lineEnd: number;
    let nextPos: number;

    if (nextCr !== -1 && (nextNl === -1 || nextCr < nextNl)) {
      lineEnd = nextCr;
      if (nextCr + 1 === nextNl) {
        // CRLF pair: advance past both characters
        nextPos = nextNl + 1;
        nextNl = gedcomText.indexOf('\n', nextPos);
      } else {
        // Standalone CR
        nextPos = nextCr + 1;
      }
      nextCr = gedcomText.indexOf('\r', nextPos);
    } else if (nextNl !== -1) {
      // Standalone LF
      lineEnd = nextNl;
      nextPos = nextNl + 1;
      nextNl = gedcomText.indexOf('\n', nextPos);
    } else {
      lineEnd = len;
      nextPos = len;
    }

    const lineStart = pos;
    pos = nextPos;

    // Skip leading horizontal whitespace (' ', '\t', '\v', '\f', or Unicode \s)
    let i = lineStart;
    while (i < lineEnd) {
      const c = gedcomText.charCodeAt(i);
      if (c === 32 || c === 9 || c === 11 || c === 12) {
        i++;
      } else if (c >= 128 && isUnicodeWhitespace(c)) {
        i++;
      } else {
        break;
      }
    }
    if (i === lineEnd) continue; // blank line

    if (!sawNonEmptyLine) {
      sawNonEmptyLine = true;
      if (!FIRST_LINE_RE.test(gedcomText.slice(lineStart, lineEnd))) {
        throw new Error('Invalid GEDCOM: expected level-0 record such as "0 HEAD"');
      }
    }

    // Fast path for standard GEDCOM lines: `<level> [@ptr@ ]<TAG>[ <data>]`.
    // Any non-standard syntax resets `level = -1` to fall back to `LINE_RE`.
    let level = -1;
    let pointer = '';
    let tag = '';
    let data = '';

    const c0 = gedcomText.charCodeAt(i);
    if (c0 === 48) {
      // '0' (no leading zeros allowed on multi-digit levels)
      level = 0;
      i++;
    } else if (c0 >= 49 && c0 <= 57) {
      // '1'..'9' followed by any number of digits
      level = c0 - 48;
      i++;
      while (i < lineEnd) {
        const d = gedcomText.charCodeAt(i);
        if (d >= 48 && d <= 57) {
          level = level * 10 + (d - 48);
          i++;
        } else {
          break;
        }
      }
    }

    if (level !== -1 && i < lineEnd && gedcomText.charCodeAt(i) === 32) {
      i++; // single delimiter space after level

      // Optional `@pointer@` (64 = '@') followed by space
      if (i < lineEnd && gedcomText.charCodeAt(i) === 64) {
        const closeAt = gedcomText.indexOf('@', i + 1);
        if (closeAt > i + 1 && closeAt + 1 < lineEnd && gedcomText.charCodeAt(closeAt + 1) === 32) {
          pointer = gedcomText.slice(i, closeAt + 1);
          i = closeAt + 2;
        } else {
          level = -1;
        }
      }

      if (level !== -1) {
        const tagStart = i;
        while (i < lineEnd && isTagChar(gedcomText.charCodeAt(i))) {
          i++;
        }
        if (i > tagStart) {
          if (i === lineEnd) {
            tag = internTag(gedcomText, tagStart, i);
          } else if (gedcomText.charCodeAt(i) === 32) {
            tag = internTag(gedcomText, tagStart, i);
            i++; // skip single delimiter space
            // GEDCOM 5.5.1 CONC/CONT lines preserve any leading spaces beyond the single delimiter
            if (tag !== 'CONC' && tag !== 'CONT') {
              // Match `parse-gedcom`'s `match[4].trimLeft()` semantics for other tags
              while (i < lineEnd) {
                const c = gedcomText.charCodeAt(i);
                if (c === 32 || c === 9 || c === 11 || c === 12) {
                  i++;
                } else if (c >= 128 && isUnicodeWhitespace(c)) {
                  i++;
                } else {
                  break;
                }
              }
            }
            if (i < lineEnd) {
              data = gedcomText.slice(i, lineEnd);
            }
          } else {
            // Non-space character directly after tag -> fall back to regex
            level = -1;
          }
        } else {
          level = -1;
        }
      }
    } else {
      level = -1;
    }

    if (level === -1) {
      const m = LINE_RE.exec(gedcomText.slice(lineStart, lineEnd));
      if (!m) continue;
      level = parseInt(m[1]!, 10);
      pointer = m[2]!.trim();
      tag = m[3]!.trim();
      data =
        tag === 'CONC' || tag === 'CONT'
          ? m[4]!.startsWith(' ')
            ? m[4]!.slice(1)
            : m[4]!
          : m[4]!.trimStart();
    }

    // Keep monomorphic property shape on every node (no later `delete` mutations)
    const node: GedcomRecord = { level, pointer, tag, data, tree: [] };

    if (level === 0) {
      records.push(node);
      stack[0] = node;
      stackLen = 1;
    } else {
      // Unwind ancestors until the top of the stack has a strictly lower level;
      // this also handles non-contiguous level jumps (e.g. 0 -> 2 -> 1).
      while (stackLen > 0 && stack[stackLen - 1]!.level >= level) {
        stackLen--;
      }
      if (stackLen === 0) {
        records.push(node);
      } else {
        stack[stackLen - 1]!.tree.push(node);
      }
      stack[stackLen] = node;
      stackLen++;
    }
  }

  if (sawNonEmptyLine && records.length === 0) {
    throw new Error('Invalid GEDCOM: parser produced no records');
  }

  return records;
}
