/**
 * Built-in browser-safe test DataSources for OAKS plugin development & Dev Shell.
 * Zero Node.js dependencies so this module works in both Vitest and browsers.
 */
import { GedcomDataSource } from '@oaksjs/datasource';
import richDemoGedcom from './fixtures/rich-demo.ged?raw';
import singlePersonGedcom from './fixtures/single-person.ged?raw';
import type {
  DataFormat,
  FormatPayload,
  GetAncestorsParams,
  GetDescendantsParams,
  GetPeopleParams,
  SourceInfo,
  SubgraphResponse,
  WikiTreeData,
  WikiTreePerson,
} from '@oaksjs/plugin/types';
import type {
  DataSource,
  DataSourceQueryOptions,
  MediaAsset,
  SearchCandidate,
} from '@oaksjs/shell';

function makePortraitSvgBytes(initials: string, bg: string): Uint8Array {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="120" height="120">
  <rect width="120" height="120" rx="60" fill="${bg}"/>
  <text x="60" y="72" text-anchor="middle" font-family="system-ui,sans-serif" font-size="42" font-weight="700" fill="#ffffff">${initials}</text>
</svg>`;
  return new TextEncoder().encode(svg);
}

/**
 * Rich 4-generation demo GEDCOM exercising diacritics, qualifiers, MAP GPS
 * coordinates, occupations, titles, notes, sources/citations, external links,
 * and portrait media.
 */
export const RICH_DEMO_GEDCOM: string = richDemoGedcom;

/** Minimal 1-person GEDCOM fixture (`Ada Lovelace`) for testing isolated-individual edge cases. */
export const SINGLE_PERSON_GEDCOM: string = singlePersonGedcom;

/** Valid empty GEDCOM fixture (`0 HEAD` / `0 TRLR`) for testing empty-tree UI states. */
export const EMPTY_GEDCOM = `0 HEAD
1 CHAR UTF-8
0 TRLR`;

/**
 * In-memory native WikiTree-format mock DataSource so plugin authors can test
 * native `wikitree` passthrough and `wikitree -> hub/simple/gedcom` conversion offline.
 */
export class MockWikiTreeDataSource implements DataSource<'wikitree'> {
  readonly id = 'devtools-wikitree';
  readonly label = 'Mock WikiTree Profiles (Native WikiTree)';
  readonly nativeFormat = 'wikitree' as const;
  readonly isEager = true;

  private readonly byName = new Map<string, WikiTreePerson>();
  private readonly byId = new Map<number, WikiTreePerson>();
  private readonly media = new Map<string, { mimeType: string; bytes: Uint8Array }>();

  constructor() {
    this.media.set('wt:Windsor-1', {
      mimeType: 'image/svg+xml',
      bytes: makePortraitSvgBytes('EW', '#0f766e'),
    });

    const elizabeth: WikiTreePerson = {
      Id: 101,
      Name: 'Windsor-1',
      FirstName: 'Elizabeth',
      MiddleName: 'Alexandra Mary',
      LastNameAtBirth: 'Windsor',
      LastNameCurrent: 'Windsor',
      LongName: 'Elizabeth Alexandra Mary Windsor',
      Gender: 'Female',
      BirthDate: '1926-04-21',
      BirthLocation: 'Mayfair, London, England',
      DeathDate: '2022-09-08',
      DeathLocation: 'Balmoral Castle, Scotland',
      Father: 102,
      Mother: 103,
      Photo: 'wt:Windsor-1',
      IsLiving: 0,
    };
    const philip: WikiTreePerson = {
      Id: 104,
      Name: 'Mountbatten-1',
      FirstName: 'Philip',
      LastNameAtBirth: 'Schleswig-Holstein-Sonderburg-Glücksburg',
      LastNameCurrent: 'Mountbatten',
      LongName: 'Philip Mountbatten',
      Gender: 'Male',
      BirthDate: '1921-06-10',
      BirthLocation: 'Corfu, Greece',
      DeathDate: '2021-04-09',
      DeathLocation: 'Windsor Castle, England',
      IsLiving: 0,
    };
    const charles: WikiTreePerson = {
      Id: 105,
      Name: 'Windsor-3',
      FirstName: 'Charles',
      MiddleName: 'Philip Arthur George',
      LastNameAtBirth: 'Windsor',
      LastNameCurrent: 'Windsor',
      LongName: 'Charles Philip Arthur George Windsor',
      Gender: 'Male',
      BirthDate: '1948-11-14',
      BirthLocation: 'Buckingham Palace, London, England',
      Father: 104,
      Mother: 101,
      IsLiving: 1,
    };
    const george: WikiTreePerson = {
      Id: 102,
      Name: 'Windsor-2',
      FirstName: 'Albert',
      MiddleName: 'Frederick Arthur George',
      LastNameAtBirth: 'Windsor',
      LastNameCurrent: 'Windsor',
      LongName: 'George VI Windsor',
      Gender: 'Male',
      BirthDate: '1895-12-14',
      DeathDate: '1952-02-06',
      IsLiving: 0,
    };
    const bowesLyon: WikiTreePerson = {
      Id: 103,
      Name: 'Bowes-Lyon-1',
      FirstName: 'Elizabeth',
      LastNameAtBirth: 'Bowes-Lyon',
      LastNameCurrent: 'Windsor',
      LongName: 'Elizabeth Bowes-Lyon',
      Gender: 'Female',
      BirthDate: '1900-08-04',
      DeathDate: '2002-03-30',
      IsLiving: 0,
    };

    const shallow = (p: WikiTreePerson): WikiTreePerson => ({ ...p });
    elizabeth.Spouses = {
      '104': {
        ...shallow(philip),
        marriage_date: '1947-11-20',
        marriage_location: 'Westminster Abbey, London',
      },
    };
    elizabeth.Children = { '105': shallow(charles) };
    elizabeth.Parents = { '102': shallow(george), '103': shallow(bowesLyon) };
    philip.Spouses = {
      '101': {
        ...shallow(elizabeth),
        marriage_date: '1947-11-20',
        marriage_location: 'Westminster Abbey, London',
      },
    };
    philip.Children = { '105': shallow(charles) };
    george.Spouses = { '103': { ...shallow(bowesLyon), marriage_date: '1923-04-26' } };
    george.Children = { '101': shallow(elizabeth) };
    bowesLyon.Spouses = { '102': { ...shallow(george), marriage_date: '1923-04-26' } };
    bowesLyon.Children = { '101': shallow(elizabeth) };
    charles.Parents = { '104': shallow(philip), '101': shallow(elizabeth) };

    for (const p of [elizabeth, philip, charles, george, bowesLyon]) {
      this.byName.set(p.Name, p);
      this.byId.set(p.Id, p);
    }
  }

  private wrap(people: WikiTreePerson[], complete: boolean): SubgraphResponse<WikiTreeData> {
    const mediaIndex: Record<string, string> = {};
    for (const p of people) {
      if (p.Photo) mediaIndex[p.Name] = p.Photo;
    }
    return {
      format: 'wikitree',
      complete,
      data: {
        people,
        ...(Object.keys(mediaIndex).length > 0 ? { mediaIndex } : {}),
      },
    };
  }

  getSourceInfo(): SourceInfo {
    return {
      id: this.id,
      label: this.label,
      nativeFormat: 'wikitree',
      isEager: true,
      personCount: this.byName.size,
    };
  }

  async getDefaultRootPersonId(): Promise<string | null> {
    return 'Windsor-1';
  }

  async getPeople(params: GetPeopleParams): Promise<SubgraphResponse<WikiTreeData>> {
    const depth = Math.max(0, params.depth ?? 0);
    const visited = new Set<string>();
    let frontier = params.ids.filter((id) => this.byName.has(id));
    for (const id of frontier) visited.add(id);

    for (let step = 0; step < depth && frontier.length > 0; step++) {
      const next: string[] = [];
      for (const id of frontier) {
        const p = this.byName.get(id);
        if (!p) continue;
        const relIds: number[] = [];
        if (params.includeParents) {
          if (p.Father) relIds.push(p.Father);
          if (p.Mother) relIds.push(p.Mother);
        }
        if (params.includeSpouses && p.Spouses && !Array.isArray(p.Spouses)) {
          relIds.push(...Object.values(p.Spouses).map((s) => s.Id));
        }
        if (params.includeChildren && p.Children && !Array.isArray(p.Children)) {
          relIds.push(...Object.values(p.Children).map((c) => c.Id));
        }
        for (const numId of relIds) {
          const target = this.byId.get(numId);
          if (target && !visited.has(target.Name)) {
            visited.add(target.Name);
            next.push(target.Name);
          }
        }
      }
      frontier = next;
    }

    const people = [...visited]
      .map((id) => this.byName.get(id))
      .filter((p): p is WikiTreePerson => Boolean(p));
    return this.wrap(people, false);
  }

  async getAncestors(params: GetAncestorsParams): Promise<SubgraphResponse<WikiTreeData>> {
    return this.getPeople({
      ids: [params.personId],
      depth: params.generations,
      includeParents: true,
    });
  }

  async getDescendants(params: GetDescendantsParams): Promise<SubgraphResponse<WikiTreeData>> {
    return this.getPeople({
      ids: [params.personId],
      depth: params.generations,
      includeChildren: true,
      includeSpouses: true,
    });
  }

  async getAll(): Promise<SubgraphResponse<WikiTreeData>> {
    return this.wrap([...this.byName.values()], true);
  }

  async getMedia(mediaId: string): Promise<MediaAsset | null> {
    const item = this.media.get(mediaId);
    if (!item) return null;
    const copy = item.bytes.slice();
    return { mimeType: item.mimeType, data: copy.buffer };
  }

  getPersonUrl(personId: string): string | null {
    return this.byName.has(personId)
      ? `https://www.wikitree.com/wiki/${encodeURIComponent(personId)}`
      : null;
  }

  getPersonWebLinks(): string[] {
    return [];
  }

  getSearchablePeople(): SearchCandidate[] {
    const parseYear = (s?: string) => {
      const m = /^(\d{4})/.exec(s ?? '');
      return m ? Number(m[1]) : undefined;
    };
    return [...this.byName.values()].map((p) => ({
      id: p.Name,
      name: p.LongName ?? p.Name,
      birthYear: parseYear(p.BirthDate),
      deathYear: parseYear(p.DeathDate),
      source: 'local' as const,
    }));
  }

  dispose(): void {
    // nothing to dispose
  }
}

/** Synthetic error condition injected by `FaultInjectingLazyDataSource`. */
export type FaultMode = 'none' | 'rate-limit' | 'network-error' | 'timeout';

/** Configuration options for `FaultInjectingLazyDataSource`. */
export interface FaultInjectingLazyOptions {
  id?: string;
  label?: string;
  /** Artificial latency in ms applied to every query (honors AbortSignal). Default 250 ms. */
  delayMs?: number;
  /** Optional injected failure mode. Default `'none'`. */
  faultMode?: FaultMode;
  /** Bounded generation depth returned by `getAll()` to simulate a lazy source. Default `1`. */
  lazyAllGenerations?: number;
}

function waitWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function makeFaultError(mode: Exclude<FaultMode, 'none'>): Error & { code: string } {
  if (mode === 'rate-limit') {
    return Object.assign(new Error('Simulated 429 rate limit exceeded'), { code: 'RATE_LIMITED' });
  }
  if (mode === 'timeout') {
    return Object.assign(new Error('Simulated upstream query timeout'), { code: 'TIMEOUT' });
  }
  return Object.assign(new Error('Simulated upstream network failure'), { code: 'NETWORK_ERROR' });
}

/**
 * Wraps any eager `DataSource` to behave like a slow, bounded, lazy remote
 * source (`isEager: false`, `complete: false`) with live latency & fault controls.
 */
export class FaultInjectingLazyDataSource<
  F extends DataFormat = DataFormat,
> implements DataSource<F> {
  readonly id: string;
  readonly label: string;
  readonly nativeFormat: F;
  readonly isEager = false;
  delayMs: number;
  faultMode: FaultMode;
  lazyAllGenerations: number;
  private readonly inner: DataSource<F>;

  constructor(inner: DataSource<F>, options: FaultInjectingLazyOptions = {}) {
    this.inner = inner;
    this.id = options.id ?? `${inner.id}-lazy`;
    this.label = options.label ?? `${inner.label} (Simulated Lazy)`;
    this.nativeFormat = inner.nativeFormat;
    this.delayMs = options.delayMs ?? 250;
    this.faultMode = options.faultMode ?? 'none';
    this.lazyAllGenerations = options.lazyAllGenerations ?? 1;
  }

  getSourceInfo(): SourceInfo {
    const base = this.inner.getSourceInfo();
    const { personCount: _omitted, ...rest } = base;
    return {
      ...rest,
      id: this.id,
      label: this.label,
      isEager: false,
    };
  }

  private async beforeQuery(signal?: AbortSignal): Promise<void> {
    await waitWithAbort(this.delayMs, signal);
    if (this.faultMode !== 'none') {
      throw makeFaultError(this.faultMode);
    }
  }

  async getDefaultRootPersonId(): Promise<string | null> {
    return this.inner.getDefaultRootPersonId();
  }

  async getPeople(
    params: GetPeopleParams,
    options?: DataSourceQueryOptions,
  ): Promise<SubgraphResponse<FormatPayload<F>>> {
    await this.beforeQuery(options?.signal);
    const res = await this.inner.getPeople(params, options);
    return { ...res, complete: false };
  }

  async getAncestors(
    params: GetAncestorsParams,
    options?: DataSourceQueryOptions,
  ): Promise<SubgraphResponse<FormatPayload<F>>> {
    await this.beforeQuery(options?.signal);
    const res = await this.inner.getAncestors(params, options);
    return { ...res, complete: false };
  }

  async getDescendants(
    params: GetDescendantsParams,
    options?: DataSourceQueryOptions,
  ): Promise<SubgraphResponse<FormatPayload<F>>> {
    await this.beforeQuery(options?.signal);
    const res = await this.inner.getDescendants(params, options);
    return { ...res, complete: false };
  }

  async getAll(
    options?: DataSourceQueryOptions & { rootPersonId?: string },
  ): Promise<SubgraphResponse<FormatPayload<F>>> {
    await this.beforeQuery(options?.signal);
    const rootId = options?.rootPersonId ?? (await this.inner.getDefaultRootPersonId());
    if (!rootId) {
      const empty = await this.inner.getAll(options);
      return {
        ...empty,
        complete: false,
        scope: { truncated: true, reason: 'Simulated lazy remote source (no root person)' },
      };
    }
    const bounded = await this.inner.getPeople(
      {
        ids: [rootId],
        depth: this.lazyAllGenerations,
        includeParents: true,
        includeSpouses: true,
        includeChildren: true,
        includeSiblings: true,
      },
      options,
    );
    return {
      ...bounded,
      complete: false,
      scope: {
        rootPersonId: rootId,
        ancestorGenerations: this.lazyAllGenerations,
        descendantGenerations: this.lazyAllGenerations,
        truncated: true,
        reason: 'Simulated lazy remote source (bounded neighborhood)',
      },
    };
  }

  async getMedia(mediaId: string, options?: DataSourceQueryOptions): Promise<MediaAsset | null> {
    await this.beforeQuery(options?.signal);
    return this.inner.getMedia(mediaId, options);
  }

  getPersonUrl(personId: string): Promise<string | null> | string | null {
    return this.inner.getPersonUrl(personId);
  }

  getPersonWebLinks(personId: string): Promise<string[]> | string[] {
    return this.inner.getPersonWebLinks(personId);
  }

  getSearchablePeople(): Promise<SearchCandidate[]> | SearchCandidate[] {
    return this.inner.getSearchablePeople?.() ?? [];
  }

  dispose(): void {
    // Do not dispose shared inner DataSource; caller owns its lifecycle
  }
}

/** Standard set of mock datasets returned by `createBuiltInDataSources` for local dev and tests. */
export interface BuiltInDataSources {
  rich: GedcomDataSource;
  lazy: FaultInjectingLazyDataSource<'gedcom'>;
  wikitree: MockWikiTreeDataSource;
  single: GedcomDataSource;
  empty: GedcomDataSource;
}

/** Creates the standard suite of built-in datasets used by the OAKS Dev Shell. */
export function createBuiltInDataSources(): BuiltInDataSources {
  const mediaFiles = new Map<string, { mimeType: string; bytes: Uint8Array }>([
    [
      'media/lukasz.svg',
      { mimeType: 'image/svg+xml', bytes: makePortraitSvgBytes('ŁK', '#2563eb') },
    ],
    ['media/maja.svg', { mimeType: 'image/svg+xml', bytes: makePortraitSvgBytes('MN', '#059669') }],
    [
      'media/piotr.svg',
      { mimeType: 'image/svg+xml', bytes: makePortraitSvgBytes('PK', '#7c3aed') },
    ],
  ]);

  const rich = new GedcomDataSource({
    id: 'devtools-rich',
    label: 'Rich 4-Gen Family (GEDCOM + Media + Coords)',
    gedcomText: RICH_DEMO_GEDCOM,
    mediaFiles,
  });

  const lazy = new FaultInjectingLazyDataSource(rich, {
    id: 'devtools-lazy',
    label: 'Simulated Lazy/Partial Source',
    delayMs: 250,
    faultMode: 'none',
    lazyAllGenerations: 1,
  });

  const wikitree = new MockWikiTreeDataSource();

  const single = new GedcomDataSource({
    id: 'devtools-single',
    label: 'Single Person (Ada Lovelace)',
    gedcomText: SINGLE_PERSON_GEDCOM,
  });

  const empty = new GedcomDataSource({
    id: 'devtools-empty',
    label: 'Empty Tree (0 People)',
    gedcomText: EMPTY_GEDCOM,
  });

  return { rich, lazy, wikitree, single, empty };
}
