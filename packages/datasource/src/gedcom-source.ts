import { unzipSync } from 'fflate';
import { parse as parseGedcomRaw } from 'parse-gedcom';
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
  parseGedcomDateToSimple,
  type DataSource,
  type DataSourceQueryOptions,
  type MediaAsset,
  type SearchCandidate,
} from '@oaksjs/shell';

/** Decoded GEDCOM text and any bundled media files extracted from a `.ged` or `.gdz` archive. */
export interface ExtractedGedcomPayload {
  gedcomText: string;
  /** Keyed by normalized lowercase POSIX path (e.g. `media/portrait.jpg`). */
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
    const unzipped = unzipSync(bytes);
    let gedcomText: string | undefined;
    let gedcomFilename: string | undefined;
    const mediaFiles = new Map<string, { mimeType: string; bytes: Uint8Array }>();

    for (const [rawName, fileBytes] of Object.entries(unzipped)) {
      if (rawName.endsWith('/')) continue; // directory entry
      const normalized = rawName.replace(/\\/g, '/').replace(/^\.\//, '');
      const lower = normalized.toLowerCase();
      if (lower.endsWith('.ged') && !gedcomText) {
        gedcomText = decodeGedcomBytes(fileBytes);
        gedcomFilename = normalized;
      } else {
        mediaFiles.set(lower, {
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

function pointerToId(raw: string | undefined): string {
  const s = (raw ?? '').trim();
  if (s.startsWith('@') && s.endsWith('@') && s.length > 2) {
    return s.slice(1, -1);
  }
  return s;
}

function findTag(tree: readonly GedcomRecord[] | undefined, tag: string): GedcomRecord | undefined {
  return tree?.find((e) => e.tag === tag);
}

function findTags(tree: readonly GedcomRecord[] | undefined, tag: string): GedcomRecord[] {
  return tree ? tree.filter((e) => e.tag === tag) : [];
}

function fullValue(entry: GedcomRecord | undefined): string {
  if (!entry) return '';
  let text = entry.data ?? '';
  for (const child of entry.tree ?? []) {
    if (child.tag === 'CONC') text += child.data ?? '';
    else if (child.tag === 'CONT') text += `\n${child.data ?? ''}`;
  }
  return text.trim();
}

/** Parses a GEDCOM string into level-0 `GedcomRecord` AST nodes, throwing on invalid input. */
export function parseGedcomRecords(gedcomText: string): GedcomRecord[] {
  const normalized = (gedcomText.startsWith('\uFEFF') ? gedcomText.slice(1) : gedcomText).replace(
    /\r\n?/g,
    '\n',
  );
  const firstLine = normalized.split('\n').find((l) => l.trim() !== '');
  if (
    firstLine !== undefined &&
    !/^\s*0 (?:@[^@]+@ )?[A-Za-z_][A-Za-z0-9_]*(?:\s|$)/.test(firstLine)
  ) {
    throw new Error('Invalid GEDCOM: expected level-0 record such as "0 HEAD"');
  }
  const parsed = parseGedcomRaw(normalized) as GedcomRecord[];
  if (firstLine !== undefined && parsed.length === 0) {
    throw new Error('Invalid GEDCOM: parser produced no records');
  }
  return parsed;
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

  private readonly records: GedcomRecord[];
  private readonly mediaFiles: Map<string, { mimeType: string; bytes: Uint8Array }>;
  private readonly remoteMediaUrls = new Map<string, { url: string; mimeType: string }>();
  private readonly mediaIndex: Record<string, string> = {};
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

    // Index companion media by full normalized path and basename fallback
    const basenameCounts = new Map<string, number>();
    for (const key of this.mediaFiles.keys()) {
      const base = key.split('/').pop() ?? key;
      basenameCounts.set(base, (basenameCounts.get(base) ?? 0) + 1);
    }
    for (const key of this.mediaFiles.keys()) {
      this.mediaIndex[key] = key;
      const base = key.split('/').pop() ?? key;
      if (basenameCounts.get(base) === 1 && !this.mediaIndex[base]) {
        this.mediaIndex[base] = key;
      }
    }

    // Index all top-level records
    for (const rec of this.records) {
      const id = pointerToId(rec.pointer);
      if (!id || id === 'VOID') continue;
      if (rec.tag === 'INDI') {
        const famc = Array.from(
          new Set(
            findTags(rec.tree, 'FAMC')
              .map((t) => pointerToId(t.data))
              .filter((fid) => fid && fid !== 'VOID'),
          ),
        );
        const fams = Array.from(
          new Set(
            findTags(rec.tree, 'FAMS')
              .map((t) => pointerToId(t.data))
              .filter((fid) => fid && fid !== 'VOID'),
          ),
        );
        const webLinks = findTags(rec.tree, 'WWW')
          .map((t) => fullValue(t))
          .filter((u) => /^https?:\/\//i.test(u));

        const nameEntry = findTag(rec.tree, 'NAME');
        const rawName = fullValue(nameEntry);
        const displayName = rawName.replace(/\//g, '').replace(/\s+/g, ' ').trim() || id;
        const birthEv = findTag(rec.tree, 'BIRT');
        const deathEv = findTag(rec.tree, 'DEAT');
        const birthDate = parseGedcomDateToSimple(fullValue(findTag(birthEv?.tree, 'DATE')));
        const deathDate = parseGedcomDateToSimple(fullValue(findTag(deathEv?.tree, 'DATE')));
        const birthPlace = fullValue(findTag(birthEv?.tree, 'PLAC')) || undefined;

        // Index any inline OBJE records with remote HTTP(S) FILE URLs
        for (const objeTag of findTags(rec.tree, 'OBJE')) {
          const rawFile = fullValue(findTag(objeTag.tree, 'FILE'));
          if (rawFile) this.registerRemoteMedia(rawFile, rawFile);
        }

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
        const partners = Array.from(
          new Set([
            ...findTags(rec.tree, 'HUSB').map((t) => pointerToId(t.data)),
            ...findTags(rec.tree, 'WIFE').map((t) => pointerToId(t.data)),
          ]).values(),
        ).filter((pid) => pid && pid !== 'VOID');
        const children = Array.from(
          new Set(findTags(rec.tree, 'CHIL').map((t) => pointerToId(t.data))),
        ).filter((pid) => pid && pid !== 'VOID');
        this.families.set(id, { id, record: rec, partners, children });
      } else if (rec.tag === 'NOTE' || rec.tag === 'SOUR' || rec.tag === 'OBJE') {
        this.sharedRecords.set(id, rec);
        if (rec.tag === 'OBJE') {
          const rawFile = fullValue(findTag(rec.tree, 'FILE'));
          const fileVal = rawFile.replace(/\\/g, '/').toLowerCase();
          if (fileVal) {
            const matched = this.resolveMediaKey(fileVal);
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
    const first = this.persons.keys().next().value;
    return first ?? null;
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
            if (this.persons.has(childId) && !personIds.has(childId)) {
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
    const normalized = rawId.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
    if (this.mediaFiles.has(normalized)) return normalized;
    if (this.mediaIndex[normalized] && this.mediaFiles.has(this.mediaIndex[normalized]!)) {
      return this.mediaIndex[normalized]!;
    }
    if (this.mediaIndex[rawId] && this.mediaFiles.has(this.mediaIndex[rawId]!)) {
      return this.mediaIndex[rawId]!;
    }
    const base = normalized.split('/').pop() ?? normalized;
    if (this.mediaIndex[base] && this.mediaFiles.has(this.mediaIndex[base]!)) {
      return this.mediaIndex[base]!;
    }
    return null;
  }

  private buildProxiedMediaUrl(targetUrl: string): string | null {
    if (!this.corsProxyUrl) return null;
    const prefix = this.corsProxyUrl.endsWith('/') ? this.corsProxyUrl : `${this.corsProxyUrl}/`;
    return `${prefix}${targetUrl}`;
  }

  async getMedia(mediaId: string, options?: DataSourceQueryOptions): Promise<MediaAsset | null> {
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

    const remote =
      this.remoteMediaUrls.get(mediaId) ??
      this.remoteMediaUrls.get(mediaId.replace(/\\/g, '/').toLowerCase());
    if (!remote) return null;

    const fetchRemote = async (targetUrl: string, proxied: boolean): Promise<MediaAsset | null> => {
      const resp = await this.fetchImpl(targetUrl, { signal: options?.signal });
      if (!resp.ok) return null;
      const headerMime = resp.headers.get('content-type')?.split(';')[0]?.trim();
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

    const collectRefs = (rec: GedcomRecord) => {
      const m = /^@([^@#][^@]*)@$/.exec((rec.data ?? '').trim());
      if (m && this.sharedRecords.has(m[1]!)) {
        referencedShared.add(m[1]!);
      }
      for (const child of rec.tree) {
        collectRefs(child);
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
      },
      complete,
    };
  }
}
