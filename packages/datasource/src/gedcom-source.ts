import { unzipSync } from 'fflate';
import type {
  GedcomData,
  GedcomRecord,
  GetAncestorsParams,
  GetDescendantsParams,
  GetPeopleParams,
  SourceInfo,
  SubgraphResponse,
} from '@oaksjs/plugin/types';
import {
  getGedcomVersion,
  isGedcom7Version,
  parseGedcomDateToSimple,
  resolveGedcomExid,
  unescapeGedcomText,
  type DataSource,
  type DataSourceQueryOptions,
  type MediaAsset,
  type SearchCandidate,
} from '@oaksjs/shell';
import { parseGedcomRecords } from './gedcom-parser.js';

export { parseGedcomRecords };

/** Decoded GEDCOM text and any bundled media files extracted from a `.ged` or `.gdz` archive. */
export interface ExtractedGedcomPayload {
  gedcomText: string;
  /** Keyed by normalized case-sensitive POSIX path (e.g. `media/portrait.jpg`). */
  mediaFiles: Map<string, { mimeType: string; bytes: Uint8Array }>;
  gedcomFilename?: string;
}

/** Infers a MIME type from a media file path's extension (defaults to `'application/octet-stream'`). */
export function guessMimeTypeFromPath(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  if (lower.endsWith('.pdf')) return 'application/pdf';
  return 'application/octet-stream';
}

/**
 * Decodes raw GEDCOM bytes handling UTF-8 (with or without BOM), UTF-16LE/BE BOM,
 * and Latin-1 fallback (matching v1 spec: no custom ANSEL decoder).
 */
export function decodeGedcomBytes(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('iso-8859-1').decode(bytes);
  }
}

const MAX_GEDZIP_ENTRIES = 10_000;
const MAX_GEDZIP_UNCOMPRESSED_BYTES = 256 * 1024 * 1024;

/**
 * Loads either a plain `.ged` or a GEDZIP (`.gdz` / `.zip`, detected via `PK` magic bytes)
 * payload, extracting the GEDCOM text and companion media files via `fflate`.
 */
export function extractGedcomOrGedzip(
  input: ArrayBuffer | Uint8Array | string,
): ExtractedGedcomPayload {
  if (typeof input === 'string') {
    const text = input.startsWith('\uFEFF') ? input.slice(1) : input;
    return { gedcomText: text, mediaFiles: new Map() };
  }
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  // Check ZIP magic header "PK" (0x50 0x4B)
  if (bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    let entryCount = 0;
    let totalDeclaredBytes = 0;
    const unzipped = unzipSync(bytes, {
      filter(file) {
        entryCount += 1;
        if (entryCount > MAX_GEDZIP_ENTRIES) {
          throw new Error(`GEDZIP archive exceeds maximum entry count (${MAX_GEDZIP_ENTRIES})`);
        }
        totalDeclaredBytes += file.originalSize;
        if (totalDeclaredBytes > MAX_GEDZIP_UNCOMPRESSED_BYTES) {
          throw new Error(
            `GEDZIP archive exceeds maximum uncompressed size (${MAX_GEDZIP_UNCOMPRESSED_BYTES} bytes)`,
          );
        }
        return true;
      },
    });
    let gedcomText: string | undefined;
    let gedcomFilename: string | undefined;
    const mediaFiles = new Map<string, { mimeType: string; bytes: Uint8Array }>();
    let totalActualBytes = 0;

    for (const [rawName, fileBytes] of Object.entries(unzipped)) {
      totalActualBytes += fileBytes.byteLength;
      if (totalActualBytes > MAX_GEDZIP_UNCOMPRESSED_BYTES) {
        throw new Error(
          `GEDZIP archive exceeds maximum uncompressed size (${MAX_GEDZIP_UNCOMPRESSED_BYTES} bytes)`,
        );
      }
      if (rawName.endsWith('/')) continue; // directory entry
      const normalized = rawName.replace(/\\/g, '/').replace(/^\.\//, '');
      const lower = normalized.toLowerCase();
      if (lower.endsWith('.ged') && !gedcomText) {
        gedcomText = decodeGedcomBytes(fileBytes);
        gedcomFilename = normalized;
      } else {
        mediaFiles.set(normalized, {
          mimeType: guessMimeTypeFromPath(normalized),
          bytes: fileBytes,
        });
      }
    }
    if (!gedcomText) {
      throw new Error('GEDCOM (.ged) file not found inside GEDZIP archive');
    }
    return { gedcomText, mediaFiles, gedcomFilename };
  }

  return {
    gedcomText: decodeGedcomBytes(bytes),
    mediaFiles: new Map(),
  };
}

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

/** Appends a non-empty, non-`VOID` ID if not already present (avoids Set allocation for small arrays). */
function pushUnique(arr: string[], id: string): void {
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

/** Returns a record's trimmed value with any `CONC`/`CONT` continuation children applied. */
function fullValue(entry: GedcomRecord | undefined, gedcom7 = false): string {
  if (!entry) return '';
  const tree = entry.tree;
  // Fast path: most leaf tags (DATE, PLAC, NAME, FILE) have no CONC/CONT children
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

interface IndexedPerson {
  id: string;
  record: GedcomRecord;
  famc: string[];
  fams: string[];
  webLinks: string[];
  searchCandidate: SearchCandidate;
}

interface IndexedFamily {
  id: string;
  record: GedcomRecord;
  partners: string[];
  children: string[];
}

/** Configuration options for constructing a `GedcomDataSource`. */
export interface GedcomDataSourceOptions {
  id: string;
  label: string;
  gedcomText: string;
  mediaFiles?: Map<string, { mimeType: string; bytes: Uint8Array }>;
  /** Base URL of the GEDCOM file when loaded remotely (used to resolve relative `OBJE.FILE` paths). */
  baseUrl?: string;
  usedCorsProxy?: boolean;
  proxyOrigin?: string;
  corsProxyUrl?: string;
  allowCorsProxyFallback?: boolean;
  fetchImpl?: typeof fetch;
}

function resolveRemoteMediaUrl(rawFile: string, baseUrl?: string): string | null {
  const trimmed = rawFile.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
    } catch {
      return null;
    }
  }
  if (!baseUrl) return null;
  // Ignore Windows drive paths (e.g. C:\Users\...) or file:// URIs
  if (/^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith('\\\\') || /^file:/i.test(trimmed)) {
    return null;
  }
  try {
    const u = new URL(trimmed.replace(/\\/g, '/'), baseUrl);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

/**
 * Eager in-memory GEDCOM / GEDZIP DataSource with fast O(1) graph traversal,
 * exact generation semantics, unfetched frontier preservation, and companion/remote media lookup.
 */
export class GedcomDataSource implements DataSource<'gedcom'> {
  readonly id: string;
  readonly label: string;
  readonly nativeFormat = 'gedcom' as const;
  readonly isEager = true;
  readonly getAllScope = 'dataset';

  private readonly records: GedcomRecord[];
  private readonly gedcomVersion?: string;
  private readonly isGedcom7: boolean;
  private readonly mediaFiles: Map<string, { mimeType: string; bytes: Uint8Array }>;
  private readonly remoteMediaUrls = new Map<string, { url: string; mimeType: string }>();
  private readonly mediaIndex: Record<string, string> = Object.create(null) as Record<
    string,
    string
  >;
  private readonly persons = new Map<string, IndexedPerson>();
  private readonly families = new Map<string, IndexedFamily>();
  private readonly sharedRecords = new Map<string, GedcomRecord>();
  private readonly baseUrl?: string;
  private usedCorsProxy?: boolean;
  private proxyOrigin?: string;
  private readonly corsProxyUrl?: string;
  private readonly allowCorsProxyFallback: boolean;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GedcomDataSourceOptions) {
    this.id = options.id;
    this.label = options.label;
    this.mediaFiles = options.mediaFiles ?? new Map();
    this.baseUrl = options.baseUrl;
    this.usedCorsProxy = options.usedCorsProxy;
    this.proxyOrigin = options.proxyOrigin;
    this.corsProxyUrl = options.corsProxyUrl;
    this.allowCorsProxyFallback = options.allowCorsProxyFallback === true;
    this.fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));
    this.records = parseGedcomRecords(options.gedcomText);
    this.gedcomVersion = getGedcomVersion(this.records);
    this.isGedcom7 = isGedcom7Version(this.gedcomVersion);

    // Converters fold paths before lookup. Omit ambiguous aliases so they fall
    // back to the shared object ID or the original inline FILE spelling.
    const aliases = new Map<string, string | null>();
    for (const key of this.mediaFiles.keys()) {
      const path = key.toLowerCase();
      for (const alias of new Set([path, path.split('/').pop()!])) {
        aliases.set(alias, aliases.has(alias) ? null : key);
      }
    }
    for (const [alias, key] of aliases) {
      if (key) this.mediaIndex[alias] = key;
    }

    // Index all top-level records in a single pass per record
    for (let r = 0; r < this.records.length; r++) {
      const rec = this.records[r]!;
      const id = pointerToId(rec.pointer);
      if (!id || id === 'VOID') continue;
      if (rec.tag === 'INDI') {
        const famc: string[] = [];
        const fams: string[] = [];
        const webLinks: string[] = [];
        let nameEntry: GedcomRecord | undefined;
        let birthEv: GedcomRecord | undefined;
        let deathEv: GedcomRecord | undefined;

        const tree = rec.tree;
        for (let i = 0; i < tree.length; i++) {
          const child = tree[i]!;
          switch (child.tag) {
            case 'FAMC':
              pushUnique(famc, pointerToId(child.data));
              break;
            case 'FAMS':
              pushUnique(fams, pointerToId(child.data));
              break;
            case 'WWW': {
              const u = fullValue(child, this.isGedcom7);
              if (/^https?:\/\//i.test(u)) pushUnique(webLinks, u);
              break;
            }
            case 'EXID': {
              const resolved = resolveGedcomExid(child, this.isGedcom7);
              if (resolved?.isHttpUrl) pushUnique(webLinks, resolved.value);
              break;
            }
            // First-tag-wins for primary NAME, BIRT, and DEAT (matches `findTag` semantics)
            case 'NAME':
              if (!nameEntry) nameEntry = child;
              break;
            case 'BIRT':
              if (!birthEv) birthEv = child;
              break;
            case 'DEAT':
              if (!deathEv) deathEv = child;
              break;
            case 'OBJE': {
              // Index inline OBJE records with remote HTTP(S) FILE URLs
              const rawFile = fullValue(findTag(child.tree, 'FILE'), this.isGedcom7);
              if (rawFile) this.registerRemoteMedia(rawFile, rawFile);
              break;
            }
          }
        }

        const rawName = fullValue(nameEntry, this.isGedcom7);
        const displayName = rawName.replace(/\//g, '').replace(/\s+/g, ' ').trim();

        // First-tag-wins for DATE/PLAC even if the first occurrence is empty
        let birthDateEntry: GedcomRecord | undefined;
        let birthPlacEntry: GedcomRecord | undefined;
        if (birthEv) {
          const bTree = birthEv.tree;
          for (let i = 0; i < bTree.length; i++) {
            const sub = bTree[i]!;
            if (sub.tag === 'DATE' && !birthDateEntry) {
              birthDateEntry = sub;
            } else if (sub.tag === 'PLAC' && !birthPlacEntry) {
              birthPlacEntry = sub;
            }
          }
        }
        const birthDate = birthDateEntry
          ? parseGedcomDateToSimple(fullValue(birthDateEntry, this.isGedcom7))
          : undefined;
        const birthPlace = birthPlacEntry
          ? fullValue(birthPlacEntry, this.isGedcom7) || undefined
          : undefined;
        const deathDate = deathEv
          ? parseGedcomDateToSimple(fullValue(findTag(deathEv.tree, 'DATE'), this.isGedcom7))
          : undefined;

        this.persons.set(id, {
          id,
          record: rec,
          famc,
          fams,
          webLinks,
          searchCandidate: {
            id,
            name: displayName,
            birthYear: birthDate?.year,
            deathYear: deathDate?.year,
            birthPlace,
            source: 'local',
          },
        });
      } else if (rec.tag === 'FAM') {
        const partners: string[] = [];
        // Buffer WIFE pointers so partners always keep HUSB-before-WIFE order regardless of file order
        let wifes: string[] | undefined;
        const children: string[] = [];
        const tree = rec.tree;
        for (let i = 0; i < tree.length; i++) {
          const child = tree[i]!;
          switch (child.tag) {
            case 'HUSB':
              pushUnique(partners, pointerToId(child.data));
              break;
            case 'WIFE': {
              const wid = pointerToId(child.data);
              if (wid && wid !== 'VOID') {
                if (!wifes) wifes = [wid];
                else if (!wifes.includes(wid)) wifes.push(wid);
              }
              break;
            }
            case 'CHIL':
              pushUnique(children, pointerToId(child.data));
              break;
          }
        }
        if (wifes) {
          for (let i = 0; i < wifes.length; i++) {
            pushUnique(partners, wifes[i]!);
          }
        }
        this.families.set(id, { id, record: rec, partners, children });
      } else if (
        rec.tag === 'NOTE' ||
        (this.isGedcom7 && rec.tag === 'SNOTE') ||
        rec.tag === 'SOUR' ||
        rec.tag === 'OBJE' ||
        rec.tag === 'REPO'
      ) {
        this.sharedRecords.set(id, rec);
        if (rec.tag === 'OBJE') {
          const rawFile = fullValue(findTag(rec.tree, 'FILE'), this.isGedcom7);
          if (rawFile) {
            const matched = this.resolveMediaKey(rawFile);
            if (matched) {
              this.mediaIndex[id] = matched;
            } else {
              this.registerRemoteMedia(id, rawFile);
              this.registerRemoteMedia(rawFile, rawFile);
            }
          }
        }
      }
    }

    // Reconcile one-sided links so traversal works cleanly even on slightly imperfect GEDCOMs
    for (const fam of this.families.values()) {
      for (const pId of fam.partners) {
        const p = this.persons.get(pId);
        if (p && !p.fams.includes(fam.id)) p.fams.push(fam.id);
      }
      for (const cId of fam.children) {
        const c = this.persons.get(cId);
        if (c && !c.famc.includes(fam.id)) c.famc.push(fam.id);
      }
    }
  }

  static fromBuffer(
    id: string,
    label: string,
    buffer: ArrayBuffer | Uint8Array | string,
    meta?: {
      baseUrl?: string;
      usedCorsProxy?: boolean;
      proxyOrigin?: string;
      corsProxyUrl?: string;
      allowCorsProxyFallback?: boolean;
      fetchImpl?: typeof fetch;
    },
  ): GedcomDataSource {
    const extracted = extractGedcomOrGedzip(buffer);
    return new GedcomDataSource({
      id,
      label,
      gedcomText: extracted.gedcomText,
      mediaFiles: extracted.mediaFiles,
      baseUrl: meta?.baseUrl,
      usedCorsProxy: meta?.usedCorsProxy,
      proxyOrigin: meta?.proxyOrigin,
      corsProxyUrl: meta?.corsProxyUrl,
      allowCorsProxyFallback: meta?.allowCorsProxyFallback,
      fetchImpl: meta?.fetchImpl,
    });
  }

  get individualCount(): number {
    return this.persons.size;
  }

  getSourceInfo(): SourceInfo {
    return {
      id: this.id,
      label: this.label,
      nativeFormat: 'gedcom',
      isEager: true,
      personCount: this.persons.size,
      ...(this.usedCorsProxy ? { usedCorsProxy: true, proxyOrigin: this.proxyOrigin } : {}),
    };
  }

  async getDefaultRootPersonId(): Promise<string | null> {
    const first = this.persons.values().next().value;
    if (!first) return null;
    const isConnected = (p: IndexedPerson) => p.famc.length > 0 || p.fams.length > 0;
    const hasName = (p: IndexedPerson) => p.searchCandidate.name.length > 0;
    if (hasName(first) || isConnected(first)) {
      return first.id;
    }
    for (const person of this.persons.values()) {
      if (hasName(person) && isConnected(person)) return person.id;
    }
    for (const person of this.persons.values()) {
      if (hasName(person) || isConnected(person)) return person.id;
    }
    return first.id;
  }

  private checkAborted(signal?: AbortSignal) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
  }

  async getPeople(
    params: GetPeopleParams,
    options?: DataSourceQueryOptions,
  ): Promise<SubgraphResponse<GedcomData>> {
    this.checkAborted(options?.signal);
    const depth = Math.max(0, Math.floor(params.depth ?? 0));
    const personIds = new Set<string>();
    const familyIds = new Set<string>();

    let frontier = new Set<string>();
    for (const id of params.ids) {
      if (this.persons.has(id)) {
        personIds.add(id);
        frontier.add(id);
      }
    }

    for (let step = 0; step < depth && frontier.size > 0; step++) {
      this.checkAborted(options?.signal);
      const nextFrontier = new Set<string>();

      for (const pid of frontier) {
        const person = this.persons.get(pid);
        if (!person) continue;

        if (params.includeParents || params.includeSiblings) {
          for (const fid of person.famc) {
            const fam = this.families.get(fid);
            if (!fam) continue;
            familyIds.add(fid);
            if (params.includeParents) {
              for (const parentId of fam.partners) {
                if (this.persons.has(parentId) && !personIds.has(parentId)) {
                  personIds.add(parentId);
                  nextFrontier.add(parentId);
                }
              }
            }
            if (params.includeSiblings) {
              for (const sibId of fam.children) {
                if (this.persons.has(sibId) && !personIds.has(sibId)) {
                  personIds.add(sibId);
                  nextFrontier.add(sibId);
                }
              }
            }
          }
        }

        if (params.includeSpouses || params.includeChildren) {
          for (const fid of person.fams) {
            const fam = this.families.get(fid);
            if (!fam) continue;
            familyIds.add(fid);
            if (params.includeSpouses) {
              for (const spouseId of fam.partners) {
                if (this.persons.has(spouseId) && !personIds.has(spouseId)) {
                  personIds.add(spouseId);
                  nextFrontier.add(spouseId);
                }
              }
            }
            if (params.includeChildren) {
              for (const childId of fam.children) {
                if (this.persons.has(childId) && !personIds.has(childId)) {
                  personIds.add(childId);
                  nextFrontier.add(childId);
                }
              }
            }
          }
        }
      }

      frontier = nextFrontier;
    }

    return this.buildSubgraph(personIds, familyIds, false);
  }

  /**
   * Exact generation semantics:
   * - `generations: 0` = root only
   * - `generations: 1` = root + parents + connecting parent Family records
   * - `generations: k` = root + up to `k` ancestor generations
   */
  async getAncestors(
    params: GetAncestorsParams,
    options?: DataSourceQueryOptions,
  ): Promise<SubgraphResponse<GedcomData>> {
    this.checkAborted(options?.signal);
    const maxGen = Math.max(0, Math.floor(params.generations));
    const personIds = new Set<string>();
    const familyIds = new Set<string>();

    if (!this.persons.has(params.personId)) {
      return this.buildSubgraph(personIds, familyIds, false);
    }

    personIds.add(params.personId);
    let frontier = [params.personId];

    for (let gen = 0; gen < maxGen && frontier.length > 0; gen++) {
      this.checkAborted(options?.signal);
      const nextFrontier: string[] = [];
      for (const pid of frontier) {
        const person = this.persons.get(pid);
        if (!person) continue;
        for (const fid of person.famc) {
          const fam = this.families.get(fid);
          if (!fam) continue;
          familyIds.add(fid);
          for (const parentId of fam.partners) {
            if (this.persons.has(parentId) && !personIds.has(parentId)) {
              personIds.add(parentId);
              nextFrontier.push(parentId);
            }
          }
        }
      }
      frontier = nextFrontier;
    }

    return this.buildSubgraph(personIds, familyIds, false);
  }

  /**
   * Exact generation semantics:
   * - `generations: 0` = root only
   * - `generations: 1` = root + children + connecting spouse/child Family records and spouses
   * - `generations: k` = root + up to `k` descendant generations
   */
  async getDescendants(
    params: GetDescendantsParams,
    options?: DataSourceQueryOptions,
  ): Promise<SubgraphResponse<GedcomData>> {
    this.checkAborted(options?.signal);
    const maxGen = Math.max(0, Math.floor(params.generations));
    const personIds = new Set<string>();
    const familyIds = new Set<string>();

    if (!this.persons.has(params.personId)) {
      return this.buildSubgraph(personIds, familyIds, false);
    }

    personIds.add(params.personId);
    // A displayed spouse may later be reached by descent.
    const descended = new Set([params.personId]);
    let frontier = [params.personId];

    for (let gen = 0; gen < maxGen && frontier.length > 0; gen++) {
      this.checkAborted(options?.signal);
      const nextFrontier: string[] = [];
      for (const pid of frontier) {
        const person = this.persons.get(pid);
        if (!person) continue;
        for (const fid of person.fams) {
          const fam = this.families.get(fid);
          if (!fam) continue;
          familyIds.add(fid);
          // Include spouses needed to represent those families
          for (const partnerId of fam.partners) {
            if (this.persons.has(partnerId)) {
              personIds.add(partnerId);
            }
          }
          for (const childId of fam.children) {
            if (this.persons.has(childId) && !descended.has(childId)) {
              descended.add(childId);
              personIds.add(childId);
              nextFrontier.push(childId);
            }
          }
        }
      }
      frontier = nextFrontier;
    }

    return this.buildSubgraph(personIds, familyIds, false);
  }

  async getAll(options?: DataSourceQueryOptions): Promise<SubgraphResponse<GedcomData>> {
    this.checkAborted(options?.signal);
    return {
      format: 'gedcom',
      data: {
        records: this.records,
        mediaIndex: { ...this.mediaIndex },
        ...(this.gedcomVersion ? { gedcomVersion: this.gedcomVersion } : {}),
      },
      complete: true,
    };
  }

  private registerRemoteMedia(key: string, rawFile: string) {
    const resolved = resolveRemoteMediaUrl(rawFile, this.baseUrl);
    if (!resolved) return;
    const entry = { url: resolved, mimeType: guessMimeTypeFromPath(resolved) };
    this.remoteMediaUrls.set(key, entry);
    const lower = key.replace(/\\/g, '/').toLowerCase();
    if (!this.remoteMediaUrls.has(lower)) {
      this.remoteMediaUrls.set(lower, entry);
    }
  }

  private resolveMediaKey(rawId: string): string | null {
    const normalized = rawId.replace(/\\/g, '/').replace(/^\.\//, '');
    if (this.mediaFiles.has(normalized)) return normalized;
    const folded = normalized.toLowerCase();
    return (
      this.mediaIndex[rawId] ??
      this.mediaIndex[folded] ??
      this.mediaIndex[folded.split('/').pop()!] ??
      null
    );
  }

  private buildProxiedMediaUrl(targetUrl: string): string | null {
    if (!this.corsProxyUrl) return null;
    const prefix = this.corsProxyUrl.endsWith('/') ? this.corsProxyUrl : `${this.corsProxyUrl}/`;
    return `${prefix}${targetUrl}`;
  }

  /** Resolve only embedded GEDZIP media. Never falls back to an external FILE reference. */
  async getBundledMedia(
    mediaId: string,
    options?: DataSourceQueryOptions,
  ): Promise<MediaAsset | null> {
    this.checkAborted(options?.signal);
    const key = this.resolveMediaKey(mediaId);
    if (key) {
      const found = this.mediaFiles.get(key);
      if (found) {
        const copy = new Uint8Array(found.bytes.byteLength);
        copy.set(found.bytes);
        return { mimeType: found.mimeType, data: copy.buffer };
      }
    }

    return null;
  }

  async getMedia(mediaId: string, options?: DataSourceQueryOptions): Promise<MediaAsset | null> {
    const local = await this.getBundledMedia(mediaId, options);
    if (local) return local;
    this.checkAborted(options?.signal);
    const remote =
      this.remoteMediaUrls.get(mediaId) ??
      this.remoteMediaUrls.get(mediaId.replace(/\\/g, '/').toLowerCase());
    if (!remote) return null;

    const fetchRemote = async (targetUrl: string, proxied: boolean): Promise<MediaAsset | null> => {
      const resp = await this.fetchImpl(targetUrl, { signal: options?.signal });
      if (!resp.ok) return null;
      const headerMime = resp.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
      if (headerMime === 'text/html' || headerMime === 'application/xhtml+xml') {
        return null;
      }
      const mimeType =
        headerMime && headerMime !== 'application/octet-stream' ? headerMime : remote.mimeType;
      return {
        mimeType,
        data: await resp.arrayBuffer(),
        ...(proxied ? { usedCorsProxy: true } : {}),
      };
    };

    if (this.usedCorsProxy) {
      const proxiedUrl = this.buildProxiedMediaUrl(remote.url);
      if (proxiedUrl) {
        try {
          return await fetchRemote(proxiedUrl, true);
        } catch (err) {
          if (options?.signal?.aborted) throw err;
          return null;
        }
      }
    }

    try {
      const direct = await fetchRemote(remote.url, false);
      if (direct) return direct;
    } catch (err) {
      if (options?.signal?.aborted) throw err;
    }

    if (this.allowCorsProxyFallback) {
      const proxiedUrl = this.buildProxiedMediaUrl(remote.url);
      if (proxiedUrl) {
        try {
          const proxied = await fetchRemote(proxiedUrl, true);
          if (proxied) {
            this.usedCorsProxy = true;
            try {
              this.proxyOrigin = new URL(this.corsProxyUrl!).origin;
            } catch {
              this.proxyOrigin = this.corsProxyUrl;
            }
            return proxied;
          }
        } catch (err) {
          if (options?.signal?.aborted) throw err;
        }
      }
    }

    return null;
  }

  getPersonUrl(_personId: string): string | null {
    return null;
  }

  getPersonWebLinks(personId: string): string[] {
    return this.persons.get(personId)?.webLinks ?? [];
  }

  getSearchablePeople(): SearchCandidate[] {
    return Array.from(this.persons.values(), (p) => p.searchCandidate);
  }

  dispose(): void {
    // Pure in-memory; GC handles cleanup
  }

  private buildSubgraph(
    personIds: ReadonlySet<string>,
    familyIds: ReadonlySet<string>,
    complete: boolean,
  ): SubgraphResponse<GedcomData> {
    const out: GedcomRecord[] = [];
    const referencedShared = new Set<string>();

    // Allocation-free equivalent of `/^@([^@#][^@]*)@$/` (excludes `@#...` calendar escapes)
    const collectRefs = (rec: GedcomRecord) => {
      const raw = rec.data;
      if (raw && raw.indexOf('@') !== -1) {
        const trimmed = raw.trim();
        const tLen = trimmed.length;
        if (
          tLen > 2 &&
          trimmed.charCodeAt(0) === 64 && // leading '@'
          trimmed.charCodeAt(tLen - 1) === 64 && // trailing '@'
          trimmed.charCodeAt(1) !== 35 && // not '@#...'
          trimmed.indexOf('@', 1) === tLen - 1 // no internal '@'
        ) {
          const refId = trimmed.slice(1, -1);
          const target = this.sharedRecords.get(refId);
          // In GEDCOM 7 NOTE contains literal text; only SNOTE points at shared notes.
          const noteMatch = this.isGedcom7
            ? rec.tag !== 'NOTE' && (target?.tag === 'SNOTE') === (rec.tag === 'SNOTE')
            : true;
          if (target && noteMatch && !referencedShared.has(refId)) {
            referencedShared.add(refId);
            collectRefs(target);
          }
        }
      }
      const tree = rec.tree;
      for (let i = 0; i < tree.length; i++) {
        collectRefs(tree[i]!);
      }
    };

    for (const pid of personIds) {
      const p = this.persons.get(pid);
      if (p) {
        out.push(p.record);
        collectRefs(p.record);
      }
    }
    for (const fid of familyIds) {
      const f = this.families.get(fid);
      if (f) {
        out.push(f.record);
        collectRefs(f.record);
      }
    }
    for (const sid of referencedShared) {
      const s = this.sharedRecords.get(sid);
      if (s) out.push(s);
    }

    return {
      format: 'gedcom',
      data: {
        records: out,
        mediaIndex: { ...this.mediaIndex },
        ...(this.gedcomVersion ? { gedcomVersion: this.gedcomVersion } : {}),
      },
      complete,
    };
  }
}
