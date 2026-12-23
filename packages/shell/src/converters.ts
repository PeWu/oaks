import type {
  DataFormat,
  ExternalLink,
  FormatPayload,
  GedcomData,
  GedcomRecord,
  HubAttribute,
  HubCitation,
  HubData,
  HubEvent,
  HubFamily,
  HubMedia,
  HubName,
  HubNote,
  HubPerson,
  HubPlace,
  HubSource,
  Sex,
  SimpleData,
  SimpleDate,
  SimpleDateParts,
  SimpleEvent,
  SimpleFamily,
  SimpleIndividual,
  SimpleName,
  SubgraphResponse,
  WikiTreeData,
  WikiTreePerson,
} from '@oaksjs/plugin/types';
import { parseGedcomDateToSimple } from './date-parser.js';
import { isGedcom7, resolveGedcomExid, unescapeGedcomText } from './gedcom-text.js';

// ---------------------------------------------------------------------------
// Format Negotiation
// ---------------------------------------------------------------------------

const CONVERTIBLE_FORMATS = new Set<DataFormat>(['simple', 'hub', 'gedcom', 'wikitree']);

/**
 * Negotiates a single `activeFormat` for `(sourceNativeFormat, pluginSupportedFormats)`.
 * Prefers lossless direct passthrough when the plugin natively accepts `sourceNativeFormat`,
 * otherwise iterates the plugin's declared priority order for Hub-and-Spoke conversion.
 */
export function negotiateFormat(
  sourceNativeFormat: DataFormat,
  pluginSupportedFormats: readonly DataFormat[],
): DataFormat | null {
  if (pluginSupportedFormats.includes(sourceNativeFormat)) {
    return sourceNativeFormat;
  }
  if (!CONVERTIBLE_FORMATS.has(sourceNativeFormat)) {
    return null;
  }
  for (const candidate of pluginSupportedFormats) {
    if (CONVERTIBLE_FORMATS.has(candidate)) {
      return candidate;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// GEDCOM AST -> Hub Converter
// ---------------------------------------------------------------------------

/** Strips `@...@` GEDCOM xref delimiters (64 = '@') from a pointer string. */
function pointerToId(raw: string | undefined): string {
  if (!raw) return '';
  const s = raw.trim();
  const len = s.length;
  if (len > 2 && s.charCodeAt(0) === 64 && s.charCodeAt(len - 1) === 64) {
    return s.slice(1, -1);
  }
  return s;
}

/**
 * Allocation-free equivalent of `/^@([^@#][^@]*)@$/`: extracts the ID from a
 * GEDCOM cross-reference pointer while rejecting `@#...` calendar escapes.
 */
function extractPointerRef(raw: string | undefined): string | undefined {
  if (!raw || raw.indexOf('@') === -1) return undefined;
  const s = raw.trim();
  const len = s.length;
  if (
    len > 2 &&
    s.charCodeAt(0) === 64 && // leading '@'
    s.charCodeAt(len - 1) === 64 && // trailing '@'
    s.charCodeAt(1) !== 35 && // not '@#...'
    s.indexOf('@', 1) === len - 1 // no internal '@'
  ) {
    return s.slice(1, -1);
  }
  return undefined;
}

/** Appends a non-empty, non-`VOID` ID if not already present (avoids Set allocation for small arrays). */
function pushUniqueId(arr: string[], id: string): void {
  if (id && id !== 'VOID' && !arr.includes(id)) {
    arr.push(id);
  }
}

function findTag(tree: readonly GedcomRecord[] | undefined, tag: string): GedcomRecord | undefined {
  if (!tree) return undefined;
  for (let i = 0; i < tree.length; i++) {
    if (tree[i]!.tag === tag) return tree[i]!;
  }
  return undefined;
}

/** Joins a record's value with any `CONC` (inline) / `CONT` (newline) continuation children. */
function fullRecordText(entry: GedcomRecord | undefined, gedcom7 = false): string {
  if (!entry) return '';
  const tree = entry.tree;
  if (!tree || tree.length === 0) {
    return unescapeGedcomText(entry.data ?? '', gedcom7);
  }
  let text = unescapeGedcomText(entry.data ?? '', gedcom7);
  for (let i = 0; i < tree.length; i++) {
    const child = tree[i]!;
    if (child.tag === 'CONC') {
      text += unescapeGedcomText(child.data ?? '', gedcom7);
    } else if (child.tag === 'CONT') {
      text += `\n${unescapeGedcomText(child.data ?? '', gedcom7)}`;
    }
  }
  return text;
}

function valueOf(entry: GedcomRecord | undefined, gedcom7 = false): string {
  return fullRecordText(entry, gedcom7).trim();
}

function parseSex(raw: string | undefined): Sex {
  if (!raw) return 'U';
  const s = raw.trim();
  if (s.length === 1) {
    const c = s.charCodeAt(0);
    if (c === 77 || c === 109) return 'M'; // 'M' / 'm'
    if (c === 70 || c === 102) return 'F'; // 'F' / 'f'
    if (c === 88 || c === 120) return 'X'; // 'X' / 'x'
  }
  return 'U';
}

function parseGedcomCoord(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().toUpperCase();
  const match = /^([NSEW])?([+-]?\d+(?:\.\d+)?)$/.exec(trimmed);
  if (!match) return undefined;
  const dir = match[1];
  let num = Number(match[2]);
  if (!Number.isFinite(num)) return undefined;
  if (dir === 'S' || dir === 'W') num = -Math.abs(num);
  return num;
}

function parseGedcomName(entry: GedcomRecord, gedcom7 = false): HubName {
  // Parse `Given /Surname/ Suffix` via `indexOf` (avoids `split('/')` array allocation)
  const raw = fullRecordText(entry, gedcom7).trim();
  const s1 = raw.indexOf('/');
  let slashGiven: string | undefined;
  let slashSurname: string | undefined;
  let slashSuffix: string | undefined;
  if (s1 === -1) {
    slashGiven = raw || undefined;
  } else {
    slashGiven = raw.slice(0, s1).trim() || undefined;
    const s2 = raw.indexOf('/', s1 + 1);
    if (s2 === -1) {
      slashSurname = raw.slice(s1 + 1).trim() || undefined;
    } else {
      slashSurname = raw.slice(s1 + 1, s2).trim() || undefined;
      const s3 = raw.indexOf('/', s2 + 1);
      slashSuffix = (s3 === -1 ? raw.slice(s2 + 1) : raw.slice(s2 + 1, s3)).trim() || undefined;
    }
  }

  // Structured NAME subtags override slash-parsed pieces when present (first-tag-wins)
  let npfxNode: GedcomRecord | undefined;
  let givnNode: GedcomRecord | undefined;
  let nickNode: GedcomRecord | undefined;
  let spfxNode: GedcomRecord | undefined;
  let surnNode: GedcomRecord | undefined;
  let nsfxNode: GedcomRecord | undefined;
  let typeNode: GedcomRecord | undefined;

  const tree = entry.tree;
  for (let i = 0; i < tree.length; i++) {
    const child = tree[i]!;
    switch (child.tag) {
      case 'NPFX':
        if (!npfxNode) npfxNode = child;
        break;
      case 'GIVN':
        if (!givnNode) givnNode = child;
        break;
      case 'NICK':
        if (!nickNode) nickNode = child;
        break;
      case 'SPFX':
        if (!spfxNode) spfxNode = child;
        break;
      case 'SURN':
        if (!surnNode) surnNode = child;
        break;
      case 'NSFX':
        if (!nsfxNode) nsfxNode = child;
        break;
      case 'TYPE':
        if (!typeNode) typeNode = child;
        break;
    }
  }

  const prefix = npfxNode ? valueOf(npfxNode, gedcom7) || undefined : undefined;
  const given = (givnNode ? valueOf(givnNode, gedcom7) : '') || slashGiven;
  const nickname = nickNode ? valueOf(nickNode, gedcom7) || undefined : undefined;
  const spfx = spfxNode ? valueOf(spfxNode, gedcom7) || undefined : undefined;
  const surnTag = (surnNode ? valueOf(surnNode, gedcom7) : '') || slashSurname;
  const surname = spfx && surnTag ? `${spfx} ${surnTag}` : surnTag;
  const suffix = (nsfxNode ? valueOf(nsfxNode, gedcom7) : '') || slashSuffix;
  const type = typeNode ? valueOf(typeNode, gedcom7) || undefined : undefined;

  let full = '';
  if (prefix) full = prefix;
  if (given) full = full ? `${full} ${given}` : given;
  if (surname) full = full ? `${full} ${surname}` : surname;
  if (suffix) full = full ? `${full} ${suffix}` : suffix;
  full = full.trim() || raw.replace(/\//g, '').trim() || 'Unknown';

  return {
    ...(type ? { type } : {}),
    ...(prefix ? { prefix } : {}),
    ...(given ? { given } : {}),
    ...(nickname ? { nickname } : {}),
    ...(surname ? { surname } : {}),
    ...(suffix ? { suffix } : {}),
    full,
  };
}

/**
 * Fixed output-order buckets for individual attribute tags so a single pass over
 * `INDI.tree` preserves canonical attribute grouping without rescanning per tag.
 */
const INDI_ATTR_TAG_INDEX: Record<string, number> = {
  TITL: 0,
  OCCU: 1,
  FACT: 2,
  EDUC: 3,
  RELI: 4,
  NATI: 5,
  DSCR: 6,
  IDNO: 7,
};

// Structural extension keeps the shell compatible with published v1 SDKs without these fields.
type ParentFamilyLink = { familyId: string; pedigree: string };
function pedigreeByFamily(person: HubPerson & { parentFamilyLinks?: ParentFamilyLink[] }) {
  return (
    person.parentFamilyLinks &&
    new Map(person.parentFamilyLinks.map((link) => [link.familyId, link.pedigree] as const))
  );
}

/** Converts a parsed `GedcomData` subgraph into the normalized `HubData` relational model. */
export function gedcomToHub(data: GedcomData): HubData {
  const records = data.records;
  const mediaIndex = data.mediaIndex ?? {};
  const gedcom7 = isGedcom7(data);

  const topNotes = new Map<string, HubNote>();
  const topSources = new Map<string, HubSource>();
  const topMedia = new Map<string, HubMedia>();
  const rawObjeById = new Map<string, GedcomRecord>();

  const placesMap = new Map<string, HubPlace>();
  const eventsList: HubEvent[] = [];
  const citationsList: HubCitation[] = [];
  const inlineNotesList: HubNote[] = [];
  let seq = 0;
  const importedIds = new Set<string>();
  const nextId = (prefix: string) => {
    let id: string;
    do {
      id = `${prefix}_${++seq}`;
    } while (importedIds.has(id));
    return id;
  };

  const lookupMediaIndex = (key: string): string | undefined =>
    key && Object.prototype.hasOwnProperty.call(mediaIndex, key) ? mediaIndex[key] : undefined;

  // Pass 1: index top-level shared NOTE, SOUR, and OBJE records so Pass 2 can resolve @ref@ links
  for (let r = 0; r < records.length; r++) {
    const rec = records[r]!;
    const id = pointerToId(rec.pointer);
    if (!id || id === 'VOID') continue;
    importedIds.add(id);
    if (rec.tag === 'NOTE' || rec.tag === 'SNOTE') {
      topNotes.set(id, { id, text: fullRecordText(rec, gedcom7).trim() });
    } else if (rec.tag === 'SOUR') {
      let titlNode: GedcomRecord | undefined;
      let abbrNode: GedcomRecord | undefined;
      let authNode: GedcomRecord | undefined;
      let publNode: GedcomRecord | undefined;
      let repoNode: GedcomRecord | undefined;
      const tree = rec.tree;
      for (let i = 0; i < tree.length; i++) {
        const child = tree[i]!;
        switch (child.tag) {
          case 'TITL':
            if (!titlNode) titlNode = child;
            break;
          case 'ABBR':
            if (!abbrNode) abbrNode = child;
            break;
          case 'AUTH':
            if (!authNode) authNode = child;
            break;
          case 'PUBL':
            if (!publNode) publNode = child;
            break;
          case 'REPO':
            if (!repoNode) repoNode = child;
            break;
        }
      }
      const title =
        valueOf(titlNode, gedcom7) ||
        valueOf(abbrNode, gedcom7) ||
        unescapeGedcomText(rec.data ?? '', gedcom7).trim() ||
        id;
      const author = authNode ? valueOf(authNode, gedcom7) || undefined : undefined;
      const publication = publNode ? valueOf(publNode, gedcom7) || undefined : undefined;
      const repository = repoNode ? valueOf(repoNode, gedcom7) || undefined : undefined;
      topSources.set(id, {
        id,
        title,
        ...(author ? { author } : {}),
        ...(publication ? { publication } : {}),
        ...(repository ? { repository } : {}),
      });
    } else if (rec.tag === 'OBJE') {
      rawObjeById.set(id, rec);
      let fileEntry: GedcomRecord | undefined;
      let recTitl: GedcomRecord | undefined;
      let recForm: GedcomRecord | undefined;
      const tree = rec.tree;
      for (let i = 0; i < tree.length; i++) {
        const child = tree[i]!;
        switch (child.tag) {
          case 'FILE':
            if (!fileEntry) fileEntry = child;
            break;
          case 'TITL':
            if (!recTitl) recTitl = child;
            break;
          case 'FORM':
            if (!recForm) recForm = child;
            break;
        }
      }
      const filePath = valueOf(fileEntry, gedcom7);
      const normalized = filePath.replace(/\\/g, '/').toLowerCase();
      const canonicalMediaId = lookupMediaIndex(normalized) ?? lookupMediaIndex(id) ?? id;
      const title =
        valueOf(recTitl, gedcom7) ||
        (fileEntry ? valueOf(findTag(fileEntry.tree, 'TITL'), gedcom7) : '') ||
        undefined;
      const form =
        (fileEntry ? valueOf(findTag(fileEntry.tree, 'FORM'), gedcom7) : '') ||
        valueOf(recForm, gedcom7) ||
        undefined;
      topMedia.set(canonicalMediaId, {
        id: canonicalMediaId,
        ...(title ? { title } : {}),
        ...(filePath ? { filename: filePath } : {}),
        ...(form ? { mimeType: guessMimeFromForm(form, filePath) } : {}),
      });
    }
  }

  const resolvePlace = (placeEntry: GedcomRecord | undefined): HubPlace | undefined => {
    if (!placeEntry) return undefined;
    const name = valueOf(placeEntry, gedcom7);
    if (!name) return undefined;
    let lat: number | undefined;
    let lng: number | undefined;
    const pTree = placeEntry.tree;
    if (pTree.length > 0) {
      const mapEntry = findTag(pTree, 'MAP');
      if (mapEntry) {
        let latiNode: GedcomRecord | undefined;
        let longNode: GedcomRecord | undefined;
        const mTree = mapEntry.tree;
        for (let i = 0; i < mTree.length; i++) {
          const sub = mTree[i]!;
          if (sub.tag === 'LATI' && !latiNode) latiNode = sub;
          else if (sub.tag === 'LONG' && !longNode) longNode = sub;
        }
        lat = parseGedcomCoord(valueOf(latiNode));
        lng = parseGedcomCoord(valueOf(longNode));
      }
    }
    const key = lat !== undefined && lng !== undefined ? `${name}@@${lat},${lng}` : name;
    const existing = placesMap.get(key);
    if (existing) return existing;
    const place: HubPlace = {
      id: nextId('PL'),
      name,
      ...(lat !== undefined && lng !== undefined ? { coordinates: { lat, lng } } : {}),
    };
    placesMap.set(key, place);
    return place;
  };

  const extractNotesFromList = (
    noteNodes: readonly GedcomRecord[] | undefined,
  ): (string | HubNote)[] => {
    if (!noteNodes || noteNodes.length === 0) return [];
    const out: (string | HubNote)[] = [];
    for (let i = 0; i < noteNodes.length; i++) {
      const noteTag = noteNodes[i]!;
      // GEDCOM 7 reserves NOTE for literal text and SNOTE for pointers.
      const refId = gedcom7 && noteTag.tag === 'NOTE' ? undefined : extractPointerRef(noteTag.data);
      if (refId !== undefined) {
        if (topNotes.has(refId)) {
          out.push(refId);
        }
      } else if (noteTag.tag === 'NOTE') {
        const text = fullRecordText(noteTag, gedcom7).trim();
        if (text) {
          const inlineNote: HubNote = { id: nextId('N'), text };
          inlineNotesList.push(inlineNote);
          out.push(inlineNote);
        }
      }
    }
    return out;
  };

  const extractCitationsFromList = (
    sourNodes: readonly GedcomRecord[] | undefined,
  ): HubCitation[] => {
    if (!sourNodes || sourNodes.length === 0) return [];
    const out: HubCitation[] = [];
    for (let i = 0; i < sourNodes.length; i++) {
      const sourTag = sourNodes[i]!;
      const sourceId = extractPointerRef(sourTag.data);
      let pageNode: GedcomRecord | undefined;
      let dataNode: GedcomRecord | undefined;
      let dateNode: GedcomRecord | undefined;
      let textNode: GedcomRecord | undefined;
      let quayNode: GedcomRecord | undefined;
      let noteNodes: GedcomRecord[] | undefined;

      const sTree = sourTag.tree;
      for (let j = 0; j < sTree.length; j++) {
        const sub = sTree[j]!;
        switch (sub.tag) {
          case 'PAGE':
            if (!pageNode) pageNode = sub;
            break;
          case 'DATA':
            if (!dataNode) dataNode = sub;
            break;
          case 'DATE':
            if (!dateNode) dateNode = sub;
            break;
          case 'TEXT':
            if (!textNode) textNode = sub;
            break;
          case 'QUAY':
            if (!quayNode) quayNode = sub;
            break;
          case 'SNOTE':
          case 'NOTE':
            if (!noteNodes) noteNodes = [sub];
            else noteNodes.push(sub);
            break;
        }
      }

      let dataDateNode: GedcomRecord | undefined;
      let dataTextNode: GedcomRecord | undefined;
      if (dataNode) {
        const dTree = dataNode.tree;
        for (let j = 0; j < dTree.length; j++) {
          const sub = dTree[j]!;
          if (sub.tag === 'DATE' && !dataDateNode) dataDateNode = sub;
          else if (sub.tag === 'TEXT' && !dataTextNode) dataTextNode = sub;
        }
      }

      const page = pageNode ? valueOf(pageNode, gedcom7) || undefined : undefined;
      const dateStr = valueOf(dataDateNode, gedcom7) || valueOf(dateNode, gedcom7);
      const date = parseGedcomDateToSimple(dateStr);
      const text =
        valueOf(dataTextNode, gedcom7) ||
        valueOf(textNode, gedcom7) ||
        (!sourceId ? fullRecordText(sourTag, gedcom7).trim() || undefined : undefined);
      // GEDCOM QUAY confidence is a single digit '0'..'3' (ASCII 48..51)
      const quayStr = quayNode ? valueOf(quayNode) : '';
      const confidence =
        quayStr.length === 1 && quayStr.charCodeAt(0) >= 48 && quayStr.charCodeAt(0) <= 51
          ? ((quayStr.charCodeAt(0) - 48) as 0 | 1 | 2 | 3)
          : undefined;
      const notes = extractNotesFromList(noteNodes);
      const cit: HubCitation = {
        id: nextId('C'),
        ...(sourceId ? { sourceId } : {}),
        ...(page ? { page } : {}),
        ...(date ? { date } : {}),
        ...(confidence !== undefined ? { confidence } : {}),
        ...(text ? { text } : {}),
        ...(notes.length > 0 ? { notes } : {}),
      };
      citationsList.push(cit);
      out.push(cit);
    }
    return out;
  };

  const extractMediaIdsFromList = (objeNodes: readonly GedcomRecord[] | undefined): string[] => {
    if (!objeNodes || objeNodes.length === 0) return [];
    const ids: string[] = [];
    for (let i = 0; i < objeNodes.length; i++) {
      const objeTag = objeNodes[i]!;
      const refId = extractPointerRef(objeTag.data);
      if (refId !== undefined) {
        const rawObje = rawObjeById.get(refId);
        const filePath = rawObje ? valueOf(findTag(rawObje.tree, 'FILE'), gedcom7) : '';
        const normalized = filePath.replace(/\\/g, '/').toLowerCase();
        const canonical = lookupMediaIndex(normalized) ?? lookupMediaIndex(refId) ?? refId;
        if (!ids.includes(canonical)) ids.push(canonical);
      } else {
        let fileEntry: GedcomRecord | undefined;
        let objeTitl: GedcomRecord | undefined;
        let objeForm: GedcomRecord | undefined;
        const oTree = objeTag.tree;
        for (let j = 0; j < oTree.length; j++) {
          const sub = oTree[j]!;
          if (sub.tag === 'FILE' && !fileEntry) fileEntry = sub;
          else if (sub.tag === 'TITL' && !objeTitl) objeTitl = sub;
          else if (sub.tag === 'FORM' && !objeForm) objeForm = sub;
        }
        const filePath = valueOf(fileEntry, gedcom7);
        if (!filePath) continue;
        const normalized = filePath.replace(/\\/g, '/').toLowerCase();
        const canonical = lookupMediaIndex(normalized) ?? filePath;
        if (!topMedia.has(canonical)) {
          const title =
            valueOf(objeTitl, gedcom7) ||
            (fileEntry ? valueOf(findTag(fileEntry.tree, 'TITL'), gedcom7) : '') ||
            undefined;
          const form =
            (fileEntry ? valueOf(findTag(fileEntry.tree, 'FORM'), gedcom7) : '') ||
            valueOf(objeForm, gedcom7) ||
            undefined;
          topMedia.set(canonical, {
            id: canonical,
            ...(title ? { title } : {}),
            filename: filePath,
            ...(form ? { mimeType: guessMimeFromForm(form, filePath) } : {}),
          });
        }
        if (!ids.includes(canonical)) ids.push(canonical);
      }
    }
    return ids;
  };

  const extractEvent = (entry: GedcomRecord): HubEvent | null => {
    let dateNode: GedcomRecord | undefined;
    let placNode: GedcomRecord | undefined;
    let typeNode: GedcomRecord | undefined;
    let noteNodes: GedcomRecord[] | undefined;
    let sourNodes: GedcomRecord[] | undefined;
    let objeNodes: GedcomRecord[] | undefined;

    const eTree = entry.tree;
    for (let i = 0; i < eTree.length; i++) {
      const sub = eTree[i]!;
      switch (sub.tag) {
        case 'DATE':
          if (!dateNode) dateNode = sub;
          break;
        case 'PLAC':
          if (!placNode) placNode = sub;
          break;
        case 'TYPE':
          if (!typeNode) typeNode = sub;
          break;
        case 'SNOTE':
        case 'NOTE':
          if (!noteNodes) noteNodes = [sub];
          else noteNodes.push(sub);
          break;
        case 'SOUR':
          if (!sourNodes) sourNodes = [sub];
          else sourNodes.push(sub);
          break;
        case 'OBJE':
          if (!objeNodes) objeNodes = [sub];
          else objeNodes.push(sub);
          break;
      }
    }

    const date = dateNode ? parseGedcomDateToSimple(valueOf(dateNode, gedcom7)) : undefined;
    const place = resolvePlace(placNode);
    const label = typeNode ? valueOf(typeNode, gedcom7) || undefined : undefined;
    const rawVal = valueOf(entry, gedcom7);
    const hasConfirmedY = rawVal.length === 1 && (rawVal === 'Y' || rawVal === 'y');
    const description = rawVal && !hasConfirmedY ? rawVal : undefined;
    const notes = extractNotesFromList(noteNodes);
    const citations = extractCitationsFromList(sourNodes);
    const mediaIds = extractMediaIdsFromList(objeNodes);

    if (
      !date &&
      !place &&
      !description &&
      !hasConfirmedY &&
      notes.length === 0 &&
      citations.length === 0 &&
      mediaIds.length === 0
    ) {
      return null;
    }

    const ev: HubEvent = {
      id: nextId('E'),
      type: entry.tag,
      ...(label ? { label } : {}),
      ...(date ? { date } : {}),
      ...(place ? { placeId: place.id, place } : {}),
      ...(description ? { description } : {}),
      ...(notes.length > 0 ? { notes } : {}),
      ...(citations.length > 0 ? { citations } : {}),
      ...(mediaIds.length > 0 ? { mediaIds } : {}),
    };
    eventsList.push(ev);
    return ev;
  };

  const people: HubPerson[] = [];
  const families: HubFamily[] = [];

  // Pass 2: convert INDI and FAM records; each record's children are partitioned in a single
  // switch pass and processed in fixed order (events -> attributes -> media -> notes -> citations)
  // to preserve deterministic sequential IDs (`nextId`).
  for (let r = 0; r < records.length; r++) {
    const rec = records[r]!;
    const id = pointerToId(rec.pointer);
    if (!id || id === 'VOID') continue;

    if (rec.tag === 'INDI') {
      let nameNodes: GedcomRecord[] | undefined;
      let sexNode: GedcomRecord | undefined;
      const parentFamilyIds: string[] = [];
      const parentFamilyLinks: ParentFamilyLink[] = [];
      const spouseFamilyIds: string[] = [];
      let eventNodes: GedcomRecord[] | undefined;
      let attrBuckets: (GedcomRecord[] | undefined)[] | undefined;
      let wwwNodes: GedcomRecord[] | undefined;
      let exidNodes: GedcomRecord[] | undefined;
      let objeNodes: GedcomRecord[] | undefined;
      let noteNodes: GedcomRecord[] | undefined;
      let sourNodes: GedcomRecord[] | undefined;

      const tree = rec.tree;
      for (let i = 0; i < tree.length; i++) {
        const child = tree[i]!;
        const tag = child.tag;
        switch (tag) {
          case 'NAME':
            if (!nameNodes) nameNodes = [child];
            else nameNodes.push(child);
            break;
          case 'SEX':
            if (!sexNode) sexNode = child;
            break;
          // Preserve ALL FAMC/FAMS IDs (including unfetched frontier IDs)
          case 'FAMC': {
            const familyId = pointerToId(child.data);
            pushUniqueId(parentFamilyIds, familyId);
            const pedigree = valueOf(findTag(child.tree, 'PEDI'), gedcom7).toLowerCase();
            if (familyId && familyId !== 'VOID' && pedigree)
              parentFamilyLinks.push({ familyId, pedigree });
            break;
          }
          case 'FAMS':
            pushUniqueId(spouseFamilyIds, pointerToId(child.data));
            break;
          case 'WWW':
            if (!wwwNodes) wwwNodes = [child];
            else wwwNodes.push(child);
            break;
          case 'EXID':
            if (!exidNodes) exidNodes = [child];
            else exidNodes.push(child);
            break;
          case 'OBJE':
            if (!objeNodes) objeNodes = [child];
            else objeNodes.push(child);
            break;
          case 'SNOTE':
          case 'NOTE':
            if (!noteNodes) noteNodes = [child];
            else noteNodes.push(child);
            break;
          case 'SOUR':
            if (!sourNodes) sourNodes = [child];
            else sourNodes.push(child);
            break;
          // OCCU and EDUC are emitted both as dated/located events and as Hub attributes
          case 'OCCU':
          case 'EDUC': {
            if (!eventNodes) eventNodes = [child];
            else eventNodes.push(child);
            const bucketIdx = INDI_ATTR_TAG_INDEX[tag]!;
            if (!attrBuckets) attrBuckets = new Array(8);
            const bucket = attrBuckets[bucketIdx];
            if (!bucket) attrBuckets[bucketIdx] = [child];
            else bucket.push(child);
            break;
          }
          case 'TITL':
          case 'FACT':
          case 'RELI':
          case 'NATI':
          case 'DSCR':
          case 'IDNO': {
            const bucketIdx = INDI_ATTR_TAG_INDEX[tag]!;
            if (!attrBuckets) attrBuckets = new Array(8);
            const bucket = attrBuckets[bucketIdx];
            if (!bucket) attrBuckets[bucketIdx] = [child];
            else bucket.push(child);
            break;
          }
          case 'BIRT':
          case 'CHR':
          case 'BAPM':
          case 'DEAT':
          case 'BURI':
          case 'CREM':
          case 'ADOP':
          case 'BARM':
          case 'BASM':
          case 'BLES':
          case 'CONF':
          case 'FCOM':
          case 'ORDN':
          case 'NATU':
          case 'EMIG':
          case 'IMMI':
          case 'CENS':
          case 'PROB':
          case 'WILL':
          case 'GRAD':
          case 'RETI':
          case 'RESI':
          case 'EVEN':
            if (!eventNodes) eventNodes = [child];
            else eventNodes.push(child);
            break;
        }
      }

      const primaryName: HubName = nameNodes
        ? parseGedcomName(nameNodes[0]!, gedcom7)
        : { full: '' };
      let alternateNames: HubName[] | undefined;
      if (nameNodes && nameNodes.length > 1) {
        alternateNames = [];
        for (let i = 1; i < nameNodes.length; i++) {
          alternateNames.push(parseGedcomName(nameNodes[i]!, gedcom7));
        }
      }
      const sex = sexNode ? parseSex(valueOf(sexNode, gedcom7)) : 'U';

      const events: HubEvent[] = [];
      if (eventNodes) {
        for (let i = 0; i < eventNodes.length; i++) {
          const ev = extractEvent(eventNodes[i]!);
          if (ev) events.push(ev);
        }
      }

      let attributes: HubAttribute[] | undefined;
      if (attrBuckets) {
        for (let b = 0; b < 8; b++) {
          const bucket = attrBuckets[b];
          if (!bucket) continue;
          for (let i = 0; i < bucket.length; i++) {
            const attrTag = bucket[i]!;
            const val = valueOf(attrTag, gedcom7);
            if (!val) continue;
            let typeNode: GedcomRecord | undefined;
            let attrNoteNodes: GedcomRecord[] | undefined;
            const aTree = attrTag.tree;
            for (let j = 0; j < aTree.length; j++) {
              const sub = aTree[j]!;
              if (sub.tag === 'TYPE' && !typeNode) typeNode = sub;
              else if (sub.tag === 'NOTE' || sub.tag === 'SNOTE') {
                if (!attrNoteNodes) attrNoteNodes = [sub];
                else attrNoteNodes.push(sub);
              }
            }
            const subtype = typeNode ? valueOf(typeNode, gedcom7) : '';
            const notes = extractNotesFromList(attrNoteNodes);
            const attr: HubAttribute = {
              type: subtype ? `${attrTag.tag}:${subtype}` : attrTag.tag,
              value: val,
              ...(notes.length > 0 ? { notes } : {}),
            };
            if (!attributes) attributes = [attr];
            else attributes.push(attr);
          }
        }
      }

      let externalLinks: ExternalLink[] | undefined;
      if (wwwNodes) {
        for (let i = 0; i < wwwNodes.length; i++) {
          const url = valueOf(wwwNodes[i]!, gedcom7);
          if (url && /^https?:\/\//i.test(url)) {
            if (!externalLinks) externalLinks = [{ url }];
            else externalLinks.push({ url });
          }
        }
      }
      if (exidNodes) {
        const seenUrls = externalLinks
          ? new Set(externalLinks.map((l) => l.url))
          : new Set<string>();
        for (let i = 0; i < exidNodes.length; i++) {
          const resolved = resolveGedcomExid(exidNodes[i]!, gedcom7);
          if (!resolved) continue;
          if (resolved.isHttpUrl) {
            if (!seenUrls.has(resolved.value)) {
              seenUrls.add(resolved.value);
              if (!externalLinks) externalLinks = [{ url: resolved.value }];
              else externalLinks.push({ url: resolved.value });
            }
          } else {
            const attr: HubAttribute = { type: 'EXID', value: resolved.value };
            if (!attributes) attributes = [attr];
            else attributes.push(attr);
          }
        }
      }

      const mediaIds = extractMediaIdsFromList(objeNodes);
      const notes = extractNotesFromList(noteNodes);
      const citations = extractCitationsFromList(sourNodes);

      people.push({
        id,
        primaryName,
        ...(alternateNames ? { alternateNames } : {}),
        sex,
        events,
        parentFamilyIds,
        ...(parentFamilyLinks.length ? { parentFamilyLinks } : {}),
        spouseFamilyIds,
        mediaIds,
        ...(mediaIds[0] ? { primaryMediaId: mediaIds[0] } : {}),
        ...(notes.length > 0 ? { notes } : {}),
        ...(citations.length > 0 ? { citations } : {}),
        ...(attributes ? { attributes } : {}),
        ...(externalLinks ? { externalLinks } : {}),
      });
    } else if (rec.tag === 'FAM') {
      const husbs: string[] = [];
      const wifes: string[] = [];
      const childIds: string[] = [];
      let eventNodes: GedcomRecord[] | undefined;
      let noteNodes: GedcomRecord[] | undefined;
      let sourNodes: GedcomRecord[] | undefined;
      let objeNodes: GedcomRecord[] | undefined;

      const tree = rec.tree;
      for (let i = 0; i < tree.length; i++) {
        const child = tree[i]!;
        switch (child.tag) {
          case 'HUSB':
            pushUniqueId(husbs, pointerToId(child.data));
            break;
          case 'WIFE':
            pushUniqueId(wifes, pointerToId(child.data));
            break;
          case 'CHIL':
            pushUniqueId(childIds, pointerToId(child.data));
            break;
          case 'SNOTE':
          case 'NOTE':
            if (!noteNodes) noteNodes = [child];
            else noteNodes.push(child);
            break;
          case 'SOUR':
            if (!sourNodes) sourNodes = [child];
            else sourNodes.push(child);
            break;
          case 'OBJE':
            if (!objeNodes) objeNodes = [child];
            else objeNodes.push(child);
            break;
          case 'MARR':
          case 'MARB':
          case 'MARC':
          case 'MARL':
          case 'MARS':
          case 'ENGA':
          case 'DIV':
          case 'DIVF':
          case 'ANUL':
          case 'CENS':
          case 'EVEN':
            if (!eventNodes) eventNodes = [child];
            else eventNodes.push(child);
            break;
        }
      }

      let partner1Id: string | undefined;
      let partner2Id: string | undefined;
      if (husbs.length >= 2 && wifes.length === 0) {
        partner1Id = husbs[0];
        partner2Id = husbs[1];
      } else if (wifes.length >= 2 && husbs.length === 0) {
        partner1Id = wifes[0];
        partner2Id = wifes[1];
      } else {
        partner1Id = husbs[0];
        partner2Id = wifes.find((id2) => id2 !== partner1Id);
      }

      const events: HubEvent[] = [];
      if (eventNodes) {
        for (let i = 0; i < eventNodes.length; i++) {
          const ev = extractEvent(eventNodes[i]!);
          if (ev) events.push(ev);
        }
      }

      const notes = extractNotesFromList(noteNodes);
      const citations = extractCitationsFromList(sourNodes);
      const mediaIds = extractMediaIdsFromList(objeNodes);

      families.push({
        id,
        ...(partner1Id ? { partner1Id } : {}),
        ...(partner2Id ? { partner2Id } : {}),
        childIds,
        events,
        ...(notes.length > 0 ? { notes } : {}),
        ...(citations.length > 0 ? { citations } : {}),
        ...(mediaIds.length > 0 ? { mediaIds } : {}),
      });
    }
  }

  return {
    people,
    families,
    events: eventsList,
    places: Array.from(placesMap.values()),
    sources: Array.from(topSources.values()),
    citations: citationsList,
    notes: [...topNotes.values(), ...inlineNotesList],
    media: Array.from(topMedia.values()),
  };
}

function guessMimeFromForm(form: string, filePath: string): string {
  const lower = (form || filePath).toLowerCase();
  if (lower.includes('jpg') || lower.includes('jpeg')) return 'image/jpeg';
  if (lower.includes('png')) return 'image/png';
  if (lower.includes('webp')) return 'image/webp';
  if (lower.includes('gif')) return 'image/gif';
  if (lower.includes('svg')) return 'image/svg+xml';
  if (lower.includes('pdf')) return 'application/pdf';
  return 'application/octet-stream';
}

// ---------------------------------------------------------------------------
// WikiTree -> Hub Converter
// ---------------------------------------------------------------------------

function parseWikiTreeDate(
  person: WikiTreePerson,
  field: 'BirthDate' | 'DeathDate' | 'marriage_date',
) {
  const value = person[field];
  const date = parseGedcomDateToSimple(typeof value === 'string' ? value : undefined);
  if (date?.qualifier !== 'exact') return date;
  const statuses = person.DataStatus as Record<string, unknown> | undefined;
  const status =
    field === 'marriage_date'
      ? (statuses?.MarriageDate ?? statuses?.marriage_date)
      : statuses?.[field];
  if (status === 'before' || status === 'after') date.qualifier = status;
  else if (status === 'guess') date.qualifier = 'about';
  return date;
}

function normalizeWikiTreeCollection(
  col: Record<string, WikiTreePerson> | WikiTreePerson[] | undefined,
): WikiTreePerson[] {
  if (!col) return [];
  return Array.isArray(col) ? col : Object.values(col);
}

function deterministicFamilyId(p1: string | undefined, p2: string | undefined): string {
  const pair = [p1 ?? '', p2 ?? ''].filter(Boolean).sort();
  return `WTFAM:${pair.join('+')}`;
}

/** Converts a `WikiTreeData` profile subgraph into the normalized `HubData` relational model. */
export function wikitreeToHub(data: WikiTreeData): HubData {
  const peopleById = new Map<number, WikiTreePerson>();
  const idToKey = new Map<number, string>();

  // Index primary people and any nested relatives that have IDs/Names
  for (const p of data.people) {
    if (!p || !p.Name) continue;
    peopleById.set(p.Id, p);
    idToKey.set(p.Id, p.Name);
    for (const rel of [
      ...normalizeWikiTreeCollection(p.Parents),
      ...normalizeWikiTreeCollection(p.Spouses),
      ...normalizeWikiTreeCollection(p.Children),
      ...normalizeWikiTreeCollection(p.Siblings),
    ]) {
      if (rel && rel.Id && rel.Name && !idToKey.has(rel.Id)) {
        idToKey.set(rel.Id, rel.Name);
      }
    }
  }

  const keyForNumericId = (numId: number | undefined): string | undefined => {
    if (!numId || numId === 0) return undefined;
    // Only resolve IDs known in this subgraph; synthesizing `WT#<numId>` placeholders
    // creates ghost families whose IDs diverge from real Name-based families when merged.
    return idToKey.get(numId);
  };

  // Synthesize first-class families cleanly from parents, spouses, and children
  const familyMap = new Map<
    string,
    {
      id: string;
      partner1Id?: string;
      partner2Id?: string;
      childIds: Set<string>;
      marriageDate?: SimpleDate;
      marriageLocation?: string;
    }
  >();

  const ensureFamily = (p1: string | undefined, p2: string | undefined) => {
    const id = deterministicFamilyId(p1, p2);
    let fam = familyMap.get(id);
    if (!fam) {
      fam = { id, partner1Id: p1, partner2Id: p2, childIds: new Set<string>() };
      familyMap.set(id, fam);
    } else {
      if (!fam.partner1Id && p1) fam.partner1Id = p1;
      if (!fam.partner2Id && p2 && p2 !== fam.partner1Id) fam.partner2Id = p2;
    }
    return fam;
  };

  const personParentFams = new Map<string, Set<string>>();
  const personSpouseFams = new Map<string, Set<string>>();
  const addParentFam = (personKey: string, famId: string) => {
    let s = personParentFams.get(personKey);
    if (!s) {
      s = new Set();
      personParentFams.set(personKey, s);
    }
    s.add(famId);
  };
  const addSpouseFam = (personKey: string, famId: string) => {
    let s = personSpouseFams.get(personKey);
    if (!s) {
      s = new Set();
      personSpouseFams.set(personKey, s);
    }
    s.add(famId);
  };

  for (const p of data.people) {
    if (!p?.Name) continue;
    const personKey = p.Name;

    // 1. Parent family
    const fatherKey = keyForNumericId(p.Father);
    const motherKey = keyForNumericId(p.Mother);
    if (fatherKey || motherKey) {
      const fam = ensureFamily(fatherKey, motherKey);
      fam.childIds.add(personKey);
      addParentFam(personKey, fam.id);
      if (fatherKey) addSpouseFam(fatherKey, fam.id);
      if (motherKey) addSpouseFam(motherKey, fam.id);
    }

    // 2. Spouse families
    for (const sp of normalizeWikiTreeCollection(p.Spouses)) {
      if (!sp?.Name) continue;
      const isMale = p.Gender === 'Male';
      const p1 = isMale ? personKey : sp.Name;
      const p2 = isMale ? sp.Name : personKey;
      const fam = ensureFamily(p1, p2);
      addSpouseFam(personKey, fam.id);
      addSpouseFam(sp.Name, fam.id);
      const spAny = sp as Record<string, unknown>;
      if (typeof spAny.marriage_date === 'string' && spAny.marriage_date !== '0000-00-00') {
        fam.marriageDate = parseWikiTreeDate(sp, 'marriage_date');
      }
      if (typeof spAny.marriage_location === 'string' && spAny.marriage_location) {
        fam.marriageLocation = spAny.marriage_location;
      }
    }

    // 3. Children links
    for (const ch of normalizeWikiTreeCollection(p.Children)) {
      if (!ch?.Name) continue;
      const cFather = keyForNumericId(ch.Father) ?? (p.Gender === 'Male' ? personKey : undefined);
      const cMother = keyForNumericId(ch.Mother) ?? (p.Gender === 'Female' ? personKey : undefined);
      const p1 = cFather ?? (cMother ? undefined : personKey);
      const p2 = cMother;
      if (p1 || p2) {
        const fam = ensureFamily(p1, p2);
        fam.childIds.add(ch.Name);
        addParentFam(ch.Name, fam.id);
        if (p1) addSpouseFam(p1, fam.id);
        if (p2) addSpouseFam(p2, fam.id);
      }
    }
  }

  const mediaList: HubMedia[] = [];
  const eventsList: HubEvent[] = [];
  const placesMap = new Map<string, HubPlace>();
  let seq = 0;

  const getOrCreatePlace = (name: string | undefined): HubPlace | undefined => {
    const trimmed = name?.trim();
    if (!trimmed) return undefined;
    let pl = placesMap.get(trimmed);
    if (!pl) {
      pl = { id: `WTPL_${++seq}`, name: trimmed };
      placesMap.set(trimmed, pl);
    }
    return pl;
  };

  const people: HubPerson[] = data.people
    .filter((p) => Boolean(p?.Name))
    .map((p) => {
      const givenParts = [p.FirstName ?? p.RealName, p.MiddleName].filter(Boolean);
      const given = givenParts.join(' ').trim() || undefined;
      const surname = p.LastNameCurrent || p.LastNameAtBirth || undefined;
      const full =
        p.LongName ||
        p.LongNamePrivate ||
        [p.Prefix, given, surname, p.Suffix].filter(Boolean).join(' ').trim() ||
        p.Name;

      const alternateNames: HubName[] = [];
      if (p.LastNameAtBirth && p.LastNameCurrent && p.LastNameAtBirth !== p.LastNameCurrent) {
        alternateNames.push({
          type: 'maiden',
          given,
          surname: p.LastNameAtBirth,
          full: [given, p.LastNameAtBirth].filter(Boolean).join(' '),
        });
      }

      let sex: Sex = 'U';
      if (p.Gender === 'Male') sex = 'M';
      else if (p.Gender === 'Female') sex = 'F';

      const events: HubEvent[] = [];
      const birthDate = parseWikiTreeDate(p, 'BirthDate');
      const birthPlace = getOrCreatePlace(p.BirthLocation);
      if (birthDate || birthPlace) {
        const ev: HubEvent = {
          id: `WTE_${++seq}`,
          type: 'BIRT',
          ...(birthDate ? { date: birthDate } : {}),
          ...(birthPlace ? { placeId: birthPlace.id, place: birthPlace } : {}),
        };
        events.push(ev);
        eventsList.push(ev);
      }

      const deathDate = parseWikiTreeDate(p, 'DeathDate');
      const deathPlace = getOrCreatePlace(p.DeathLocation);
      if (deathDate || deathPlace) {
        const ev: HubEvent = {
          id: `WTE_${++seq}`,
          type: 'DEAT',
          ...(deathDate ? { date: deathDate } : {}),
          ...(deathPlace ? { placeId: deathPlace.id, place: deathPlace } : {}),
        };
        events.push(ev);
        eventsList.push(ev);
      }

      const mediaIds: string[] = [];
      const mappedMedia = data.mediaIndex?.[p.Name];
      if (mappedMedia) {
        mediaIds.push(mappedMedia);
        mediaList.push({ id: mappedMedia, title: full });
      } else if (p.PhotoData?.url) {
        const mediaId = `wikitree-photo:${p.Name}`;
        mediaIds.push(mediaId);
        mediaList.push({ id: mediaId, title: full, mimeType: p.PhotoData.type });
      }

      const externalLinks: ExternalLink[] = p.Name.startsWith('~')
        ? []
        : [
            {
              label: 'WikiTree',
              url: `https://www.wikitree.com/wiki/${encodeURIComponent(p.Name)}`,
            },
          ];

      return {
        id: p.Name,
        primaryName: {
          ...(p.Prefix ? { prefix: p.Prefix } : {}),
          ...(given ? { given } : {}),
          ...(surname ? { surname } : {}),
          ...(p.Suffix ? { suffix: p.Suffix } : {}),
          ...(p.Nicknames ? { nickname: p.Nicknames } : {}),
          full,
        },
        ...(alternateNames.length > 0 ? { alternateNames } : {}),
        sex,
        events,
        parentFamilyIds: Array.from(personParentFams.get(p.Name) ?? []),
        spouseFamilyIds: Array.from(personSpouseFams.get(p.Name) ?? []),
        mediaIds,
        ...(mediaIds[0] ? { primaryMediaId: mediaIds[0] } : {}),
        ...(externalLinks.length > 0 ? { externalLinks } : {}),
      };
    });

  const families: HubFamily[] = Array.from(familyMap.values()).map((fam) => {
    const events: HubEvent[] = [];
    const marrDate = fam.marriageDate;
    const marrPlace = getOrCreatePlace(fam.marriageLocation);
    if (marrDate || marrPlace) {
      const ev: HubEvent = {
        id: `WTE_${++seq}`,
        type: 'MARR',
        ...(marrDate ? { date: marrDate } : {}),
        ...(marrPlace ? { placeId: marrPlace.id, place: marrPlace } : {}),
      };
      events.push(ev);
      eventsList.push(ev);
    }
    return {
      id: fam.id,
      ...(fam.partner1Id ? { partner1Id: fam.partner1Id } : {}),
      ...(fam.partner2Id ? { partner2Id: fam.partner2Id } : {}),
      childIds: Array.from(fam.childIds),
      events,
    };
  });

  return {
    people,
    families,
    events: eventsList,
    places: Array.from(placesMap.values()),
    media: mediaList,
  };
}

// ---------------------------------------------------------------------------
// Hub -> Simple Converter
// ---------------------------------------------------------------------------

function toSimpleName(name: HubName): SimpleName {
  return {
    ...(name.prefix ? { prefix: name.prefix } : {}),
    ...(name.given ? { given: name.given } : {}),
    ...(name.surname ? { surname: name.surname } : {}),
    ...(name.suffix ? { suffix: name.suffix } : {}),
    full: name.full,
  };
}

/** Flattens a normalized `HubData` subgraph into the `SimpleData` model. */
export function hubToSimple(hub: HubData): SimpleData {
  const eventById = new Map<string, HubEvent>();
  for (const ev of hub.events ?? []) {
    eventById.set(ev.id, ev);
  }
  const placeById = new Map<string, HubPlace>();
  for (const pl of hub.places ?? []) {
    placeById.set(pl.id, pl);
  }
  const noteById = new Map<string, HubNote>();
  for (const n of hub.notes ?? []) {
    noteById.set(n.id, n);
  }

  const resolveEvent = (ref: string | HubEvent): HubEvent | undefined =>
    typeof ref === 'string' ? eventById.get(ref) : ref;

  const toSimpleEvent = (ev: HubEvent): SimpleEvent => {
    const placeName = ev.place?.name ?? (ev.placeId ? placeById.get(ev.placeId)?.name : undefined);
    return {
      type: ev.label ?? ev.type,
      ...(ev.date ? { date: ev.date } : {}),
      ...(placeName ? { place: placeName } : {}),
      ...(ev.description ? { description: ev.description } : {}),
    };
  };

  const resolveNoteText = (ref: string | HubNote): string | undefined =>
    typeof ref === 'string' ? noteById.get(ref)?.text : ref.text;

  const individuals: SimpleIndividual[] = hub.people.map((person) => {
    let birth: SimpleEvent | undefined;
    let death: SimpleEvent | undefined;
    const otherEvents: SimpleEvent[] = [];

    for (const evRef of person.events) {
      const ev = resolveEvent(evRef);
      if (!ev) continue;
      if (ev.type === 'BIRT' && !birth) {
        birth = toSimpleEvent(ev);
      } else if (ev.type === 'DEAT' && !death) {
        death = toSimpleEvent(ev);
      } else {
        otherEvents.push(toSimpleEvent(ev));
      }
    }

    const occupations = (person.attributes ?? [])
      .filter((a) => a.type === 'Occupation' || a.type === 'OCCU' || a.type.startsWith('OCCU:'))
      .map((a) => a.value);
    const titles = (person.attributes ?? [])
      .filter((a) => a.type === 'TITL' || a.type.startsWith('TITL:'))
      .map((a) => a.value);
    const notes = (person.notes ?? []).map(resolveNoteText).filter((t): t is string => Boolean(t));

    return {
      id: person.id,
      name: toSimpleName(person.primaryName),
      ...(person.alternateNames?.length
        ? { alternateNames: person.alternateNames.map(toSimpleName) }
        : {}),
      sex: person.sex,
      ...(birth ? { birth } : {}),
      ...(death ? { death } : {}),
      ...(otherEvents.length > 0 ? { otherEvents } : {}),
      famc: [...person.parentFamilyIds],
      fams: [...person.spouseFamilyIds],
      mediaIds: [...person.mediaIds],
      ...(person.primaryMediaId ? { primaryMediaId: person.primaryMediaId } : {}),
      ...(occupations.length > 0 ? { occupations } : {}),
      ...(titles.length > 0 ? { titles } : {}),
      ...(notes.length > 0 ? { notes } : {}),
      ...(person.externalLinks?.length ? { externalLinks: person.externalLinks } : {}),
    };
  });

  const families: SimpleFamily[] = hub.families.map((fam) => {
    let marriage: SimpleEvent | undefined;
    let divorce: SimpleEvent | undefined;
    for (const evRef of fam.events) {
      const ev = resolveEvent(evRef);
      if (!ev) continue;
      if (ev.type === 'MARR' && !marriage) {
        marriage = toSimpleEvent(ev);
      } else if (ev.type === 'DIV' && !divorce) {
        divorce = toSimpleEvent(ev);
      }
    }
    return {
      id: fam.id,
      ...(fam.partner1Id ? { husb: fam.partner1Id } : {}),
      ...(fam.partner2Id ? { wife: fam.partner2Id } : {}),
      children: [...fam.childIds],
      ...(marriage ? { marriage } : {}),
      ...(divorce ? { divorce } : {}),
    };
  });

  return { individuals, families };
}

// ---------------------------------------------------------------------------
// Hub-and-Spoke Subgraph Dispatcher
// ---------------------------------------------------------------------------

/** Converts a `SubgraphResponse` from its source format to `targetFormat` via the Hub-and-Spoke pipeline. */
export function convertSubgraph<Target extends DataFormat>(
  response: SubgraphResponse<FormatPayload>,
  targetFormat: Target,
): SubgraphResponse<FormatPayload<Target>> {
  if (response.format === targetFormat) {
    return response as SubgraphResponse<FormatPayload<Target>>;
  }

  let hub: HubData;
  if (response.format === 'hub') {
    hub = response.data as HubData;
  } else if (response.format === 'gedcom') {
    hub = gedcomToHub(response.data as GedcomData);
  } else if (response.format === 'wikitree') {
    hub = wikitreeToHub(response.data as WikiTreeData);
  } else if (response.format === 'simple') {
    hub = simpleToHub(response.data as SimpleData);
  } else {
    throw new Error(`No converter available from "${response.format}" to "${targetFormat}"`);
  }

  if (targetFormat === 'hub') {
    return {
      format: 'hub',
      data: hub as FormatPayload<Target>,
      complete: response.complete,
      ...(response.scope ? { scope: response.scope } : {}),
    };
  }

  if (targetFormat === 'simple') {
    return {
      format: 'simple',
      data: hubToSimple(hub) as FormatPayload<Target>,
      complete: response.complete,
      ...(response.scope ? { scope: response.scope } : {}),
    };
  }

  if (targetFormat === 'wikitree') {
    return {
      format: 'wikitree',
      data: hubToWikiTree(hub) as FormatPayload<Target>,
      complete: response.complete,
      ...(response.scope ? { scope: response.scope } : {}),
    };
  }

  if (targetFormat === 'gedcom') {
    return {
      format: 'gedcom',
      data: hubToGedcom(hub) as FormatPayload<Target>,
      complete: response.complete,
      ...(response.scope ? { scope: response.scope } : {}),
    };
  }

  throw new Error(`Cannot convert "${response.format}" into unsupported format "${targetFormat}"`);
}

// ---------------------------------------------------------------------------
// Hub -> WikiTree Converter
// ---------------------------------------------------------------------------

const MAX_NESTED_RELATIVES = 64;

function wikiTreeDateStatus(date?: SimpleDate): string {
  switch (date?.qualifier) {
    case 'before':
    case 'after':
      return date.qualifier;
    case 'estimated':
    case 'calculated':
    case 'about':
      return 'guess';
    default:
      return 'certain';
  }
}

function formatSimpleDateToWikiTree(date?: SimpleDate): string | undefined {
  // WikiTree has no interval or calendar field. Do not invent a Gregorian point date.
  if (
    date?.end ||
    date?.qualifier === 'between' ||
    date?.qualifier === 'from_to' ||
    /@#D(?!GREGORIAN@)/i.test(unchangedCalendarDate(date) ?? '')
  )
    return undefined;
  if (!date || date.year === undefined || !Number.isInteger(date.year) || date.year <= 0) {
    return undefined;
  }
  const yyyy = String(date.year).padStart(4, '0');
  const hasValidMonth =
    date.month !== undefined && Number.isInteger(date.month) && date.month >= 1 && date.month <= 12;
  const mm = hasValidMonth ? String(date.month).padStart(2, '0') : '00';
  const hasValidDay =
    hasValidMonth &&
    date.day !== undefined &&
    Number.isInteger(date.day) &&
    date.day >= 1 &&
    date.day <= 31;
  const dd = hasValidDay ? String(date.day).padStart(2, '0') : '00';
  return `${yyyy}-${mm}-${dd}`;
}

function sexToWikiTreeGender(sex: Sex): string {
  if (sex === 'M') return 'Male';
  if (sex === 'F') return 'Female';
  if (sex === 'X') return 'Non-binary';
  return '';
}

/** Deterministic positive 31-bit FNV-1a hash (>= 1) so person IDs stay stable across queries. */
function hashPersonIdToPositiveInt(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  const masked = h & 0x7fffffff;
  return masked === 0 ? 1 : masked;
}

/**
 * Converts canonical `HubData` into WikiTree-shaped profiles (`WikiTreeData`)
 * so visualization plugins targeting WikiTree's data model work on any OAKS DataSource.
 */
export function hubToWikiTree(hub: HubData): WikiTreeData {
  const personById = new Map<string, HubPerson>();
  for (const p of hub.people) {
    personById.set(p.id, p);
  }
  const familyById = new Map<string, HubFamily>();
  for (const f of hub.families) {
    familyById.set(f.id, f);
  }
  const eventById = new Map<string, HubEvent>();
  for (const ev of hub.events ?? []) {
    eventById.set(ev.id, ev);
  }
  const placeById = new Map<string, HubPlace>();
  for (const pl of hub.places ?? []) {
    placeById.set(pl.id, pl);
  }

  // Deterministic personId -> numeric WikiTree Id stable across independent subgraph queries
  const numericIdByPersonId = new Map<string, number>();
  const ownerByNumericId = new Map<number, string>();

  const registerNumericId = (personId: string): number => {
    const existing = numericIdByPersonId.get(personId);
    if (existing !== undefined) return existing;
    let candidate: number;
    if (/^[1-9]\d*$/.test(personId)) {
      const parsed = Number(personId);
      candidate =
        Number.isSafeInteger(parsed) && parsed <= 0x7fffffff
          ? parsed
          : hashPersonIdToPositiveInt(personId);
    } else {
      candidate = hashPersonIdToPositiveInt(personId);
    }
    while (ownerByNumericId.has(candidate) && ownerByNumericId.get(candidate) !== personId) {
      candidate = (candidate % 0x7fffffff) + 1;
    }
    ownerByNumericId.set(candidate, personId);
    numericIdByPersonId.set(personId, candidate);
    return candidate;
  };

  for (const p of hub.people) {
    registerNumericId(p.id);
  }
  for (const f of hub.families) {
    if (f.partner1Id) registerNumericId(f.partner1Id);
    if (f.partner2Id) registerNumericId(f.partner2Id);
    for (const cid of f.childIds) registerNumericId(cid);
  }

  const resolveEvent = (ref: string | HubEvent): HubEvent | undefined =>
    typeof ref === 'string' ? eventById.get(ref) : ref;
  const resolvePlaceName = (ev?: HubEvent): string | undefined =>
    ev ? (ev.place?.name ?? (ev.placeId ? placeById.get(ev.placeId)?.name : undefined)) : undefined;

  const resolveParentsForFamily = (fam: HubFamily): { fatherId?: string; motherId?: string } => {
    const p1 = fam.partner1Id;
    const p2 = fam.partner2Id;
    const s1 = p1 ? personById.get(p1)?.sex : undefined;
    const s2 = p2 ? personById.get(p2)?.sex : undefined;

    if ((s1 === 'F' && s2 !== 'F') || (s2 === 'M' && s1 !== 'M')) {
      return { fatherId: p2, motherId: p1 };
    }
    return { fatherId: p1, motherId: p2 };
  };

  const mediaIndex: Record<string, string> = Object.create(null);

  // First pass: build shallow profile objects (acyclic) for every HubPerson
  const shallowById = new Map<string, WikiTreePerson>();
  for (const person of hub.people) {
    const numericId = registerNumericId(person.id);
    let birth: HubEvent | undefined;
    let death: HubEvent | undefined;
    for (const evRef of person.events) {
      const ev = resolveEvent(evRef);
      if (!ev) continue;
      if (ev.type === 'BIRT' && !birth) birth = ev;
      else if (ev.type === 'DEAT' && !death) death = ev;
    }

    const givenParts = (person.primaryName.given ?? '').trim().split(/\s+/).filter(Boolean);
    const firstName = givenParts[0];
    const middleName = givenParts.length > 1 ? givenParts.slice(1).join(' ') : undefined;
    const surname = person.primaryName.surname;

    // Scalar slots describe ONE family. Prefer birth, then untyped, then other
    // relationships; ties follow parentFamilyIds order, never completeness.
    const pedigrees = pedigreeByFamily(person);
    let selectedPedigree: string | undefined;
    let bestRank = Infinity;
    let fatherNum: number | undefined;
    let motherNum: number | undefined;
    for (const fid of person.parentFamilyIds) {
      const fam = familyById.get(fid);
      if (!fam || (!fam.partner1Id && !fam.partner2Id)) continue;
      const pedigree = pedigrees?.get(fid);
      const rank = pedigree === 'birth' ? 0 : !pedigree || pedigree === 'unknown' ? 1 : 2;
      if (rank >= bestRank) continue;
      bestRank = rank;
      selectedPedigree = pedigree;
      const { fatherId, motherId } = resolveParentsForFamily(fam);
      fatherNum = fatherId ? registerNumericId(fatherId) : undefined;
      motherNum = motherId ? registerNumericId(motherId) : undefined;
    }

    const birthDate = formatSimpleDateToWikiTree(birth?.date);
    const deathDate = formatSimpleDateToWikiTree(death?.date);
    const birthLocation = resolvePlaceName(birth);
    const deathLocation = resolvePlaceName(death);
    const gender = sexToWikiTreeGender(person.sex);

    if (person.primaryMediaId) {
      mediaIndex[person.id] = person.primaryMediaId;
    }

    const wtPerson: WikiTreePerson = {
      Id: numericId,
      Name: person.id,
      ...(firstName ? { FirstName: firstName } : {}),
      ...(middleName ? { MiddleName: middleName } : {}),
      ...(surname ? { LastNameAtBirth: surname, LastNameCurrent: surname } : {}),
      ...(person.primaryName.given ? { RealName: person.primaryName.given } : {}),
      LongName: person.primaryName.full,
      LongNamePrivate: person.primaryName.full,
      ...(person.primaryName.prefix ? { Prefix: person.primaryName.prefix } : {}),
      ...(person.primaryName.suffix ? { Suffix: person.primaryName.suffix } : {}),
      ...(person.primaryName.nickname ? { Nicknames: person.primaryName.nickname } : {}),
      ...(gender ? { Gender: gender } : {}),
      ...(birthDate ? { BirthDate: birthDate } : {}),
      ...(deathDate ? { DeathDate: deathDate } : {}),
      ...(birthDate || deathDate
        ? {
            DataStatus: {
              ...(birthDate ? { BirthDate: wikiTreeDateStatus(birth?.date) } : {}),
              ...(deathDate ? { DeathDate: wikiTreeDateStatus(death?.date) } : {}),
            },
          }
        : {}),
      ...(birthLocation ? { BirthLocation: birthLocation } : {}),
      ...(deathLocation ? { DeathLocation: deathLocation } : {}),
      ...(fatherNum !== undefined ? { Father: fatherNum } : {}),
      ...(motherNum !== undefined ? { Mother: motherNum } : {}),
      ...(fatherNum !== undefined && selectedPedigree ? { FatherPedigree: selectedPedigree } : {}),
      ...(motherNum !== undefined && selectedPedigree ? { MotherPedigree: selectedPedigree } : {}),
      ...(person.primaryMediaId ? { Photo: person.primaryMediaId } : {}),
      IsLiving: death ? 0 : 1,
    };
    shallowById.set(person.id, wtPerson);
  }

  // Second pass: attach shallow, non-circular Parents / Spouses / Children / Siblings maps
  // capped at MAX_NESTED_RELATIVES to prevent O(K^2) memory amplification on giant families.
  const people: WikiTreePerson[] = hub.people.map((person) => {
    const base = { ...shallowById.get(person.id)! };
    const parents: Record<string, WikiTreePerson> = {};
    const spouses: Record<string, WikiTreePerson> = {};
    const children: Record<string, WikiTreePerson> = {};
    const siblings: Record<string, WikiTreePerson> = {};

    let parentCount = 0;
    let siblingCount = 0;
    for (const fid of person.parentFamilyIds) {
      const fam = familyById.get(fid);
      if (!fam) continue;
      for (const pid of [fam.partner1Id, fam.partner2Id]) {
        if (!pid || parentCount >= MAX_NESTED_RELATIVES) continue;
        const pObj = shallowById.get(pid);
        if (pObj && !Object.prototype.hasOwnProperty.call(parents, String(pObj.Id))) {
          parents[String(pObj.Id)] = { ...pObj };
          parentCount++;
        }
      }
      for (const sibId of fam.childIds) {
        if (sibId === person.id || siblingCount >= MAX_NESTED_RELATIVES) continue;
        const sObj = shallowById.get(sibId);
        if (sObj && !Object.prototype.hasOwnProperty.call(siblings, String(sObj.Id))) {
          siblings[String(sObj.Id)] = { ...sObj };
          siblingCount++;
        }
      }
    }

    let spouseCount = 0;
    let childCount = 0;
    for (const fid of person.spouseFamilyIds) {
      const fam = familyById.get(fid);
      if (!fam) continue;
      let marriageEv: HubEvent | undefined;
      for (const evRef of fam.events) {
        const ev = resolveEvent(evRef);
        if (ev && ev.type === 'MARR') {
          marriageEv = ev;
          break;
        }
      }
      const marriageDate = formatSimpleDateToWikiTree(marriageEv?.date);
      const marriageLocation = resolvePlaceName(marriageEv);

      for (const pid of [fam.partner1Id, fam.partner2Id]) {
        if (!pid || pid === person.id || spouseCount >= MAX_NESTED_RELATIVES) continue;
        const spObj = shallowById.get(pid);
        if (spObj && !Object.prototype.hasOwnProperty.call(spouses, String(spObj.Id))) {
          spouses[String(spObj.Id)] = {
            ...spObj,
            ...(marriageDate
              ? {
                  marriage_date: marriageDate,
                  DataStatus: {
                    ...(spObj.DataStatus as Record<string, string>),
                    MarriageDate: wikiTreeDateStatus(marriageEv?.date),
                  },
                }
              : {}),
            ...(marriageLocation ? { marriage_location: marriageLocation } : {}),
          };
          spouseCount++;
        }
      }
      for (const cid of fam.childIds) {
        if (childCount >= MAX_NESTED_RELATIVES) continue;
        const cObj = shallowById.get(cid);
        if (cObj && !Object.prototype.hasOwnProperty.call(children, String(cObj.Id))) {
          children[String(cObj.Id)] = { ...cObj };
          childCount++;
        }
      }
    }

    if (parentCount > 0) base.Parents = parents;
    if (spouseCount > 0) base.Spouses = spouses;
    if (childCount > 0) base.Children = children;
    if (siblingCount > 0) base.Siblings = siblings;
    return base;
  });

  const hasMedia = Object.keys(mediaIndex).length > 0;
  return {
    people,
    ...(hasMedia ? { mediaIndex: { ...mediaIndex } } : {}),
  };
}

// ---------------------------------------------------------------------------
// Hub -> GEDCOM AST Converter
// ---------------------------------------------------------------------------

const GEDCOM_MONTHS = [
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MAY',
  'JUN',
  'JUL',
  'AUG',
  'SEP',
  'OCT',
  'NOV',
  'DEC',
] as const;

function sanitizeSingleLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function toGedcomPointer(id: string): string {
  const clean = id.replace(/[@#\r\n\t\s]+/g, '_').replace(/^_+|_+$/g, '');
  return `@${clean || 'UNKNOWN'}@`;
}

function makeGedcomNode(
  level: number,
  tag: string,
  data = '',
  tree: GedcomRecord[] = [],
  pointer = '',
): GedcomRecord {
  return { level, pointer, tag, data, tree };
}

function formatGedcomDateParts(parts: SimpleDateParts): string {
  const segs: string[] = [];
  if (parts.day !== undefined && parts.day >= 1 && parts.day <= 31) {
    segs.push(String(parts.day));
  }
  if (parts.month !== undefined && parts.month >= 1 && parts.month <= 12) {
    segs.push(GEDCOM_MONTHS[parts.month - 1]!);
  }
  if (parts.year !== undefined) {
    segs.push(String(parts.year));
  }
  return segs.join(' ');
}

// Only replay a recognized calendar date while all structured fields still agree.
function unchangedCalendarDate(date?: SimpleDate): string | undefined {
  const raw = date?.raw;
  if (!date || !raw || !/@#D(?:JULIAN|GREGORIAN|HEBREW|FRENCH R)@/i.test(raw)) return undefined;
  const parsed = parseGedcomDateToSimple(raw);
  const same = (a?: SimpleDateParts, b?: SimpleDateParts) =>
    a?.year === b?.year && a?.month === b?.month && a?.day === b?.day;
  return parsed &&
    parsed.qualifier === date.qualifier &&
    same(parsed, date) &&
    same(parsed.end, date.end)
    ? sanitizeSingleLine(raw)
    : undefined;
}

function formatSimpleDateToGedcom(date?: SimpleDate): string | undefined {
  if (!date) return undefined;
  const calendar = unchangedCalendarDate(date);
  if (calendar) return calendar;
  const start = formatGedcomDateParts(date);
  const end = date.end ? formatGedcomDateParts(date.end) : '';
  if (!start && date.qualifier === 'from_to' && end) return `TO ${end}`;
  if (!start) return date.raw ? sanitizeSingleLine(date.raw) || undefined : undefined;
  switch (date.qualifier) {
    case 'about':
      return `ABT ${start}`;
    case 'before':
      return `BEF ${start}`;
    case 'after':
      return `AFT ${start}`;
    case 'calculated':
      return `CAL ${start}`;
    case 'estimated':
      return `EST ${start}`;
    case 'between':
      return end ? `BET ${start} AND ${end}` : `BET ${start}`;
    case 'from_to':
      return end ? `FROM ${start} TO ${end}` : `FROM ${start}`;
    default:
      return start;
  }
}

function makeMultilineGedcomNode(
  level: number,
  tag: string,
  text: string,
  pointer = '',
): GedcomRecord {
  // This writer emits legacy NOTE records, so literal @ must not become a pointer.
  const lines = (tag === 'NOTE' ? text.replace(/@/g, '@@') : text).split(/\r?\n/);
  const children: GedcomRecord[] = lines
    .slice(1)
    .map((line) => makeGedcomNode(level + 1, 'CONT', line));
  return makeGedcomNode(level, tag, lines[0] ?? '', children, pointer);
}

/**
 * Converts canonical `HubData` into a GEDCOM AST (`GedcomData`) so plugins
 * targeting GEDCOM records work seamlessly on WikiTree, Hub, or Simple sources.
 */
export function hubToGedcom(hub: HubData): GedcomData {
  const eventById = new Map<string, HubEvent>();
  for (const ev of hub.events ?? []) {
    eventById.set(ev.id, ev);
  }
  const placeById = new Map<string, HubPlace>();
  for (const pl of hub.places ?? []) {
    placeById.set(pl.id, pl);
  }
  const citationById = new Map<string, HubCitation>();
  for (const cit of hub.citations ?? []) {
    citationById.set(cit.id, cit);
  }
  const noteById = new Map<string, HubNote>();
  for (const note of hub.notes ?? []) {
    noteById.set(note.id, note);
  }
  // Track notes that were already emitted inline so we don't duplicate them as top-level NOTE records
  const inlineEmittedNoteIds = new Set<string>();

  const resolveEvent = (ref: string | HubEvent): HubEvent | undefined =>
    typeof ref === 'string' ? eventById.get(ref) : ref;
  const resolveCitation = (ref: string | HubCitation): HubCitation | undefined =>
    typeof ref === 'string' ? citationById.get(ref) : ref;
  const resolvePlace = (ev: HubEvent): HubPlace | undefined =>
    ev.place ?? (ev.placeId ? placeById.get(ev.placeId) : undefined);

  const mediaIndex: Record<string, string> = Object.create(null);
  const trackMediaId = (mid: string, filename?: string) => {
    mediaIndex[mid] = mid;
    mediaIndex[mid.toLowerCase()] = mid;
    if (filename) {
      mediaIndex[filename.replace(/\\/g, '/').toLowerCase()] = mid;
    }
  };

  for (const m of hub.media ?? []) {
    trackMediaId(m.id, m.filename);
  }

  const buildNoteNodes = (
    refs: (string | HubNote)[] | undefined,
    level: number,
  ): GedcomRecord[] => {
    const out: GedcomRecord[] = [];
    for (const ref of refs ?? []) {
      if (typeof ref === 'string') {
        if (noteById.has(ref)) {
          out.push(makeGedcomNode(level, 'NOTE', toGedcomPointer(ref)));
        } else {
          out.push(makeMultilineGedcomNode(level, 'NOTE', ref));
        }
      } else {
        inlineEmittedNoteIds.add(ref.id);
        out.push(makeMultilineGedcomNode(level, 'NOTE', ref.text));
      }
    }
    return out;
  };

  const buildCitationNodes = (
    refs: (string | HubCitation)[] | undefined,
    level: number,
  ): GedcomRecord[] => {
    const out: GedcomRecord[] = [];
    for (const ref of refs ?? []) {
      const cit = resolveCitation(ref);
      if (!cit) continue;
      const children: GedcomRecord[] = [];
      if (cit.page) children.push(makeGedcomNode(level + 1, 'PAGE', sanitizeSingleLine(cit.page)));
      if (cit.date || cit.text) {
        const dataChildren: GedcomRecord[] = [];
        const dateStr = formatSimpleDateToGedcom(cit.date);
        if (dateStr) dataChildren.push(makeGedcomNode(level + 2, 'DATE', dateStr));
        if (cit.text) dataChildren.push(makeMultilineGedcomNode(level + 2, 'TEXT', cit.text));
        children.push(makeGedcomNode(level + 1, 'DATA', '', dataChildren));
      }
      if (cit.confidence !== undefined) {
        children.push(makeGedcomNode(level + 1, 'QUAY', String(cit.confidence)));
      }
      children.push(...buildNoteNodes(cit.notes, level + 1));
      const data = cit.sourceId
        ? toGedcomPointer(cit.sourceId)
        : sanitizeSingleLine(cit.source?.title ?? '');
      out.push(makeGedcomNode(level, 'SOUR', data, children));
    }
    return out;
  };

  const buildEventNode = (ev: HubEvent, level: number): GedcomRecord => {
    const tag = /^[A-Z0-9_]{2,15}$/.test(ev.type) ? ev.type : 'EVEN';
    const children: GedcomRecord[] = [];
    if (ev.label && ev.label !== tag) {
      children.push(makeGedcomNode(level + 1, 'TYPE', sanitizeSingleLine(ev.label)));
    }
    const dateStr = formatSimpleDateToGedcom(ev.date);
    if (dateStr) children.push(makeGedcomNode(level + 1, 'DATE', dateStr));
    const place = resolvePlace(ev);
    if (place?.name) {
      const placeChildren: GedcomRecord[] = [];
      if (place.coordinates) {
        const lat = `${place.coordinates.lat >= 0 ? 'N' : 'S'}${Math.abs(place.coordinates.lat)}`;
        const lng = `${place.coordinates.lng >= 0 ? 'E' : 'W'}${Math.abs(place.coordinates.lng)}`;
        placeChildren.push(
          makeGedcomNode(level + 2, 'MAP', '', [
            makeGedcomNode(level + 3, 'LATI', lat),
            makeGedcomNode(level + 3, 'LONG', lng),
          ]),
        );
      }
      children.push(
        makeGedcomNode(level + 1, 'PLAC', sanitizeSingleLine(place.name), placeChildren),
      );
    }
    children.push(...buildCitationNodes(ev.citations, level + 1));
    children.push(...buildNoteNodes(ev.notes, level + 1));
    for (const mid of ev.mediaIds ?? []) {
      trackMediaId(mid);
      children.push(
        makeGedcomNode(level + 1, 'OBJE', '', [
          makeGedcomNode(level + 2, 'FILE', sanitizeSingleLine(mid)),
        ]),
      );
    }
    return makeGedcomNode(
      level,
      tag,
      ev.description ? sanitizeSingleLine(ev.description) : '',
      children,
    );
  };

  const buildNameNode = (name: HubName): GedcomRecord => {
    const cleanGiven = name.given ? sanitizeSingleLine(name.given).replace(/\//g, ' ').trim() : '';
    const cleanSurname = name.surname
      ? sanitizeSingleLine(name.surname).replace(/\//g, ' ').trim()
      : '';
    const cleanSuffix = name.suffix
      ? sanitizeSingleLine(name.suffix).replace(/\//g, ' ').trim()
      : '';
    const formatted =
      cleanGiven || cleanSurname
        ? `${cleanGiven} /${cleanSurname}/${cleanSuffix ? ` ${cleanSuffix}` : ''}`.trim()
        : sanitizeSingleLine(name.full).replace(/\//g, ' ').trim();
    const children: GedcomRecord[] = [];
    if (name.type) children.push(makeGedcomNode(2, 'TYPE', sanitizeSingleLine(name.type)));
    if (name.prefix) children.push(makeGedcomNode(2, 'NPFX', sanitizeSingleLine(name.prefix)));
    if (name.given) children.push(makeGedcomNode(2, 'GIVN', sanitizeSingleLine(name.given)));
    if (name.nickname) children.push(makeGedcomNode(2, 'NICK', sanitizeSingleLine(name.nickname)));
    if (name.surname) children.push(makeGedcomNode(2, 'SURN', sanitizeSingleLine(name.surname)));
    if (name.suffix) children.push(makeGedcomNode(2, 'NSFX', sanitizeSingleLine(name.suffix)));
    return makeGedcomNode(1, 'NAME', formatted, children);
  };

  const records: GedcomRecord[] = [];

  for (const person of hub.people) {
    const tree: GedcomRecord[] = [];
    tree.push(buildNameNode(person.primaryName));
    for (const alt of person.alternateNames ?? []) {
      tree.push(buildNameNode(alt));
    }
    if (person.sex !== 'U') {
      tree.push(makeGedcomNode(1, 'SEX', person.sex));
    }

    // Track OCCU/EDUC values emitted as events so attributes don't duplicate them on round-trip
    const emittedEventTags = new Set<string>();
    for (const evRef of person.events) {
      const ev = resolveEvent(evRef);
      if (ev) {
        if (ev.description) {
          emittedEventTags.add(`${ev.type}@@${sanitizeSingleLine(ev.description)}`);
        }
        tree.push(buildEventNode(ev, 1));
      }
    }
    for (const attr of person.attributes ?? []) {
      const colonIdx = attr.type.indexOf(':');
      const rawTag = colonIdx !== -1 ? attr.type.slice(0, colonIdx) : attr.type;
      const subtype = colonIdx !== -1 ? attr.type.slice(colonIdx + 1) : '';
      const tag = /^[A-Z0-9_]{2,15}$/.test(rawTag) ? rawTag : 'FACT';
      const cleanVal = sanitizeSingleLine(attr.value);
      if (emittedEventTags.has(`${tag}@@${cleanVal}`)) continue;
      const attrChildren = buildNoteNodes(attr.notes, 2);
      if (subtype) {
        attrChildren.unshift(makeGedcomNode(2, 'TYPE', sanitizeSingleLine(subtype)));
      }
      tree.push(makeGedcomNode(1, tag, cleanVal, attrChildren));
    }
    const pedigrees = pedigreeByFamily(person);
    for (const fid of person.parentFamilyIds) {
      const pedigree = pedigrees?.get(fid);
      tree.push(
        makeGedcomNode(
          1,
          'FAMC',
          toGedcomPointer(fid),
          pedigree ? [makeGedcomNode(2, 'PEDI', sanitizeSingleLine(pedigree))] : [],
        ),
      );
    }
    for (const fid of person.spouseFamilyIds) {
      tree.push(makeGedcomNode(1, 'FAMS', toGedcomPointer(fid)));
    }
    for (const link of person.externalLinks ?? []) {
      tree.push(makeGedcomNode(1, 'WWW', sanitizeSingleLine(link.url)));
    }
    const orderedMedia = person.primaryMediaId
      ? [person.primaryMediaId, ...person.mediaIds.filter((id) => id !== person.primaryMediaId)]
      : person.mediaIds;
    for (const mid of orderedMedia) {
      trackMediaId(mid);
      tree.push(
        makeGedcomNode(1, 'OBJE', '', [makeGedcomNode(2, 'FILE', sanitizeSingleLine(mid))]),
      );
    }
    tree.push(...buildCitationNodes(person.citations, 1));
    tree.push(...buildNoteNodes(person.notes, 1));

    records.push(makeGedcomNode(0, 'INDI', '', tree, toGedcomPointer(person.id)));
  }

  for (const fam of hub.families) {
    const tree: GedcomRecord[] = [];
    if (fam.partner1Id) tree.push(makeGedcomNode(1, 'HUSB', toGedcomPointer(fam.partner1Id)));
    if (fam.partner2Id) tree.push(makeGedcomNode(1, 'WIFE', toGedcomPointer(fam.partner2Id)));
    for (const cid of fam.childIds) {
      tree.push(makeGedcomNode(1, 'CHIL', toGedcomPointer(cid)));
    }
    for (const evRef of fam.events) {
      const ev = resolveEvent(evRef);
      if (ev) tree.push(buildEventNode(ev, 1));
    }
    for (const mid of fam.mediaIds ?? []) {
      trackMediaId(mid);
      tree.push(
        makeGedcomNode(1, 'OBJE', '', [makeGedcomNode(2, 'FILE', sanitizeSingleLine(mid))]),
      );
    }
    tree.push(...buildCitationNodes(fam.citations, 1));
    tree.push(...buildNoteNodes(fam.notes, 1));
    records.push(makeGedcomNode(0, 'FAM', '', tree, toGedcomPointer(fam.id)));
  }

  for (const src of hub.sources ?? []) {
    const tree: GedcomRecord[] = [];
    if (src.title) tree.push(makeGedcomNode(1, 'TITL', sanitizeSingleLine(src.title)));
    if (src.author) tree.push(makeGedcomNode(1, 'AUTH', sanitizeSingleLine(src.author)));
    if (src.publication) tree.push(makeGedcomNode(1, 'PUBL', sanitizeSingleLine(src.publication)));
    if (src.repository) tree.push(makeGedcomNode(1, 'REPO', sanitizeSingleLine(src.repository)));
    tree.push(...buildNoteNodes(src.notes, 1));
    records.push(makeGedcomNode(0, 'SOUR', '', tree, toGedcomPointer(src.id)));
  }

  for (const note of hub.notes ?? []) {
    if (inlineEmittedNoteIds.has(note.id)) continue;
    records.push(makeMultilineGedcomNode(0, 'NOTE', note.text, toGedcomPointer(note.id)));
  }

  const hasMedia = Object.keys(mediaIndex).length > 0;
  return {
    records,
    ...(hasMedia ? { mediaIndex: { ...mediaIndex } } : {}),
  };
}

/** Converts a flattened `SimpleData` subgraph into the normalized `HubData` relational model. */
export function simpleToHub(simple: SimpleData): HubData {
  let seq = 0;
  const allEvents: HubEvent[] = [];
  const placesByName = new Map<string, HubPlace>();
  const allNotes: HubNote[] = [];

  const getOrCreatePlace = (name: string): HubPlace => {
    const existing = placesByName.get(name);
    if (existing) return existing;
    const place: HubPlace = { id: `SPL_${++seq}`, name };
    placesByName.set(name, place);
    return place;
  };

  const pushEvent = (type: string, ev: SimpleEvent): HubEvent => {
    const place = ev.place ? getOrCreatePlace(ev.place) : undefined;
    const hubEv: HubEvent = {
      id: `SE_${++seq}`,
      type,
      ...(ev.date ? { date: ev.date } : {}),
      ...(place ? { placeId: place.id, place } : {}),
      ...(ev.description ? { description: ev.description } : {}),
    };
    allEvents.push(hubEv);
    return hubEv;
  };

  const people: HubPerson[] = simple.individuals.map((ind) => {
    const events: HubEvent[] = [];
    if (ind.birth) events.push(pushEvent('BIRT', ind.birth));
    if (ind.death) events.push(pushEvent('DEAT', ind.death));
    for (const oe of ind.otherEvents ?? []) {
      events.push(pushEvent(oe.type ?? 'EVEN', oe));
    }

    const attributes: HubAttribute[] = [];
    for (const occu of ind.occupations ?? []) {
      attributes.push({ type: 'OCCU', value: occu });
    }
    for (const titl of ind.titles ?? []) {
      attributes.push({ type: 'TITL', value: titl });
    }

    const notes: HubNote[] = [];
    for (const text of ind.notes ?? []) {
      const note: HubNote = { id: `SN_${++seq}`, text };
      allNotes.push(note);
      notes.push(note);
    }

    return {
      id: ind.id,
      primaryName: { ...ind.name },
      ...(ind.alternateNames ? { alternateNames: ind.alternateNames.map((n) => ({ ...n })) } : {}),
      sex: ind.sex,
      events,
      parentFamilyIds: [...ind.famc],
      spouseFamilyIds: [...ind.fams],
      mediaIds: [...ind.mediaIds],
      ...(ind.primaryMediaId ? { primaryMediaId: ind.primaryMediaId } : {}),
      ...(attributes.length > 0 ? { attributes } : {}),
      ...(notes.length > 0 ? { notes } : {}),
      ...(ind.externalLinks ? { externalLinks: ind.externalLinks } : {}),
    };
  });

  const families: HubFamily[] = simple.families.map((fam) => {
    const events: HubEvent[] = [];
    if (fam.marriage) events.push(pushEvent('MARR', fam.marriage));
    if (fam.divorce) events.push(pushEvent('DIV', fam.divorce));
    return {
      id: fam.id,
      ...(fam.husb ? { partner1Id: fam.husb } : {}),
      ...(fam.wife ? { partner2Id: fam.wife } : {}),
      childIds: [...fam.children],
      events,
    };
  });

  const places = [...placesByName.values()];
  return {
    people,
    families,
    ...(allEvents.length > 0 ? { events: allEvents } : {}),
    ...(places.length > 0 ? { places } : {}),
    ...(allNotes.length > 0 ? { notes: allNotes } : {}),
  };
}
