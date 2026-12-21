import type {
  GetAncestorsParams,
  GetDescendantsParams,
  GetPeopleParams,
  SourceInfo,
  SubgraphResponse,
  SubgraphScope,
  WikiTreeData,
  WikiTreePerson,
} from '@oaksjs/plugin/types';
import {
  parseGedcomDateToSimple,
  RateLimiter,
  type DataSource,
  type DataSourceQueryOptions,
  type MediaAsset,
  type SearchCandidate,
} from '@oaksjs/shell';

/** Default public WikiTree JSON API endpoint. */
export const WIKITREE_API_URL = 'https://api.wikitree.com/api.php';
/** Default `appId` identifier sent to the WikiTree API. */
export const WIKITREE_APP_ID = 'oaks';
/** Base origin used to resolve relative WikiTree portrait photo paths. */
export const WIKITREE_PHOTO_BASE = 'https://www.wikitree.com';

const WIKITREE_ID_RE = /^[\p{L}][\p{L}\p{M}0-9_' .-]{0,80}-\d+$/u;

const DEFAULT_FIELDS = [
  'Id',
  'Name',
  'FirstName',
  'MiddleName',
  'LastNameAtBirth',
  'LastNameCurrent',
  'RealName',
  'LongName',
  'LongNamePrivate',
  'Prefix',
  'Suffix',
  'Nicknames',
  'Gender',
  'BirthDate',
  'DeathDate',
  'BirthLocation',
  'DeathLocation',
  'Father',
  'Mother',
  'Photo',
  'PhotoData',
  'IsLiving',
  'Privacy',
  'Spouses',
  'Children',
  'Parents',
  'Siblings',
].join(',');

/** Returns `true` if `id` matches the WikiTree profile ID format (e.g. `"Windsor-1"`). */
export function isValidWikiTreeId(id: string): boolean {
  return WIKITREE_ID_RE.test(id.trim());
}

/** Returns `true` when running on `apps.wikitree.com` or another `*.wikitree.com` host. */
export function isOnWikiTreeHost(hostname?: string): boolean {
  const host = hostname ?? (typeof window !== 'undefined' ? window.location.hostname : '');
  return host === 'apps.wikitree.com' || host.endsWith('.wikitree.com');
}

/** Configuration options for constructing a `WikiTreeDataSource`. */
export interface WikiTreeDataSourceOptions {
  /** Starting WikiTree ID (e.g. `Windsor-1`). Validated immediately. */
  rootWikiTreeId: string;
  label?: string;
  apiUrl?: string;
  appId?: string;
  corsProxyUrl?: string;
  /** Route requests explicitly through `corsProxyUrl` (user opted in). Default false. */
  useCorsProxy?: boolean;
  /** Whether to automatically fall back to `corsProxyUrl` on direct fetch failure. Default true. */
  allowCorsProxyFallback?: boolean;
  /** Override host detection (defaults to `isOnWikiTreeHost()`). */
  onWikiTreeDomain?: boolean;
  /** Default ancestor generations for bounded `getAll`. Default 4. */
  defaultGetAllAncestors?: number;
  /** Default descendant generations for bounded `getAll`. Default 3. */
  defaultGetAllDescendants?: number;
  rateLimiter?: RateLimiter;
  fetchImpl?: typeof fetch;
}

function normalizeCollection(
  col: Record<string, WikiTreePerson> | WikiTreePerson[] | undefined,
): WikiTreePerson[] {
  if (!col) return [];
  return Array.isArray(col) ? col : Object.values(col);
}

type RawWikiTreePerson = Partial<WikiTreePerson> & {
  Privacy_IsPrivate?: boolean;
  Privacy_IsAtLeastPublic?: boolean;
};

interface WikiTreeResultByKeyEntry {
  Id?: number | null;
  status?: string;
}

interface WikiTreeGetPeopleResponse {
  people?: Record<string, RawWikiTreePerson> | RawWikiTreePerson[];
  resultByKey?: Record<string, WikiTreeResultByKeyEntry>;
}

/** Error codes attached to errors thrown by `WikiTreeDataSource`. */
export type WikiTreeErrorCode = 'RATE_LIMITED' | 'PRIVATE_PROFILE' | 'NOT_FOUND';

function createWikiTreeError(
  message: string,
  code: WikiTreeErrorCode,
): Error & { code: WikiTreeErrorCode } {
  const err = new Error(message) as Error & { code: WikiTreeErrorCode };
  err.code = code;
  return err;
}

/**
 * Public WikiTree DataSource adapter with:
 * - Starting `wikitreeId` validation
 * - Dual-host CORS handling (direct on `apps.wikitree.com`, direct + CORS proxy fallback off-domain)
 * - Rate limiting and in-memory profile caching
 * - Exact OAKS v1 generation semantics for `getAncestors`/`getDescendants`/`getPeople`
 * - Bounded `getAll` returning `{ complete: false, scope }`
 * - `searchRemote` via `action=searchPerson` + direct ID lookup
 * - `getMedia` with CORS proxy fallback for `www.wikitree.com/photo.php/...`
 */
const MAX_PROFILE_CACHE_SIZE = 2_000;

export class WikiTreeDataSource implements DataSource<'wikitree'> {
  readonly id: string;
  readonly label: string;
  readonly nativeFormat = 'wikitree' as const;
  readonly isEager = false;

  private readonly rootWikiTreeId: string;
  private readonly apiUrl: string;
  private readonly appId: string;
  private readonly corsProxyUrl?: string;
  private readonly useCorsProxy: boolean;
  private readonly allowCorsProxyFallback: boolean;
  private readonly onWikiTreeDomain: boolean;
  private readonly defaultGetAllAncestors: number;
  private readonly defaultGetAllDescendants: number;
  private readonly rateLimiter: RateLimiter;
  private readonly ownsRateLimiter: boolean;
  private readonly fetchImpl: typeof fetch;

  private readonly profileCache = new Map<string, WikiTreePerson>();
  private readonly idToName = new Map<number, string>();
  private usedCorsProxy = false;
  private proxyOrigin?: string;

  constructor(options: WikiTreeDataSourceOptions) {
    const trimmed = options.rootWikiTreeId.trim();
    if (!isValidWikiTreeId(trimmed)) {
      throw new Error(
        `Invalid WikiTree ID "${options.rootWikiTreeId}": expected format like "Windsor-1"`,
      );
    }
    this.rootWikiTreeId = trimmed;
    this.id = `wikitree:${trimmed}`;
    this.label = options.label ?? `WikiTree (${trimmed})`;
    this.apiUrl = options.apiUrl ?? WIKITREE_API_URL;
    this.appId = options.appId ?? WIKITREE_APP_ID;
    this.corsProxyUrl = options.corsProxyUrl?.trim() || undefined;
    this.useCorsProxy = options.useCorsProxy === true;
    this.allowCorsProxyFallback =
      Boolean(this.corsProxyUrl) && options.allowCorsProxyFallback !== false;
    this.onWikiTreeDomain = options.onWikiTreeDomain ?? isOnWikiTreeHost();
    this.defaultGetAllAncestors = options.defaultGetAllAncestors ?? 4;
    this.defaultGetAllDescendants = options.defaultGetAllDescendants ?? 3;
    this.ownsRateLimiter = !options.rateLimiter;
    this.rateLimiter =
      options.rateLimiter ??
      new RateLimiter({ maxConcurrent: 3, maxPerInterval: 10, intervalMs: 1000 });
    this.fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));
  }

  /** Verifies that the configured starting profile exists and is accessible. */
  async validateRoot(signal?: AbortSignal): Promise<WikiTreePerson> {
    const { people, rawPeople, resultByKey } = await this.fetchPeopleApiRaw(
      [this.rootWikiTreeId],
      {},
      signal,
    );
    const targetLower = this.rootWikiTreeId.toLowerCase();
    const root =
      people.find((p) => p.Name.toLowerCase() === targetLower) ??
      people.find((p) => Boolean(p?.Name));
    if (root) {
      return root;
    }

    const keyEntry = resultByKey
      ? Object.entries(resultByKey).find(([k]) => k.toLowerCase() === targetLower)?.[1]
      : undefined;
    const isExplicitlyInvalid =
      keyEntry?.Id === null ||
      (typeof keyEntry?.status === 'string' && /invalid/i.test(keyEntry.status));
    const hasPrivateStub = rawPeople.some(
      (p) =>
        p &&
        (p.Privacy_IsPrivate === true ||
          p.Privacy_IsAtLeastPublic === false ||
          (typeof p.Id === 'number' && p.Id < 0) ||
          !p.Name),
    );
    const existsButRedacted =
      !isExplicitlyInvalid &&
      ((typeof keyEntry?.Id === 'number' && keyEntry.Id > 0) || hasPrivateStub);

    if (existsButRedacted) {
      throw createWikiTreeError(
        `WikiTree profile "${this.rootWikiTreeId}" is private and cannot be opened`,
        'PRIVATE_PROFILE',
      );
    }

    throw createWikiTreeError(
      `WikiTree profile "${this.rootWikiTreeId}" was not found`,
      'NOT_FOUND',
    );
  }

  getSourceInfo(): SourceInfo {
    return {
      id: this.id,
      label: this.label,
      nativeFormat: 'wikitree',
      isEager: false,
      personCount: this.profileCache.size || undefined,
      ...(this.usedCorsProxy ? { usedCorsProxy: true, proxyOrigin: this.proxyOrigin } : {}),
    };
  }

  async getDefaultRootPersonId(): Promise<string | null> {
    return this.rootWikiTreeId;
  }

  private proxiedUrl(target: string): string {
    if (!this.corsProxyUrl) {
      throw new Error('CORS proxy requested but no corsProxyUrl is configured');
    }
    const prefix = this.corsProxyUrl.endsWith('/') ? this.corsProxyUrl : `${this.corsProxyUrl}/`;
    return `${prefix}${target}`;
  }

  private recordProxyUsage() {
    this.usedCorsProxy = true;
    if (!this.corsProxyUrl) return;
    try {
      this.proxyOrigin = new URL(this.corsProxyUrl).origin;
    } catch {
      this.proxyOrigin = this.corsProxyUrl;
    }
  }

  private async callApi(params: Record<string, string>, signal?: AbortSignal): Promise<unknown> {
    return this.rateLimiter.schedule(async () => {
      const qs = new URLSearchParams({
        ...params,
        appId: this.appId,
        format: 'json',
      });
      const directUrl = `${this.apiUrl}?${qs.toString()}`;

      const doFetch = async (url: string) => {
        const resp = await this.fetchImpl(url, { signal });
        if (resp.status === 429) {
          const err = new Error('WikiTree API rate limit exceeded (429)') as Error & {
            code?: string;
          };
          err.code = 'RATE_LIMITED';
          throw err;
        }
        if (!resp.ok) {
          throw new Error(`WikiTree API HTTP ${resp.status} ${resp.statusText}`);
        }
        return resp.json();
      };

      if (this.useCorsProxy) {
        this.recordProxyUsage();
        return doFetch(this.proxiedUrl(directUrl));
      }

      if (this.onWikiTreeDomain || !this.allowCorsProxyFallback) {
        return doFetch(directUrl);
      }

      try {
        return await doFetch(directUrl);
      } catch (err) {
        if (signal?.aborted) throw err;
        // Only fall back to CORS proxy on network/CORS TypeError, never on HTTP 4xx/5xx errors
        if (!(err instanceof TypeError)) throw err;
        this.recordProxyUsage();
        return doFetch(this.proxiedUrl(directUrl));
      }
    }, signal);
  }

  private setCachedProfile(name: string, person: WikiTreePerson) {
    if (this.profileCache.has(name)) {
      this.profileCache.delete(name);
    }
    this.profileCache.set(name, person);
    if (person.Id) this.idToName.set(person.Id, name);
    while (this.profileCache.size > MAX_PROFILE_CACHE_SIZE) {
      const oldestKey = this.profileCache.keys().next().value;
      if (oldestKey === undefined) break;
      const evicted = this.profileCache.get(oldestKey);
      this.profileCache.delete(oldestKey);
      if (evicted?.Id && this.idToName.get(evicted.Id) === oldestKey) {
        this.idToName.delete(evicted.Id);
      }
    }
  }

  private cachePerson(p: WikiTreePerson) {
    if (!p?.Name) return;
    const existing = this.profileCache.get(p.Name);
    const merged: WikiTreePerson = existing ? { ...existing, ...p } : p;
    this.setCachedProfile(p.Name, merged);
    for (const rel of [
      ...normalizeCollection(p.Parents),
      ...normalizeCollection(p.Spouses),
      ...normalizeCollection(p.Children),
      ...normalizeCollection(p.Siblings),
    ]) {
      if (rel?.Name) {
        if (rel.Id) this.idToName.set(rel.Id, rel.Name);
        if (!this.profileCache.has(rel.Name)) {
          this.setCachedProfile(rel.Name, rel);
        }
      }
    }
  }

  private async fetchPeopleApiRaw(
    keys: string[],
    extra: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<{
    people: WikiTreePerson[];
    rawPeople: RawWikiTreePerson[];
    resultByKey?: Record<string, WikiTreeResultByKeyEntry>;
  }> {
    const uniqueKeys = Array.from(new Set(keys.filter(Boolean)));
    if (uniqueKeys.length === 0) return { people: [], rawPeople: [] };
    const json = (await this.callApi(
      {
        action: 'getPeople',
        keys: uniqueKeys.join(','),
        fields: DEFAULT_FIELDS,
        ...extra,
      },
      signal,
    )) as WikiTreeGetPeopleResponse | WikiTreeGetPeopleResponse[];

    const container = Array.isArray(json) ? json[0] : json;
    const rawPeopleField = container?.people;
    const rawPeople: RawWikiTreePerson[] = Array.isArray(rawPeopleField)
      ? rawPeopleField
      : rawPeopleField && typeof rawPeopleField === 'object'
        ? Object.values(rawPeopleField)
        : [];

    const people = rawPeople.filter((p): p is WikiTreePerson => Boolean(p?.Name));
    for (const p of people) {
      this.cachePerson(p);
    }
    return {
      people,
      rawPeople,
      resultByKey: container?.resultByKey,
    };
  }

  private async fetchPeopleApi(
    keys: string[],
    extra: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<WikiTreePerson[]> {
    const { people } = await this.fetchPeopleApiRaw(keys, extra, signal);
    return people;
  }

  private detectRootProfileError(
    targetKey: string,
    rawPeople: RawWikiTreePerson[],
    resultByKey?: Record<string, WikiTreeResultByKeyEntry>,
  ): (Error & { code: WikiTreeErrorCode }) | null {
    const targetLower = targetKey.toLowerCase();
    const keyEntry = resultByKey
      ? Object.entries(resultByKey).find(([k]) => k.toLowerCase() === targetLower)?.[1]
      : undefined;
    const isExplicitlyInvalid =
      keyEntry?.Id === null ||
      (typeof keyEntry?.status === 'string' && /invalid/i.test(keyEntry.status));
    const hasPrivateStub = rawPeople.some(
      (p) =>
        p &&
        (p.Privacy_IsPrivate === true ||
          p.Privacy_IsAtLeastPublic === false ||
          (typeof p.Id === 'number' && p.Id < 0) ||
          !p.Name),
    );
    const existsButRedacted =
      !isExplicitlyInvalid &&
      ((typeof keyEntry?.Id === 'number' && keyEntry.Id > 0) || hasPrivateStub);

    if (existsButRedacted) {
      return createWikiTreeError(
        `WikiTree profile "${targetKey}" is private and cannot be opened`,
        'PRIVATE_PROFILE',
      );
    }
    if (isExplicitlyInvalid) {
      return createWikiTreeError(`WikiTree profile "${targetKey}" was not found`, 'NOT_FOUND');
    }
    return null;
  }

  async getPeople(
    params: GetPeopleParams,
    options?: DataSourceQueryOptions,
  ): Promise<SubgraphResponse<WikiTreeData>> {
    if (options?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const depth = Math.max(0, Math.floor(params.depth ?? 0));
    const collected = new Map<string, WikiTreePerson>();

    const frontier = Array.from(new Set(params.ids));
    // Always fetch requested IDs
    const {
      people: initial,
      rawPeople,
      resultByKey,
    } = await this.fetchPeopleApiRaw(
      frontier,
      depth > 0
        ? {
            ...(params.includeParents ? { ancestors: '1' } : {}),
            ...(params.includeChildren ? { descendants: '1' } : {}),
            ...(params.includeSpouses ||
            params.includeSiblings ||
            params.includeChildren ||
            params.includeParents
              ? { nuclear: '1' }
              : {}),
          }
        : {},
      options?.signal,
    );

    const requestedSet = new Set(params.ids);
    for (const p of initial) {
      if (depth === 0) {
        if (requestedSet.has(p.Name)) collected.set(p.Name, p);
      } else {
        collected.set(p.Name, p);
      }
    }

    if (collected.size === 0 && frontier.length === 1) {
      const rootErr = this.detectRootProfileError(frontier[0]!, rawPeople, resultByKey);
      if (rootErr) throw rootErr;
    }

    if (depth === 0) {
      // Depth 0: return ONLY the requested IDs
      return this.wrapData(Array.from(collected.values()), false, {
        rootPersonId: params.ids[0],
        truncated: false,
      });
    }

    // Index known profiles by numeric Father/Mother ID because WikiTree `action=getPeople`
    // returns a flat `people` map without nested `Children`/`Siblings` arrays.
    const byParentNumId = new Map<number, WikiTreePerson[]>();
    const indexByParent = (people: Iterable<WikiTreePerson>) => {
      for (const candidate of people) {
        if (!candidate?.Name) continue;
        if (candidate.Father) {
          const arr = byParentNumId.get(candidate.Father) ?? [];
          if (!arr.some((x) => x.Name === candidate.Name)) {
            arr.push(candidate);
            byParentNumId.set(candidate.Father, arr);
          }
        }
        if (candidate.Mother) {
          const arr = byParentNumId.get(candidate.Mother) ?? [];
          if (!arr.some((x) => x.Name === candidate.Name)) {
            arr.push(candidate);
            byParentNumId.set(candidate.Mother, arr);
          }
        }
      }
    };
    indexByParent(this.profileCache.values());

    // Filter step-1 expansion strictly to enabled relation flags
    const result = new Map<string, WikiTreePerson>();
    let currentLayer = new Set<string>();
    for (const id of params.ids) {
      const p = this.profileCache.get(id) ?? collected.get(id);
      if (p) {
        result.set(p.Name, p);
        currentLayer.add(p.Name);
      }
    }

    for (let step = 0; step < depth && currentLayer.size > 0; step++) {
      if (options?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const nextLayer = new Set<string>();
      const missingKeys: string[] = [];

      for (const name of currentLayer) {
        const p = result.get(name) ?? this.profileCache.get(name);
        if (!p) continue;

        const addNeighbor = (n: WikiTreePerson | undefined, fallbackId?: number) => {
          const targetName = n?.Name ?? (fallbackId ? this.idToName.get(fallbackId) : undefined);
          if (!targetName) return;
          if (!result.has(targetName)) {
            const cached = this.profileCache.get(targetName) ?? n;
            if (cached) {
              result.set(targetName, cached);
              nextLayer.add(targetName);
            } else {
              missingKeys.push(targetName);
              nextLayer.add(targetName);
            }
          }
        };

        if (params.includeParents) {
          for (const par of normalizeCollection(p.Parents)) addNeighbor(par);
          if (p.Father) addNeighbor(undefined, p.Father);
          if (p.Mother) addNeighbor(undefined, p.Mother);
        }
        if (params.includeSpouses) {
          for (const sp of normalizeCollection(p.Spouses)) addNeighbor(sp);
        }
        if (params.includeChildren) {
          for (const ch of normalizeCollection(p.Children)) addNeighbor(ch);
          if (p.Id) {
            for (const ch of byParentNumId.get(p.Id) ?? []) addNeighbor(ch);
          }
        }
        if (params.includeSiblings) {
          for (const sib of normalizeCollection(p.Siblings)) addNeighbor(sib);
          if (p.Father) {
            for (const sib of byParentNumId.get(p.Father) ?? []) {
              if (sib.Name !== p.Name) addNeighbor(sib);
            }
          }
          if (p.Mother) {
            for (const sib of byParentNumId.get(p.Mother) ?? []) {
              if (sib.Name !== p.Name) addNeighbor(sib);
            }
          }
        }
      }

      if (missingKeys.length > 0) {
        const fetched = await this.fetchPeopleApi(missingKeys, { nuclear: '1' }, options?.signal);
        for (const p of fetched) result.set(p.Name, p);
        indexByParent(fetched);
      }
      currentLayer = nextLayer;
    }

    return this.wrapData(Array.from(result.values()), false, {
      rootPersonId: params.ids[0],
      truncated: false,
    });
  }

  /**
   * Exact generation semantics:
   * - `generations: 0` = root only
   * - `generations: 1` = root + parents
   * - `generations: k` = root + up to `k` ancestor generations
   */
  async getAncestors(
    params: GetAncestorsParams,
    options?: DataSourceQueryOptions,
  ): Promise<SubgraphResponse<WikiTreeData>> {
    if (options?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const gens = Math.max(0, Math.floor(params.generations));
    const {
      people: fetched,
      rawPeople,
      resultByKey,
    } = await this.fetchPeopleApiRaw(
      [params.personId],
      gens > 0 ? { ancestors: String(gens) } : {},
      options?.signal,
    );

    const byName = new Map<string, WikiTreePerson>();
    const byNumId = new Map<number, WikiTreePerson>();
    for (const p of fetched) {
      byName.set(p.Name, p);
      if (p.Id) byNumId.set(p.Id, p);
    }

    const root = byName.get(params.personId) ?? this.profileCache.get(params.personId);
    if (!root) {
      const rootErr = this.detectRootProfileError(params.personId, rawPeople, resultByKey);
      if (rootErr) throw rootErr;
      return this.wrapData([], false, {
        rootPersonId: params.personId,
        ancestorGenerations: gens,
        truncated: false,
      });
    }

    // BFS strictly bounded by `gens` so we match exact generation semantics regardless of API extras
    const included = new Map<string, WikiTreePerson>();
    included.set(root.Name, root);
    let frontier: WikiTreePerson[] = [root];

    for (let g = 0; g < gens && frontier.length > 0; g++) {
      const next: WikiTreePerson[] = [];
      for (const person of frontier) {
        const parents: WikiTreePerson[] = [...normalizeCollection(person.Parents)];
        if (person.Father && byNumId.has(person.Father)) parents.push(byNumId.get(person.Father)!);
        if (person.Mother && byNumId.has(person.Mother)) parents.push(byNumId.get(person.Mother)!);
        for (const par of parents) {
          const full = byName.get(par.Name) ?? this.profileCache.get(par.Name) ?? par;
          if (full.Name && !included.has(full.Name)) {
            included.set(full.Name, full);
            next.push(full);
          }
        }
      }
      frontier = next;
    }

    const truncated = frontier.some(
      (person) =>
        Boolean(person.Father && person.Father > 0) ||
        Boolean(person.Mother && person.Mother > 0) ||
        normalizeCollection(person.Parents).some((par) => par.Name && !included.has(par.Name)),
    );

    return this.wrapData(Array.from(included.values()), false, {
      rootPersonId: params.personId,
      ancestorGenerations: gens,
      truncated,
    });
  }

  /**
   * Exact generation semantics:
   * - `generations: 0` = root only
   * - `generations: 1` = root + children + spouses needed to represent families
   * - `generations: k` = root + up to `k` descendant generations
   */
  async getDescendants(
    params: GetDescendantsParams,
    options?: DataSourceQueryOptions,
  ): Promise<SubgraphResponse<WikiTreeData>> {
    if (options?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const gens = Math.max(0, Math.floor(params.generations));
    const {
      people: fetched,
      rawPeople,
      resultByKey,
    } = await this.fetchPeopleApiRaw(
      [params.personId],
      gens > 0 ? { descendants: String(gens), nuclear: '1' } : {},
      options?.signal,
    );

    const byName = new Map<string, WikiTreePerson>();
    const byParentNumId = new Map<number, WikiTreePerson[]>();
    for (const p of fetched) {
      byName.set(p.Name, p);
      if (p.Father) {
        const arr = byParentNumId.get(p.Father) ?? [];
        arr.push(p);
        byParentNumId.set(p.Father, arr);
      }
      if (p.Mother) {
        const arr = byParentNumId.get(p.Mother) ?? [];
        arr.push(p);
        byParentNumId.set(p.Mother, arr);
      }
    }

    const root = byName.get(params.personId) ?? this.profileCache.get(params.personId);
    if (!root) {
      const rootErr = this.detectRootProfileError(params.personId, rawPeople, resultByKey);
      if (rootErr) throw rootErr;
      return this.wrapData([], false, {
        rootPersonId: params.personId,
        descendantGenerations: gens,
        truncated: false,
      });
    }

    const included = new Map<string, WikiTreePerson>();
    included.set(root.Name, root);
    let frontier: WikiTreePerson[] = [root];

    for (let g = 0; g < gens && frontier.length > 0; g++) {
      const next: WikiTreePerson[] = [];
      for (const person of frontier) {
        for (const sp of normalizeCollection(person.Spouses)) {
          const fullSp = byName.get(sp.Name) ?? this.profileCache.get(sp.Name) ?? sp;
          if (fullSp.Name && !included.has(fullSp.Name)) {
            included.set(fullSp.Name, fullSp);
          }
        }
        const children: WikiTreePerson[] = [
          ...normalizeCollection(person.Children),
          ...(person.Id ? (byParentNumId.get(person.Id) ?? []) : []),
        ];
        for (const ch of children) {
          const fullCh = byName.get(ch.Name) ?? this.profileCache.get(ch.Name) ?? ch;
          if (fullCh.Name && !included.has(fullCh.Name)) {
            included.set(fullCh.Name, fullCh);
            next.push(fullCh);
          }
        }
      }
      frontier = next;
    }

    const truncated = frontier.some((person) => {
      const children: WikiTreePerson[] = [
        ...normalizeCollection(person.Children),
        ...(person.Id ? (byParentNumId.get(person.Id) ?? []) : []),
      ];
      return children.some((ch) => ch.Name && !included.has(ch.Name));
    });

    return this.wrapData(Array.from(included.values()), false, {
      rootPersonId: params.personId,
      descendantGenerations: gens,
      truncated,
    });
  }

  /**
   * Bounded slice around `rootPerson` returning `complete: false` with `scope`.
   */
  async getAll(
    options?: DataSourceQueryOptions & { rootPersonId?: string },
  ): Promise<SubgraphResponse<WikiTreeData>> {
    const center = options?.rootPersonId ?? this.rootWikiTreeId;
    const [anc, desc] = await Promise.all([
      this.getAncestors({ personId: center, generations: this.defaultGetAllAncestors }, options),
      this.getDescendants(
        { personId: center, generations: this.defaultGetAllDescendants },
        options,
      ),
    ]);

    const merged = new Map<string, WikiTreePerson>();
    for (const p of anc.data.people) merged.set(p.Name, p);
    for (const p of desc.data.people) merged.set(p.Name, p);

    return {
      format: 'wikitree',
      data: {
        people: Array.from(merged.values()),
        mediaIndex: this.buildMediaIndex(merged.values()),
      },
      complete: false,
      scope: {
        rootPersonId: center,
        ancestorGenerations: this.defaultGetAllAncestors,
        descendantGenerations: this.defaultGetAllDescendants,
        truncated: true,
        reason:
          'WikiTree is a lazy remote data source; returning bounded neighborhood around root person.',
      },
    };
  }

  async getMedia(mediaId: string, options?: DataSourceQueryOptions): Promise<MediaAsset | null> {
    if (options?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const personKey = mediaId.startsWith('wikitree-photo:')
      ? mediaId.slice('wikitree-photo:'.length)
      : mediaId;
    const person = this.profileCache.get(personKey);
    const rawPhotoUrl = person?.PhotoData?.url;
    if (!rawPhotoUrl) return null;

    let parsedPhotoUrl: URL;
    try {
      parsedPhotoUrl = new URL(rawPhotoUrl, WIKITREE_PHOTO_BASE);
    } catch {
      return null;
    }
    const isAllowedPhotoUrl =
      parsedPhotoUrl.protocol === 'https:' ||
      (parsedPhotoUrl.protocol === 'http:' &&
        (parsedPhotoUrl.hostname === 'localhost' || parsedPhotoUrl.hostname === '127.0.0.1'));
    if (!isAllowedPhotoUrl) return null;
    const fullUrl = parsedPhotoUrl.href;

    const fetchBytes = async (url: string): Promise<MediaAsset | null> => {
      const resp = await this.fetchImpl(url, { signal: options?.signal });
      if (!resp.ok || resp.status === 202) return null;
      const headerMime = (resp.headers.get('content-type') || '')
        .split(';')[0]!
        .trim()
        .toLowerCase();
      if (headerMime && !headerMime.startsWith('image/')) {
        // Reject HTML error / AWS WAF challenge pages returned instead of image bytes
        return null;
      }
      const mimeType = headerMime || person?.PhotoData?.type || 'image/jpeg';
      const data = await resp.arrayBuffer();
      if (data.byteLength === 0) return null;
      return { mimeType, data };
    };

    if (this.useCorsProxy) {
      this.recordProxyUsage();
      const proxied = await fetchBytes(this.proxiedUrl(fullUrl));
      return proxied ? { ...proxied, usedCorsProxy: true } : null;
    }

    try {
      const direct = await fetchBytes(fullUrl);
      if (direct) return direct;
    } catch (err) {
      if (options?.signal?.aborted) throw err;
    }

    if (!this.allowCorsProxyFallback) {
      return null;
    }

    // Fallback to CORS proxy for www.wikitree.com/photo.php/...
    this.recordProxyUsage();
    const proxied = await fetchBytes(this.proxiedUrl(fullUrl));
    if (proxied) {
      return { ...proxied, usedCorsProxy: true };
    }
    return null;
  }

  getPersonUrl(personId: string): string | null {
    if (!personId || personId.startsWith('~')) return null;
    return `https://www.wikitree.com/wiki/${encodeURIComponent(personId)}`;
  }

  getPersonWebLinks(_personId: string): string[] {
    return [];
  }

  getSearchablePeople(): SearchCandidate[] {
    return Array.from(this.profileCache.values(), (p) => toSearchCandidate(p, 'local'));
  }

  /**
   * Remote search via WikiTree `action=searchPerson` plus direct WikiTree ID lookup.
   */
  async searchRemote(query: string, options?: DataSourceQueryOptions): Promise<SearchCandidate[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];

    // Direct WikiTree ID lookup (e.g. "Windsor-1")
    if (isValidWikiTreeId(trimmed)) {
      const people = await this.fetchPeopleApi([trimmed], {}, options?.signal);
      return people.map((p) => toSearchCandidate(p, 'remote'));
    }

    const tokens = trimmed.split(/\s+/).filter(Boolean);
    const params: Record<string, string> = {
      action: 'searchPerson',
      limit: '15',
      fields:
        'Id,Name,FirstName,LastNameAtBirth,LastNameCurrent,LongName,BirthDate,DeathDate,BirthLocation',
    };
    if (tokens.length === 1) {
      params.LastName = tokens[0]!;
    } else {
      params.FirstName = tokens.slice(0, -1).join(' ');
      params.LastName = tokens[tokens.length - 1]!;
    }

    const json = (await this.callApi(params, options?.signal)) as Array<{
      matches?: WikiTreePerson[];
    }>;
    const matches = Array.isArray(json) ? (json[0]?.matches ?? []) : [];
    for (const m of matches) {
      this.cachePerson(m);
    }
    return matches.filter((m) => Boolean(m?.Name)).map((m) => toSearchCandidate(m, 'remote'));
  }

  dispose(): void {
    if (this.ownsRateLimiter) {
      this.rateLimiter.dispose();
    }
    this.profileCache.clear();
  }

  private buildMediaIndex(people: Iterable<WikiTreePerson>): Record<string, string> {
    const idx: Record<string, string> = {};
    for (const p of people) {
      if (p.Name && p.PhotoData?.url) {
        idx[p.Name] = `wikitree-photo:${p.Name}`;
      }
    }
    return idx;
  }

  private wrapData(
    people: WikiTreePerson[],
    complete: boolean,
    scope?: SubgraphScope,
  ): SubgraphResponse<WikiTreeData> {
    return {
      format: 'wikitree',
      data: {
        people,
        mediaIndex: this.buildMediaIndex(people),
      },
      complete,
      ...(scope ? { scope } : {}),
    };
  }
}

function toSearchCandidate(p: WikiTreePerson, source: 'local' | 'remote'): SearchCandidate {
  const birth = parseGedcomDateToSimple(p.BirthDate);
  const death = parseGedcomDateToSimple(p.DeathDate);
  const name =
    p.LongName ||
    [p.FirstName, p.LastNameCurrent || p.LastNameAtBirth].filter(Boolean).join(' ') ||
    p.Name;
  return {
    id: p.Name,
    name,
    birthYear: birth?.year,
    deathYear: death?.year,
    birthPlace: p.BirthLocation || undefined,
    source,
  };
}
