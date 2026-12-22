import type {
  ExternalLink,
  GetAncestorsParams,
  GetDescendantsParams,
  GetPeopleParams,
  HubAttribute,
  HubData,
  HubEvent,
  HubFamily,
  HubMedia,
  HubName,
  HubNote,
  HubPerson,
  HubPlace,
  Sex,
  SimpleDate,
  SimpleDateParts,
  SimpleDateQualifier,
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

// ---------------------------------------------------------------------------
// Gramps JSON Wire Types (Gramps Web API / Gramps Desktop JSON subset)
// ---------------------------------------------------------------------------

/** Gramps typed object wrapper (`{ string?: string, value?: number }`) or plain string. */
export type GrampsTypeValue = string | { string?: string; value?: number };

export interface GrampsSurname {
  surname?: string;
  prefix?: string;
  connector?: string;
  primary?: boolean;
}

export interface GrampsName {
  type?: GrampsTypeValue;
  first_name?: string;
  surname_list?: GrampsSurname[];
  suffix?: string;
  title?: string;
  nick?: string;
  call?: string;
}

export interface GrampsDateObject {
  dateval?: number[];
  modifier?: number;
  quality?: number;
  text?: string;
  calendar?: number;
}

export interface GrampsEventRef {
  ref: string;
  role?: GrampsTypeValue;
}

export interface GrampsMediaRef {
  ref: string;
  rect?: [number, number, number, number] | number[];
}

export interface GrampsAttribute {
  type?: GrampsTypeValue;
  value?: string;
  note_list?: string[];
}

export interface GrampsUrl {
  path?: string;
  desc?: string;
  type?: GrampsTypeValue;
}

export interface GrampsProfileSummary {
  name_given?: string;
  name_surname?: string;
  birth?: { date?: string; place?: string };
  death?: { date?: string; place?: string };
}

export interface GrampsPlace {
  handle: string;
  gramps_id?: string;
  title?: string;
  name?: string | { value?: string };
  lat?: string | number;
  long?: string | number;
}

export interface GrampsNote {
  handle: string;
  gramps_id?: string;
  type?: GrampsTypeValue;
  text?: string | { string?: string };
}

export interface GrampsMedia {
  handle: string;
  gramps_id?: string;
  desc?: string;
  mime?: string;
  path?: string;
}

export interface GrampsEvent {
  handle: string;
  gramps_id?: string;
  type?: GrampsTypeValue;
  date?: GrampsDateObject | string | null;
  place?: string | null;
  description?: string;
  note_list?: string[];
  media_list?: GrampsMediaRef[];
}

export interface GrampsFamily {
  handle: string;
  gramps_id?: string;
  father_handle?: string | null;
  mother_handle?: string | null;
  child_ref_list?: Array<{ ref: string; frel?: GrampsTypeValue; mrel?: GrampsTypeValue }>;
  event_ref_list?: GrampsEventRef[];
  note_list?: string[];
  media_list?: GrampsMediaRef[];
  extended?: GrampsExtendedPayload;
}

export interface GrampsPerson {
  handle: string;
  gramps_id?: string;
  gender?: number | string;
  primary_name?: GrampsName;
  alternate_names?: GrampsName[];
  family_list?: string[];
  parent_family_list?: string[];
  event_ref_list?: GrampsEventRef[];
  media_list?: GrampsMediaRef[];
  note_list?: string[];
  attribute_list?: GrampsAttribute[];
  urls?: GrampsUrl[];
  profile?: GrampsProfileSummary;
  extended?: GrampsExtendedPayload;
}

export interface GrampsExtendedPayload {
  people?: GrampsPerson[];
  families?: GrampsFamily[];
  parent_families?: GrampsFamily[];
  events?: GrampsEvent[];
  places?: GrampsPlace[];
  notes?: GrampsNote[];
  media?: GrampsMedia[];
}

export interface GrampsMetadataResponse {
  gramps_version?: string;
  bridge?: {
    version: number;
    format?: 'gedcom' | 'json';
    events?: boolean;
    select?: boolean;
    edit?: boolean;
  };
  tree_name?: string;
  person_count?: number;
  default_root_id?: string | null;
  database?: {
    title?: string;
    counts?: {
      people?: number;
    };
  };
}

/** Configuration options for constructing a `GrampsDataSource`. */
export interface GrampsDataSourceOptions {
  /** Base URL of the Gramps Web instance or local Gramps Desktop bridge (e.g. `http://127.0.0.1:54321/s/<token>`). */
  baseUrl: string;
  /** API path prefix relative to `baseUrl`. Defaults to `'/api'` unless `baseUrl` already ends with `/api`. */
  apiPrefix?: string;
  /** Reuse the response when the host already probed the metadata endpoint. */
  initialMetadata?: GrampsMetadataResponse;
  /** Optional initial root person Gramps ID or handle. */
  rootPersonId?: string | null;
  /** Display label override. */
  label?: string;
  /** Optional Bearer token for authenticated Gramps Web instances. */
  authToken?: string;
  /**
   * Optional URL template for `getPersonUrl(personId)` using `{id}` placeholder.
   * Must be public: the result appears in Hub links. Loopback defaults to no link; other hosts use `${origin}/person/{id}`.
   */
  personUrlTemplate?: string;
  /** Default ancestor generations for bounded `getAll`. Default `4`. */
  defaultGetAllAncestors?: number;
  /** Default descendant generations for bounded `getAll`. Default `3`. */
  defaultGetAllDescendants?: number;
  /** Custom `fetch` implementation (useful for tests or custom credentials). */
  fetchImpl?: typeof fetch;
}

// ---------------------------------------------------------------------------
// Conversion Helpers
// ---------------------------------------------------------------------------

function extractTypeString(val: GrampsTypeValue | undefined): string {
  if (!val) return '';
  if (typeof val === 'string') return val.trim();
  return (val.string ?? '').trim();
}

// Older producers omit roles. Explicit non-primary participation belongs to
// the reference, not the shared event, and must never become a personal vital.
function participationRole({ role }: GrampsEventRef): string | undefined {
  if (role == null) return undefined;
  const name = extractTypeString(role);
  if (name) return name.toLowerCase() === 'primary' ? undefined : name;
  const code = typeof role === 'object' ? role.value : undefined;
  return code === 1 ? undefined : String(code ?? 'Unknown');
}

function parseGrampsSex(gender: number | string | undefined): Sex {
  if (gender === 1 || gender === 'M' || gender === 'male' || gender === 'Male') return 'M';
  if (gender === 0 || gender === 'F' || gender === 'female' || gender === 'Female') return 'F';
  if (gender === 3 || gender === 'X' || gender === 'other' || gender === 'Other') return 'X';
  return 'U';
}

function normalizeEventType(rawType: string): string {
  const lower = rawType.trim().toLowerCase();
  switch (lower) {
    case 'birth':
      return 'BIRT';
    case 'death':
      return 'DEAT';
    case 'burial':
      return 'BURI';
    case 'cremation':
      return 'CREM';
    case 'baptism':
      return 'BAPM';
    case 'christening':
      return 'CHR';
    case 'marriage':
      return 'MARR';
    case 'divorce':
      return 'DIV';
    case 'engagement':
      return 'ENGA';
    case 'occupation':
      return 'OCCU';
    case 'residence':
      return 'RESI';
    case 'education':
      return 'EDUC';
    case 'emigration':
      return 'EMIG';
    case 'immigration':
      return 'IMMI';
    case 'census':
      return 'CENS';
    default:
      return rawType.trim() || 'EVEN';
  }
}

function datePartsFromTriplet(day?: number, month?: number, year?: number): SimpleDateParts {
  const parts: SimpleDateParts = {};
  if (typeof year === 'number' && year !== 0) parts.year = year;
  if (typeof month === 'number' && month >= 1 && month <= 12) parts.month = month;
  if (typeof day === 'number' && day >= 1 && day <= 31) parts.day = day;
  return parts;
}

/** Converts a Gramps date object or raw date string into an OAKS `SimpleDate`. */
export function parseGrampsDate(
  raw: GrampsDateObject | string | null | undefined,
): SimpleDate | undefined {
  if (!raw) return undefined;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    return parseGedcomDateToSimple(trimmed);
  }

  const dv = Array.isArray(raw.dateval) ? raw.dateval : [];
  const mod = raw.modifier ?? 0;
  const qual = raw.quality ?? 0;
  const text = typeof raw.text === 'string' && raw.text.trim() ? raw.text.trim() : undefined;

  // MOD_TEXTONLY = 6
  if (mod === 6 || dv.length === 0) {
    return text ? (parseGedcomDateToSimple(text) ?? { raw: text }) : undefined;
  }

  const start = datePartsFromTriplet(dv[0], dv[1], dv[2]);
  const hasStart = start.year !== undefined || start.month !== undefined || start.day !== undefined;

  let qualifier: SimpleDateQualifier | undefined;
  if (mod === 1) qualifier = 'before';
  else if (mod === 2) qualifier = 'after';
  else if (mod === 3) qualifier = 'about';
  else if (mod === 4) qualifier = 'between';
  else if (mod === 5) qualifier = 'from_to';
  else if (qual === 1) qualifier = 'estimated';
  else if (qual === 2) qualifier = 'calculated';
  else if (hasStart) qualifier = 'exact';

  let end: SimpleDateParts | undefined;
  if ((mod === 4 || mod === 5) && dv.length >= 7) {
    const endParts = datePartsFromTriplet(dv[4], dv[5], dv[6]);
    if (endParts.year !== undefined || endParts.month !== undefined || endParts.day !== undefined) {
      end = endParts;
    }
  }

  if (!hasStart && !end && !text) return undefined;
  return {
    ...start,
    ...(qualifier ? { qualifier } : {}),
    ...(end ? { end } : {}),
    ...(text ? { raw: text } : {}),
  };
}

function grampsNameToHub(name: GrampsName | undefined, profile?: GrampsProfileSummary): HubName {
  if (!name) {
    const given = profile?.name_given?.trim() || undefined;
    const surname = profile?.name_surname?.trim() || undefined;
    const full = [given, surname].filter(Boolean).join(' ') || 'Unknown';
    return {
      ...(given ? { given } : {}),
      ...(surname ? { surname } : {}),
      full,
    };
  }

  const given = name.first_name?.trim() || undefined;
  const surnames = Array.isArray(name.surname_list) ? name.surname_list : [];
  const primarySurnameObj = surnames.find((s) => s.primary) ?? surnames[0];
  const surnameParts = surnames
    .map((s) => [s.prefix?.trim(), s.surname?.trim()].filter(Boolean).join(' '))
    .filter(Boolean);
  const surname =
    surnameParts.length > 0
      ? surnameParts.join(' ')
      : primarySurnameObj?.surname?.trim() || undefined;
  const prefix = name.title?.trim() || undefined;
  const suffix = name.suffix?.trim() || undefined;
  const nickname = name.nick?.trim() || name.call?.trim() || undefined;
  const type = extractTypeString(name.type) || undefined;
  const full = [prefix, given, surname, suffix].filter(Boolean).join(' ') || 'Unknown';

  return {
    ...(type ? { type } : {}),
    ...(given ? { given } : {}),
    ...(surname ? { surname } : {}),
    ...(prefix ? { prefix } : {}),
    ...(suffix ? { suffix } : {}),
    ...(nickname ? { nickname } : {}),
    full,
  };
}

function encodeMediaRefId(ref: GrampsMediaRef): string {
  const rect = ref.rect;
  if (
    Array.isArray(rect) &&
    rect.length === 4 &&
    rect.every((n) => typeof n === 'number' && Number.isFinite(n)) &&
    !(rect[0] === 0 && rect[1] === 0 && rect[2] === 100 && rect[3] === 100) &&
    !(rect[0] === 0 && rect[1] === 0 && rect[2] === 0 && rect[3] === 0)
  ) {
    return `${ref.ref}@${rect[0]},${rect[1]},${rect[2]},${rect[3]}`;
  }
  return ref.ref;
}

function parseMediaRefId(mediaId: string): {
  handle: string;
  rect?: [number, number, number, number];
} {
  const atIdx = mediaId.indexOf('@');
  if (atIdx <= 0) return { handle: mediaId };
  const handle = mediaId.slice(0, atIdx);
  const nums = mediaId
    .slice(atIdx + 1)
    .split(',')
    .map((s) => Number(s.trim()));
  if (nums.length === 4 && nums.every((n) => Number.isFinite(n))) {
    return { handle, rect: [nums[0]!, nums[1]!, nums[2]!, nums[3]!] };
  }
  return { handle: mediaId };
}

function isLoopbackHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
}

function normalizeBaseUrl(raw: string): {
  baseUrl: string;
  apiBaseUrl: string;
  origin: string;
  hostname: string;
} {
  const trimmed = raw.trim().replace(/\/+$/, '');
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported Gramps URL protocol "${parsed.protocol}"`);
  }
  const baseUrl = trimmed;
  const apiBaseUrl = /\/api$/i.test(baseUrl) ? baseUrl : `${baseUrl}/api`;
  return { baseUrl, apiBaseUrl, origin: parsed.origin, hostname: parsed.hostname };
}

// ---------------------------------------------------------------------------
// GrampsDataSource
// ---------------------------------------------------------------------------

let nextSourceId = 0;

// Do not pass through browser/network messages, status text, JSON snippets or
// caller-supplied abort reasons: any of them may contain the bridge session URL.
function throwIfCancelled(signal?: AbortSignal, error?: unknown): void {
  if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
    throw new DOMException('Gramps request aborted', 'AbortError');
  }
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'status' in error && error.status === 404;
}

function validateList(list: GrampsPerson[]): void {
  if (!Array.isArray(list) || list.some((p) => !p?.handle?.trim()))
    throw new Error('Invalid Gramps person list');
}

/**
 * Lazy OAKS `DataSource<'hub'>` backed by the Gramps Web API or a local
 * Gramps Desktop bridge implementing the same JSON subset.
 *
 * Emits normalized `HubData` (`nativeFormat: 'hub'`), which `@oaksjs/shell`
 * automatically converts to `simple`, `gedcom`, or `wikitree` for any plugin.
 */
export class GrampsDataSource implements DataSource<'hub'> {
  readonly id: string;
  readonly nativeFormat = 'hub' as const;
  readonly isEager = false;

  private readonly apiBaseUrl: string;
  private readonly authToken?: string;
  private readonly personUrlTemplate: string;
  private readonly defaultGetAllAncestors: number;
  private readonly defaultGetAllDescendants: number;
  private readonly fetchImpl: typeof fetch;

  private _label: string;
  private personCount?: number;
  private preferredRootId: string | null;
  private discoveredDefaultRootId: string | null | undefined = undefined;
  private metadataLoaded = false;
  private readonly detailed = new Set<string>();
  // Different cancellation scopes must not cancel one another's reads.
  private readonly pending = new Map<
    AbortSignal | undefined,
    Map<string, Promise<GrampsPerson | null>>
  >();

  // Caches keyed by Gramps handle (and secondary index from gramps_id -> handle)
  private readonly peopleByHandle = new Map<string, GrampsPerson>();
  private readonly handleByPersonId = new Map<string, string>();
  private readonly familiesByHandle = new Map<string, GrampsFamily>();
  private readonly handleByFamilyId = new Map<string, string>();
  private readonly eventsByHandle = new Map<string, GrampsEvent>();
  private readonly placesByHandle = new Map<string, GrampsPlace>();
  private readonly notesByHandle = new Map<string, GrampsNote>();
  private readonly mediaByHandle = new Map<string, GrampsMedia>();

  constructor(options: GrampsDataSourceOptions) {
    const { baseUrl, apiBaseUrl, origin, hostname } = normalizeBaseUrl(options.baseUrl);

    if (options.apiPrefix !== undefined) {
      const prefix = options.apiPrefix.trim().replace(/\/+$/, '');
      this.apiBaseUrl = prefix ? `${baseUrl}/${prefix.replace(/^\/+/, '')}` : baseUrl;
    } else {
      this.apiBaseUrl = apiBaseUrl;
    }
    this.id = `gramps:${++nextSourceId}`;
    this._label = options.label?.trim() || (isLoopbackHostname(hostname) ? 'Gramps' : hostname);
    this.authToken = options.authToken?.trim() || undefined;
    this.preferredRootId = options.rootPersonId?.trim() || null;
    this.personUrlTemplate =
      options.personUrlTemplate?.trim() ||
      (isLoopbackHostname(hostname) ? '' : `${origin}/person/{id}`);
    this.defaultGetAllAncestors = Math.max(0, options.defaultGetAllAncestors ?? 4);
    this.defaultGetAllDescendants = Math.max(0, options.defaultGetAllDescendants ?? 3);
    this.fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));
    if (options.initialMetadata) this.applyMetadata(options.initialMetadata);
  }

  get label(): string {
    return this._label;
  }

  getSourceInfo(): SourceInfo {
    return {
      id: this.id,
      label: this._label,
      nativeFormat: this.nativeFormat,
      isEager: this.isEager,
      ...(this.personCount !== undefined ? { personCount: this.personCount } : {}),
    };
  }

  private applyMetadata(meta: GrampsMetadataResponse): void {
    if (!meta || typeof meta !== 'object' || Array.isArray(meta))
      throw new Error('Invalid Gramps metadata');
    const title = meta.tree_name?.trim() || meta.database?.title?.trim();
    if (title) this._label = title;
    const count = meta.person_count ?? meta.database?.counts?.people;
    if (typeof count === 'number' && Number.isFinite(count)) this.personCount = count;
    if (meta.default_root_id?.trim()) this.discoveredDefaultRootId = meta.default_root_id.trim();
    this.metadataLoaded = true;
  }

  async loadMetadata(options?: DataSourceQueryOptions): Promise<void> {
    throwIfCancelled(options?.signal);
    if (this.metadataLoaded) return;
    try {
      this.applyMetadata(
        await this.fetchJson<GrampsMetadataResponse>('/metadata/', options?.signal),
      );
    } catch (error) {
      if (!isMissing(error)) throw error;
      this.metadataLoaded = true; // The endpoint is optional.
    }
  }

  async getDefaultRootPersonId(options?: DataSourceQueryOptions): Promise<string | null> {
    throwIfCancelled(options?.signal);
    if (this.preferredRootId) return this.preferredRootId;
    await this.loadMetadata(options);
    if (this.discoveredDefaultRootId !== undefined) return this.discoveredDefaultRootId;
    const list = await this.fetchJson<GrampsPerson[]>(
      '/people/?pagesize=1&profile=self',
      options?.signal,
    );
    validateList(list);
    const first = list[0];
    if (first) this.ingestPerson(first);
    this.discoveredDefaultRootId = first ? this.canonicalPersonId(first) : null;
    return this.discoveredDefaultRootId;
  }

  async getPeople(
    params: GetPeopleParams,
    options?: DataSourceQueryOptions,
  ): Promise<SubgraphResponse<HubData>> {
    const depth = Math.max(0, params.depth ?? 0);
    const includeParents = Boolean(params.includeParents);
    const includeSpouses = Boolean(params.includeSpouses);
    const includeChildren = Boolean(params.includeChildren);
    const includeSiblings = Boolean(params.includeSiblings);

    const visitedPeople = new Set<string>();
    const visitedFamilies = new Set<string>();
    let frontier = new Set<string>();

    for (const rawId of params.ids) {
      const person = await this.resolvePerson(rawId, options?.signal);
      if (person) {
        visitedPeople.add(person.handle);
        frontier.add(person.handle);
      }
    }

    for (let step = 0; step < depth && frontier.size > 0; step++) {
      const nextFrontier = new Set<string>();
      const familyHandlesToLoad = new Set<string>();

      for (const handle of frontier) {
        const person = this.peopleByHandle.get(handle);
        if (!person) continue;
        if (includeParents || includeSiblings) {
          for (const fh of person.parent_family_list ?? []) {
            familyHandlesToLoad.add(fh);
          }
        }
        if (includeSpouses || includeChildren) {
          for (const fh of person.family_list ?? []) {
            familyHandlesToLoad.add(fh);
          }
        }
      }

      const loadedFamilies = await this.loadFamilies([...familyHandlesToLoad], options?.signal);
      const personHandlesToLoad = new Set<string>();

      for (const fam of loadedFamilies) {
        visitedFamilies.add(fam.handle);
        const isParentFamOfFrontier = (fam.child_ref_list ?? []).some((c) => frontier.has(c.ref));
        const isSpouseFamOfFrontier =
          (fam.father_handle ? frontier.has(fam.father_handle) : false) ||
          (fam.mother_handle ? frontier.has(fam.mother_handle) : false);

        if (isParentFamOfFrontier) {
          if (includeParents) {
            if (fam.father_handle && !visitedPeople.has(fam.father_handle)) {
              personHandlesToLoad.add(fam.father_handle);
            }
            if (fam.mother_handle && !visitedPeople.has(fam.mother_handle)) {
              personHandlesToLoad.add(fam.mother_handle);
            }
          }
          if (includeSiblings) {
            for (const c of fam.child_ref_list ?? []) {
              if (!visitedPeople.has(c.ref)) personHandlesToLoad.add(c.ref);
            }
          }
        }

        if (isSpouseFamOfFrontier) {
          if (includeSpouses) {
            if (fam.father_handle && !visitedPeople.has(fam.father_handle)) {
              personHandlesToLoad.add(fam.father_handle);
            }
            if (fam.mother_handle && !visitedPeople.has(fam.mother_handle)) {
              personHandlesToLoad.add(fam.mother_handle);
            }
          }
          if (includeChildren) {
            for (const c of fam.child_ref_list ?? []) {
              if (!visitedPeople.has(c.ref)) personHandlesToLoad.add(c.ref);
            }
          }
        }
      }

      const loadedPeople = await this.loadPeopleByHandles(
        [...personHandlesToLoad],
        options?.signal,
      );
      for (const p of loadedPeople) {
        if (!visitedPeople.has(p.handle)) {
          visitedPeople.add(p.handle);
          nextFrontier.add(p.handle);
        }
      }

      frontier = nextFrontier;
    }

    // Also include families connecting already-visited people when depth === 0 and extended families exist
    for (const handle of visitedPeople) {
      const person = this.peopleByHandle.get(handle);
      if (!person) continue;
      for (const fh of [...(person.parent_family_list ?? []), ...(person.family_list ?? [])]) {
        if (this.familiesByHandle.has(fh)) {
          visitedFamilies.add(fh);
        }
      }
    }

    return {
      format: 'hub',
      data: this.buildHubData(visitedPeople, visitedFamilies),
      complete: false,
    };
  }

  async getAncestors(
    params: GetAncestorsParams,
    options?: DataSourceQueryOptions,
  ): Promise<SubgraphResponse<HubData>> {
    const root = await this.resolvePerson(params.personId, options?.signal);
    const generations = Math.max(0, params.generations);
    const graph = root ? await this.walkAncestors(root, generations, options) : null;
    return {
      format: 'hub',
      data: graph
        ? this.buildHubData(graph.visitedPeople, graph.visitedFamilies)
        : { people: [], families: [] },
      complete: false,
      scope: {
        rootPersonId: root ? this.canonicalPersonId(root) : params.personId,
        ancestorGenerations: generations,
      },
    };
  }

  private async walkAncestors(
    root: GrampsPerson,
    generations: number,
    options?: DataSourceQueryOptions,
  ) {
    const visitedPeople = new Set<string>([root.handle]);
    const visitedFamilies = new Set<string>();
    let frontier = new Set<string>([root.handle]);

    for (let gen = 0; gen < generations && frontier.size > 0; gen++) {
      const parentFamHandles = new Set<string>();
      for (const handle of frontier) {
        const p = this.peopleByHandle.get(handle);
        for (const fh of p?.parent_family_list ?? []) {
          parentFamHandles.add(fh);
        }
      }

      const fams = await this.loadFamilies([...parentFamHandles], options?.signal);
      const nextParentHandles = new Set<string>();
      for (const fam of fams) {
        visitedFamilies.add(fam.handle);
        if (fam.father_handle && !visitedPeople.has(fam.father_handle)) {
          nextParentHandles.add(fam.father_handle);
        }
        if (fam.mother_handle && !visitedPeople.has(fam.mother_handle)) {
          nextParentHandles.add(fam.mother_handle);
        }
      }

      const loadedParents = await this.loadPeopleByHandles([...nextParentHandles], options?.signal);
      const nextFrontier = new Set<string>();
      for (const p of loadedParents) {
        visitedPeople.add(p.handle);
        nextFrontier.add(p.handle);
      }
      frontier = nextFrontier;
    }

    return { visitedPeople, visitedFamilies };
  }

  async getDescendants(
    params: GetDescendantsParams,
    options?: DataSourceQueryOptions,
  ): Promise<SubgraphResponse<HubData>> {
    const root = await this.resolvePerson(params.personId, options?.signal);
    const generations = Math.max(0, params.generations);
    const graph = root ? await this.walkDescendants(root, generations, options) : null;
    return {
      format: 'hub',
      data: graph
        ? this.buildHubData(graph.visitedPeople, graph.visitedFamilies)
        : { people: [], families: [] },
      complete: false,
      scope: {
        rootPersonId: root ? this.canonicalPersonId(root) : params.personId,
        descendantGenerations: generations,
      },
    };
  }

  private async walkDescendants(
    root: GrampsPerson,
    generations: number,
    options?: DataSourceQueryOptions,
  ) {
    const visitedPeople = new Set<string>([root.handle]);
    const visitedFamilies = new Set<string>();
    let frontier = new Set<string>([root.handle]);

    for (let gen = 0; gen < generations && frontier.size > 0; gen++) {
      const spouseFamHandles = new Set<string>();
      for (const handle of frontier) {
        const p = this.peopleByHandle.get(handle);
        for (const fh of p?.family_list ?? []) {
          spouseFamHandles.add(fh);
        }
      }

      const fams = await this.loadFamilies([...spouseFamHandles], options?.signal);
      const spouseHandles = new Set<string>();
      const childHandles = new Set<string>();
      for (const fam of fams) {
        visitedFamilies.add(fam.handle);
        if (fam.father_handle && !visitedPeople.has(fam.father_handle)) {
          spouseHandles.add(fam.father_handle);
        }
        if (fam.mother_handle && !visitedPeople.has(fam.mother_handle)) {
          spouseHandles.add(fam.mother_handle);
        }
        for (const c of fam.child_ref_list ?? []) {
          if (!visitedPeople.has(c.ref)) childHandles.add(c.ref);
        }
      }

      const loadedSpouses = await this.loadPeopleByHandles([...spouseHandles], options?.signal);
      for (const s of loadedSpouses) {
        visitedPeople.add(s.handle);
      }

      const loadedChildren = await this.loadPeopleByHandles([...childHandles], options?.signal);
      const nextFrontier = new Set<string>();
      for (const c of loadedChildren) {
        visitedPeople.add(c.handle);
        nextFrontier.add(c.handle);
      }
      frontier = nextFrontier;
    }

    return { visitedPeople, visitedFamilies };
  }

  async getAll(
    options?: DataSourceQueryOptions & { rootPersonId?: string },
  ): Promise<SubgraphResponse<HubData>> {
    const rootId = options?.rootPersonId ?? (await this.getDefaultRootPersonId(options));
    if (!rootId) {
      return { format: 'hub', data: { people: [], families: [] }, complete: false };
    }

    const root = await this.resolvePerson(rootId, options?.signal);
    if (!root) return { format: 'hub', data: { people: [], families: [] }, complete: false };
    const [anc, desc] = await Promise.all([
      this.walkAncestors(root, this.defaultGetAllAncestors, options),
      this.walkDescendants(root, this.defaultGetAllDescendants, options),
    ]);
    // Resolve every edge against the same final ID map, regardless of fetch order.
    return {
      format: 'hub',
      data: this.buildHubData(
        new Set([...anc.visitedPeople, ...desc.visitedPeople]),
        new Set([...anc.visitedFamilies, ...desc.visitedFamilies]),
      ),
      complete: false,
      scope: {
        rootPersonId: this.canonicalPersonId(root),
        ancestorGenerations: this.defaultGetAllAncestors,
        descendantGenerations: this.defaultGetAllDescendants,
        truncated: true,
        reason: 'gramps_bounded_neighborhood',
      },
    };
  }

  async getMedia(mediaId: string, options?: DataSourceQueryOptions): Promise<MediaAsset | null> {
    const { handle, rect } = parseMediaRefId(mediaId);
    const encodedHandle = encodeURIComponent(handle);
    const urls: string[] = [];
    if (rect) {
      urls.push(
        `${this.apiBaseUrl}/media/${encodedHandle}/cropped/${rect[0]}/${rect[1]}/${rect[2]}/${rect[3]}`,
      );
    }
    urls.push(`${this.apiBaseUrl}/media/${encodedHandle}/file`);

    for (const url of urls) {
      try {
        const resp = await this.fetchImpl(url, {
          headers: this.buildHeaders(),
          signal: options?.signal,
        });
        if (!resp.ok) continue;
        const mimeType =
          resp.headers.get('content-type')?.split(';')[0]?.trim() ||
          this.mediaByHandle.get(handle)?.mime ||
          'application/octet-stream';
        const data = await resp.arrayBuffer();
        return { mimeType, data };
      } catch (err) {
        throwIfCancelled(options?.signal, err);
      }
    }
    return null;
  }

  getPersonUrl(personId: string): string | null {
    const trimmed = personId.trim();
    if (!trimmed || !this.personUrlTemplate) return null;
    const link = this.personUrlTemplate.replace('{id}', encodeURIComponent(trimmed));
    return this.isPublicLink(link) ? link : null;
  }

  private isPublicLink(path: string): boolean {
    try {
      const url = new URL(path);
      return (
        ['http:', 'https:'].includes(url.protocol) &&
        !isLoopbackHostname(url.hostname) &&
        url.hostname !== 'gramps.invalid'
      );
    } catch {
      return false;
    }
  }

  getPersonWebLinks(personId: string): string[] {
    const handle = this.handleByPersonId.get(personId) ?? personId;
    const person = this.peopleByHandle.get(handle);
    if (!person?.urls) return [];
    const links: string[] = [];
    for (const u of person.urls) {
      const path = u.path?.trim();
      if (path && this.isPublicLink(path) && !links.includes(path)) {
        links.push(path);
      }
    }
    return links;
  }

  getSearchablePeople(): SearchCandidate[] {
    const out: SearchCandidate[] = [];
    for (const person of this.peopleByHandle.values()) {
      out.push(this.personToSearchCandidate(person, 'local'));
    }
    return out;
  }

  async searchRemote(query: string, options?: DataSourceQueryOptions): Promise<SearchCandidate[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const params = new URLSearchParams({
      query: trimmed,
      pagesize: '25',
      profile: 'self',
    });
    const results = await this.fetchJson<GrampsPerson[]>(
      `/people/?${params.toString()}`,
      options?.signal,
    );
    validateList(results);
    const candidates: SearchCandidate[] = [];
    for (const person of results) {
      this.ingestPerson(person);
      candidates.push(
        this.personToSearchCandidate(this.peopleByHandle.get(person.handle)!, 'remote'),
      );
    }
    return candidates;
  }

  dispose(): void {
    this.pending.clear();
    this.detailed.clear();
    this.peopleByHandle.clear();
    this.handleByPersonId.clear();
    this.familiesByHandle.clear();
    this.handleByFamilyId.clear();
    this.eventsByHandle.clear();
    this.placesByHandle.clear();
    this.notesByHandle.clear();
    this.mediaByHandle.clear();
  }

  // -------------------------------------------------------------------------
  // Internal HTTP + Cache Helpers
  // -------------------------------------------------------------------------

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (this.authToken) {
      headers['Authorization'] = `Bearer ${this.authToken}`;
    }
    return headers;
  }

  private async fetchJson<T>(path: string, signal?: AbortSignal): Promise<T> {
    const url = `${this.apiBaseUrl}${path.startsWith('/') ? path : `/${path}`}`;
    let resp: Response;
    throwIfCancelled(signal);
    try {
      resp = await this.fetchImpl(url, { headers: this.buildHeaders(), signal });
    } catch (error) {
      throwIfCancelled(signal, error);
      throw new Error('Gramps request failed');
    }
    throwIfCancelled(signal);
    if (!resp.ok) {
      const code =
        resp.status === 404
          ? 'NOT_FOUND'
          : [401, 403].includes(resp.status)
            ? 'FORBIDDEN'
            : 'HTTP_ERROR';
      throw Object.assign(new Error(`Gramps HTTP ${resp.status}`), { status: resp.status, code });
    }
    try {
      const result = await resp.json();
      throwIfCancelled(signal);
      return result as T;
    } catch (error) {
      throwIfCancelled(signal, error);
      throw new Error('Invalid Gramps JSON');
    }
  }

  private canonicalPersonId(person: GrampsPerson): string {
    return person.gramps_id?.trim() || person.handle;
  }

  private canonicalFamilyId(family: GrampsFamily): string {
    return family.gramps_id?.trim() || family.handle;
  }

  private ingestExtended(ext: GrampsExtendedPayload | undefined): void {
    if (!ext) return;
    for (const e of ext.events ?? []) {
      if (e.handle) this.eventsByHandle.set(e.handle, e);
    }
    for (const pl of ext.places ?? []) {
      if (pl.handle) this.placesByHandle.set(pl.handle, pl);
    }
    for (const n of ext.notes ?? []) {
      if (n.handle) this.notesByHandle.set(n.handle, n);
    }
    for (const m of ext.media ?? []) {
      if (m.handle) this.mediaByHandle.set(m.handle, m);
    }
    for (const f of [...(ext.families ?? []), ...(ext.parent_families ?? [])]) {
      if (f.handle) this.ingestFamily(f);
    }
    for (const p of ext.people ?? []) {
      if (p.handle) this.ingestPerson(p);
    }
  }

  private ingestPerson(person: GrampsPerson): void {
    if (!person.handle || this.detailed.has(person.handle)) return;
    const existing = this.peopleByHandle.get(person.handle);
    // Preserve richer existing record when a minimal profile-only search hit arrives
    const merged: GrampsPerson = existing
      ? {
          ...existing,
          ...person,
          family_list: person.family_list ?? existing.family_list,
          parent_family_list: person.parent_family_list ?? existing.parent_family_list,
          event_ref_list: person.event_ref_list ?? existing.event_ref_list,
          media_list: person.media_list ?? existing.media_list,
          note_list: person.note_list ?? existing.note_list,
          attribute_list: person.attribute_list ?? existing.attribute_list,
          urls: person.urls ?? existing.urls,
        }
      : person;
    this.peopleByHandle.set(merged.handle, merged);
    this.handleByPersonId.set(merged.handle, merged.handle);
    if (merged.gramps_id) {
      this.handleByPersonId.set(merged.gramps_id.trim(), merged.handle);
    }
    if (person.extended) {
      this.ingestExtended(person.extended);
    }
  }

  private ingestFamily(family: GrampsFamily): void {
    if (!family.handle) return;
    this.familiesByHandle.set(family.handle, family);
    this.handleByFamilyId.set(family.handle, family.handle);
    if (family.gramps_id) {
      this.handleByFamilyId.set(family.gramps_id.trim(), family.handle);
    }
    if (family.extended) {
      this.ingestExtended(family.extended);
    }
  }

  private async resolvePerson(
    idOrHandle: string,
    signal?: AbortSignal,
    byHandle = false,
  ): Promise<GrampsPerson | null> {
    throwIfCancelled(signal);
    const key = idOrHandle.trim();
    if (!key) return null;
    const handle = byHandle ? key : this.handleByPersonId.get(key);
    if (handle && this.detailed.has(handle)) return this.peopleByHandle.get(handle)!;
    const requestKey = handle ? `handle:${handle}` : `id:${key}`;
    const requests = this.pending.get(signal) ?? new Map<string, Promise<GrampsPerson | null>>();
    const pending = requests.get(requestKey);
    if (pending) return pending;
    this.pending.set(signal, requests);
    const request = this.fetchPerson(handle ?? key, !!handle, signal);
    requests.set(requestKey, request);
    try {
      return await request;
    } finally {
      requests.delete(requestKey);
      if (!requests.size) this.pending.delete(signal);
    }
  }

  private async fetchPerson(
    key: string,
    byHandle: boolean,
    signal?: AbortSignal,
  ): Promise<GrampsPerson | null> {
    const encoded = encodeURIComponent(key);
    let person: GrampsPerson | undefined;
    if (!byHandle) {
      try {
        const list = await this.fetchJson<GrampsPerson[]>(
          `/people/?gramps_id=${encoded}&extend=all&profile=self`,
          signal,
        );
        validateList(list);
        person = list[0];
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
    }
    if (!person) {
      try {
        person = await this.fetchJson<GrampsPerson>(
          `/people/${encoded}?extend=all&profile=self`,
          signal,
        );
        if (person?.handle !== key) throw new Error('Invalid Gramps person');
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    }
    this.ingestPerson(person);
    this.detailed.add(person.handle);
    return this.peopleByHandle.get(person.handle)!;
  }

  private async loadPeopleByHandles(
    handles: string[],
    signal?: AbortSignal,
  ): Promise<GrampsPerson[]> {
    const people = await Promise.all(handles.map((h) => this.resolvePerson(h, signal, true)));
    return people.filter((p): p is GrampsPerson => p !== null);
  }

  private async loadFamilies(handles: string[], signal?: AbortSignal): Promise<GrampsFamily[]> {
    const families = await Promise.all(
      handles.map(async (h) => {
        const cached = this.familiesByHandle.get(h);
        if (cached) return cached;
        try {
          const family = await this.fetchJson<GrampsFamily>(
            `/families/${encodeURIComponent(h)}?extend=all`,
            signal,
          );
          if (family?.handle !== h) throw new Error('Invalid Gramps family');
          this.ingestFamily(family);
          return family;
        } catch (error) {
          if (isMissing(error)) return null;
          throw error;
        }
      }),
    );
    return families.filter((f): f is GrampsFamily => f !== null);
  }

  private personIdForHandle(handle: string): string {
    const p = this.peopleByHandle.get(handle);
    return p ? this.canonicalPersonId(p) : handle;
  }

  private familyIdForHandle(handle: string): string {
    const f = this.familiesByHandle.get(handle);
    return f ? this.canonicalFamilyId(f) : handle;
  }

  private buildHubData(personHandles: Set<string>, familyHandles: Set<string>): HubData {
    const people: HubPerson[] = [];
    const families: HubFamily[] = [];
    const usedEvents = new Map<string, HubEvent>();
    const usedPlaces = new Map<string, HubPlace>();
    const usedNotes = new Map<string, HubNote>();
    const usedMedia = new Map<string, HubMedia>();

    const collectNote = (noteHandle: string): string | undefined => {
      const raw = this.notesByHandle.get(noteHandle);
      if (!raw) return undefined;
      if (!usedNotes.has(noteHandle)) {
        const text = typeof raw.text === 'string' ? raw.text : (raw.text?.string ?? '');
        const type = extractTypeString(raw.type) || undefined;
        usedNotes.set(noteHandle, {
          id: raw.gramps_id?.trim() || noteHandle,
          text,
          ...(type ? { type } : {}),
        });
      }
      return usedNotes.get(noteHandle)!.id;
    };

    const collectPlace = (placeHandle: string): HubPlace | undefined => {
      const raw = this.placesByHandle.get(placeHandle);
      if (!raw) return undefined;
      if (!usedPlaces.has(placeHandle)) {
        const name =
          raw.title?.trim() ||
          (typeof raw.name === 'string' ? raw.name : raw.name?.value)?.trim() ||
          placeHandle;
        const lat = raw.lat !== undefined && raw.lat !== '' ? Number(raw.lat) : NaN;
        const lng = raw.long !== undefined && raw.long !== '' ? Number(raw.long) : NaN;
        usedPlaces.set(placeHandle, {
          id: raw.gramps_id?.trim() || placeHandle,
          name,
          ...(raw.title?.trim() ? { title: raw.title.trim() } : {}),
          ...(Number.isFinite(lat) && Number.isFinite(lng) ? { coordinates: { lat, lng } } : {}),
        });
      }
      return usedPlaces.get(placeHandle);
    };

    const collectMedia = (ref: GrampsMediaRef): string => {
      const encodedId = encodeMediaRefId(ref);
      const raw = this.mediaByHandle.get(ref.ref);
      if (!usedMedia.has(encodedId)) {
        usedMedia.set(encodedId, {
          id: encodedId,
          ...(raw?.desc?.trim() ? { title: raw.desc.trim() } : {}),
          ...(raw?.mime?.trim() ? { mimeType: raw.mime.trim() } : {}),
          ...(raw?.path?.trim() ? { filename: raw.path.trim() } : {}),
        });
      }
      return encodedId;
    };

    const collectEvent = (eventRef: GrampsEventRef): string | undefined => {
      const raw = this.eventsByHandle.get(eventRef.ref);
      if (!raw) return undefined;
      const eventId = raw.gramps_id?.trim() || raw.handle;
      if (!usedEvents.has(eventId)) {
        const rawType = extractTypeString(raw.type);
        const type = normalizeEventType(rawType);
        const date = parseGrampsDate(raw.date);
        const place = raw.place ? collectPlace(raw.place) : undefined;
        const notes = (raw.note_list ?? [])
          .map(collectNote)
          .filter((id): id is string => Boolean(id));
        const mediaIds = (raw.media_list ?? []).map(collectMedia);
        usedEvents.set(eventId, {
          id: eventId,
          type,
          ...(rawType && rawType !== type ? { label: rawType } : {}),
          ...(date ? { date } : {}),
          ...(place ? { placeId: place.id, place } : {}),
          ...(raw.description?.trim() ? { description: raw.description.trim() } : {}),
          ...(notes.length > 0 ? { notes } : {}),
          ...(mediaIds.length > 0 ? { mediaIds } : {}),
        });
      }
      return eventId;
    };

    for (const handle of personHandles) {
      const raw = this.peopleByHandle.get(handle);
      if (!raw) continue;
      const id = this.canonicalPersonId(raw);
      const primaryName = grampsNameToHub(raw.primary_name, raw.profile);
      const alternateNames = (raw.alternate_names ?? []).map((n) => grampsNameToHub(n));
      const events: string[] = [];
      const participation: HubAttribute[] = [];
      for (const ref of raw.event_ref_list ?? []) {
        const role = participationRole(ref);
        const eventId = collectEvent(ref);
        if (role) participation.push({ type: `GRAMPS_ROLE:${role}`, value: eventId ?? ref.ref });
        else if (eventId) events.push(eventId);
      }
      const mediaIds = (raw.media_list ?? []).map(collectMedia);
      const notes = (raw.note_list ?? [])
        .map(collectNote)
        .filter((nid): nid is string => Boolean(nid));
      const attributes: HubAttribute[] = (raw.attribute_list ?? [])
        .map((a) => ({
          type:
            extractTypeString(a.type).toLowerCase() === 'occupation'
              ? 'OCCU'
              : extractTypeString(a.type) || 'ATTR',
          value: (a.value ?? '').trim(),
        }))
        .filter((a) => a.value.length > 0);
      attributes.push(...participation);
      const externalLinks: ExternalLink[] = [];
      const profileUrl = this.getPersonUrl(id);
      if (profileUrl) {
        externalLinks.push({ label: 'Gramps', url: profileUrl });
      }
      for (const u of raw.urls ?? []) {
        const path = u.path?.trim();
        if (path && this.isPublicLink(path)) {
          externalLinks.push({
            ...(u.desc?.trim() ? { label: u.desc.trim() } : {}),
            url: path,
          });
        }
      }

      // Hub pedigree is family-wide. Do not collapse differing or incomplete
      // per-parent relationships into a claim about both parents.
      const parentFamilyLinks = (raw.parent_family_list ?? []).flatMap((fh) => {
        const family = this.familiesByHandle.get(fh);
        const child = family?.child_ref_list?.find((c) => c.ref === handle);
        if (!family || !child) return [];
        const relations = [
          ...(family.father_handle ? [extractTypeString(child.frel).toLowerCase()] : []),
          ...(family.mother_handle ? [extractTypeString(child.mrel).toLowerCase()] : []),
        ];
        const pedigree = relations[0];
        return pedigree &&
          ['birth', 'adopted', 'foster'].includes(pedigree) &&
          relations.every((r) => r === pedigree)
          ? [{ familyId: this.canonicalFamilyId(family), pedigree }]
          : [];
      });
      people.push({
        ...(parentFamilyLinks.length ? { parentFamilyLinks } : {}),
        id,
        primaryName,
        ...(alternateNames.length > 0 ? { alternateNames } : {}),
        sex: parseGrampsSex(raw.gender),
        events,
        parentFamilyIds: (raw.parent_family_list ?? []).map((fh) => this.familyIdForHandle(fh)),
        spouseFamilyIds: (raw.family_list ?? []).map((fh) => this.familyIdForHandle(fh)),
        mediaIds,
        ...(mediaIds[0] ? { primaryMediaId: mediaIds[0] } : {}),
        ...(notes.length > 0 ? { notes } : {}),
        ...(attributes.length > 0 ? { attributes } : {}),
        ...(externalLinks.length > 0 ? { externalLinks } : {}),
      });
    }

    for (const handle of familyHandles) {
      const raw = this.familiesByHandle.get(handle);
      if (!raw) continue;
      const events = (raw.event_ref_list ?? [])
        .map(collectEvent)
        .filter((eid): eid is string => Boolean(eid));
      const notes = (raw.note_list ?? [])
        .map(collectNote)
        .filter((nid): nid is string => Boolean(nid));
      const mediaIds = (raw.media_list ?? []).map(collectMedia);

      families.push({
        id: this.canonicalFamilyId(raw),
        ...(raw.father_handle ? { partner1Id: this.personIdForHandle(raw.father_handle) } : {}),
        ...(raw.mother_handle ? { partner2Id: this.personIdForHandle(raw.mother_handle) } : {}),
        childIds: (raw.child_ref_list ?? []).map((c) => this.personIdForHandle(c.ref)),
        events,
        ...(notes.length > 0 ? { notes } : {}),
        ...(mediaIds.length > 0 ? { mediaIds } : {}),
      });
    }

    return {
      people,
      families,
      ...(usedEvents.size > 0 ? { events: [...usedEvents.values()] } : {}),
      ...(usedPlaces.size > 0 ? { places: [...usedPlaces.values()] } : {}),
      ...(usedNotes.size > 0 ? { notes: [...usedNotes.values()] } : {}),
      ...(usedMedia.size > 0 ? { media: [...usedMedia.values()] } : {}),
    };
  }

  private personToSearchCandidate(
    person: GrampsPerson,
    source: 'local' | 'remote',
  ): SearchCandidate {
    const name = grampsNameToHub(person.primary_name, person.profile).full;
    let birthYear: number | undefined;
    let deathYear: number | undefined;
    let birthPlace: string | undefined;

    if (person.profile?.birth?.date) {
      birthYear = parseGedcomDateToSimple(person.profile.birth.date)?.year;
    }
    if (person.profile?.birth?.place) {
      birthPlace = person.profile.birth.place;
    }
    if (person.profile?.death?.date) {
      deathYear = parseGedcomDateToSimple(person.profile.death.date)?.year;
    }

    if (birthYear === undefined || deathYear === undefined) {
      for (const ref of person.event_ref_list ?? []) {
        if (participationRole(ref)) continue;
        const ev = this.eventsByHandle.get(ref.ref);
        if (!ev) continue;
        const t = normalizeEventType(extractTypeString(ev.type));
        if (t === 'BIRT' && birthYear === undefined) {
          birthYear = parseGrampsDate(ev.date)?.year;
          if (!birthPlace && ev.place) {
            const pl = this.placesByHandle.get(ev.place);
            birthPlace =
              pl?.title?.trim() ||
              (typeof pl?.name === 'string' ? pl.name : pl?.name?.value)?.trim() ||
              undefined;
          }
        } else if (t === 'DEAT' && deathYear === undefined) {
          deathYear = parseGrampsDate(ev.date)?.year;
        }
      }
    }

    return {
      id: this.canonicalPersonId(person),
      name,
      ...(birthYear !== undefined ? { birthYear } : {}),
      ...(deathYear !== undefined ? { deathYear } : {}),
      ...(birthPlace ? { birthPlace } : {}),
      source,
    };
  }
}
