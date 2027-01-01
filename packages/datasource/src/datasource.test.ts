import fs from 'node:fs';
import 'fake-indexeddb/auto';
import { zipSync, strToU8 } from 'fflate';
import { describe, expect, it, vi } from 'vitest';
import type { WikiTreePerson } from '@oaksjs/plugin/types';
import { convertSubgraph, validateAndOpenPersonLink, type DataSource } from '@oaksjs/shell';
import { GedcomDataSource, parseGedcomRecords } from './gedcom-source.js';
import { loadGedcomFromUrl, normalizeGedcomUrl } from './gedcom-url-source.js';
import { LocalTreeStore, MemoryTreeStore } from './indexeddb-store.js';
import { isValidWikiTreeId, WikiTreeDataSource } from './wikitree-source.js';

/**
 * 3-generation synthetic GEDCOM fixture:
 * Grandparents: I4 (Jan Sr) + I5 (Maria) -> F2 -> Child I2 (Piotr)
 * Parents:      I2 (Piotr) + I3 (Anna)   -> F1 -> Children I1 (Łukasz), I6 (Katarzyna)
 * Child:        I1 (Łukasz) + I7 (Ewa)   -> F3 -> Child I8 (Marek)
 */
const SAMPLE_GEDCOM = fs.readFileSync(
  new URL('./fixtures/sample-tree.ged', import.meta.url),
  'utf8',
);

/**
 * Shared DataSource Conformance Suite verifying exact OAKS v1 contracts
 * across every DataSource implementation.
 */
function runDataSourceConformanceSuite(
  name: string,
  createDs: () => Promise<DataSource>,
  ids: {
    rootId: string;
    parentIds: string[];
    grandparentIds: string[];
    childIds: string[];
    spouseIds: string[];
    expectCompleteGetAll: boolean;
  },
) {
  describe(`DataSource Conformance Suite: ${name}`, () => {
    it('enforces exact getAncestors generation semantics (0, 1, 2) and unfetched frontiers', async () => {
      const ds = await createDs();
      try {
        const g0 = convertSubgraph(
          await ds.getAncestors({ personId: ids.rootId, generations: 0 }),
          'simple',
        );
        expect(g0.data.individuals.map((i) => i.id)).toEqual([ids.rootId]);
        // Frontier check: root still references its parent family ID even though family wasn't fetched
        expect(g0.data.individuals[0]!.famc.length).toBeGreaterThan(0);

        const g1 = convertSubgraph(
          await ds.getAncestors({ personId: ids.rootId, generations: 1 }),
          'simple',
        );
        const g1Ids = new Set(g1.data.individuals.map((i) => i.id));
        expect(g1Ids.has(ids.rootId)).toBe(true);
        for (const p of ids.parentIds) expect(g1Ids.has(p)).toBe(true);
        for (const gp of ids.grandparentIds) expect(g1Ids.has(gp)).toBe(false);

        const g2 = convertSubgraph(
          await ds.getAncestors({ personId: ids.rootId, generations: 2 }),
          'simple',
        );
        const g2Ids = new Set(g2.data.individuals.map((i) => i.id));
        for (const gp of ids.grandparentIds) expect(g2Ids.has(gp)).toBe(true);
      } finally {
        ds.dispose();
      }
    });

    it('enforces exact getDescendants generation semantics (0, 1)', async () => {
      const ds = await createDs();
      try {
        const d0 = convertSubgraph(
          await ds.getDescendants({ personId: ids.rootId, generations: 0 }),
          'simple',
        );
        expect(d0.data.individuals.map((i) => i.id)).toEqual([ids.rootId]);

        const d1 = convertSubgraph(
          await ds.getDescendants({ personId: ids.rootId, generations: 1 }),
          'simple',
        );
        const d1Ids = new Set(d1.data.individuals.map((i) => i.id));
        expect(d1Ids.has(ids.rootId)).toBe(true);
        for (const ch of ids.childIds) expect(d1Ids.has(ch)).toBe(true);
        for (const sp of ids.spouseIds) expect(d1Ids.has(sp)).toBe(true);
      } finally {
        ds.dispose();
      }
    });

    it('enforces getPeople depth: 0 vs depth: 1 relation flags', async () => {
      const ds = await createDs();
      try {
        const p0 = convertSubgraph(await ds.getPeople({ ids: [ids.rootId], depth: 0 }), 'simple');
        expect(p0.data.individuals.map((i) => i.id)).toEqual([ids.rootId]);

        const p1 = convertSubgraph(
          await ds.getPeople({ ids: [ids.rootId], depth: 1, includeParents: true }),
          'simple',
        );
        const p1Ids = new Set(p1.data.individuals.map((i) => i.id));
        expect(p1Ids.has(ids.rootId)).toBe(true);
        for (const p of ids.parentIds) expect(p1Ids.has(p)).toBe(true);
      } finally {
        ds.dispose();
      }
    });

    it('respects AbortSignal cancellation', async () => {
      const ds = await createDs();
      try {
        const ac = new AbortController();
        ac.abort();
        await expect(
          ds.getAncestors({ personId: ids.rootId, generations: 2 }, { signal: ac.signal }),
        ).rejects.toThrow();
      } finally {
        ds.dispose();
      }
    });

    it('returns expected getAll complete flag and scope', async () => {
      const ds = await createDs();
      try {
        const all = await ds.getAll({ rootPersonId: ids.rootId });
        expect(all.complete).toBe(ids.expectCompleteGetAll);
        if (!ids.expectCompleteGetAll) {
          expect(all.scope?.truncated).toBe(true);
        }
      } finally {
        ds.dispose();
      }
    });
  });
}

// 1. Conformance for GEDCOM / GEDZIP DataSource
runDataSourceConformanceSuite(
  'GedcomDataSource',
  async () =>
    new GedcomDataSource({ id: 'ged-test', label: 'Test GED', gedcomText: SAMPLE_GEDCOM }),
  {
    rootId: 'I1',
    parentIds: ['I2', 'I3'],
    grandparentIds: ['I4', 'I5'],
    childIds: ['I8'],
    spouseIds: ['I7'],
    expectCompleteGetAll: true,
  },
);

// 2. Conformance for GEDCOM URL DataSource (mocked fetch)
runDataSourceConformanceSuite(
  'GedcomUrlDataSource',
  async () => {
    const res = await loadGedcomFromUrl({
      url: 'https://example.test/sample.ged',
      fetchImpl: (async () =>
        new Response(SAMPLE_GEDCOM, { status: 200 })) as unknown as typeof fetch,
    });
    return res.dataSource;
  },
  {
    rootId: 'I1',
    parentIds: ['I2', 'I3'],
    grandparentIds: ['I4', 'I5'],
    childIds: ['I8'],
    spouseIds: ['I7'],
    expectCompleteGetAll: true,
  },
);

// 3. Conformance for WikiTreeDataSource (mocked WikiTree API)
const mockWikiTreeDb: Record<string, WikiTreePerson> = {
  'Kowalski-1': {
    Id: 1,
    Name: 'Kowalski-1',
    FirstName: 'Lukasz',
    LastNameAtBirth: 'Kowalski',
    Gender: 'Male',
    Father: 2,
    Mother: 3,
    PhotoData: { url: '/photo.php/thumb/1.jpg', type: 'image/jpeg' },
    Spouses: { '7': { Id: 7, Name: 'Zielinska-1', FirstName: 'Ewa', Gender: 'Female' } },
    Children: {
      '8': { Id: 8, Name: 'Kowalski-8', FirstName: 'Marek', Gender: 'Male', Father: 1, Mother: 7 },
    },
    Parents: {
      '2': { Id: 2, Name: 'Kowalski-2', FirstName: 'Piotr', Gender: 'Male', Father: 4, Mother: 5 },
      '3': { Id: 3, Name: 'Nowak-3', FirstName: 'Anna', Gender: 'Female' },
    },
  },
  'Kowalski-2': {
    Id: 2,
    Name: 'Kowalski-2',
    FirstName: 'Piotr',
    LastNameAtBirth: 'Kowalski',
    Gender: 'Male',
    Father: 4,
    Mother: 5,
    Parents: {
      '4': { Id: 4, Name: 'Kowalski-4', FirstName: 'Jan', Gender: 'Male' },
      '5': { Id: 5, Name: 'Wisniewska-5', FirstName: 'Maria', Gender: 'Female' },
    },
  },
  'Nowak-3': {
    Id: 3,
    Name: 'Nowak-3',
    FirstName: 'Anna',
    LastNameAtBirth: 'Nowak',
    Gender: 'Female',
  },
  'Kowalski-4': {
    Id: 4,
    Name: 'Kowalski-4',
    FirstName: 'Jan',
    LastNameAtBirth: 'Kowalski',
    Gender: 'Male',
  },
  'Wisniewska-5': {
    Id: 5,
    Name: 'Wisniewska-5',
    FirstName: 'Maria',
    LastNameAtBirth: 'Wisniewska',
    Gender: 'Female',
  },
  'Zielinska-1': {
    Id: 7,
    Name: 'Zielinska-1',
    FirstName: 'Ewa',
    LastNameAtBirth: 'Zielinska',
    Gender: 'Female',
  },
  'Kowalski-8': {
    Id: 8,
    Name: 'Kowalski-8',
    FirstName: 'Marek',
    LastNameAtBirth: 'Kowalski',
    Gender: 'Male',
    Father: 1,
    Mother: 7,
  },
};

const TEST_CORS_PROXY = 'https://proxy.example/';

function createMockWikiTreeFetch(): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const urlStr = String(input);
    const parsed = new URL(urlStr.replace(TEST_CORS_PROXY, ''));
    const action = parsed.searchParams.get('action');
    if (action === 'getPeople') {
      const keys = (parsed.searchParams.get('keys') ?? '').split(',').filter(Boolean);
      const anc = Number(parsed.searchParams.get('ancestors') ?? '0');
      const desc = Number(parsed.searchParams.get('descendants') ?? '0');
      const nuclear = Number(parsed.searchParams.get('nuclear') ?? '0');
      const out: Record<string, WikiTreePerson> = {};
      const byNumericId = new Map(Object.values(mockWikiTreeDb).map((p) => [p.Id, p]));
      const addPerson = (p: WikiTreePerson | undefined) => {
        if (p) out[p.Name] = p;
      };
      for (const k of keys) {
        addPerson(mockWikiTreeDb[k]);
      }
      let ancFrontier = Object.values(out);
      for (let g = 0; g < anc; g++) {
        const next: WikiTreePerson[] = [];
        for (const p of ancFrontier) {
          for (const pid of [p.Father, p.Mother]) {
            const par = pid ? byNumericId.get(pid) : undefined;
            if (par && !out[par.Name]) {
              addPerson(par);
              next.push(par);
            }
          }
        }
        ancFrontier = next;
      }
      let descFrontier = keys
        .map((k) => mockWikiTreeDb[k])
        .filter((p): p is WikiTreePerson => Boolean(p));
      for (let g = 0; g < desc; g++) {
        const next: WikiTreePerson[] = [];
        for (const p of descFrontier) {
          for (const candidate of Object.values(mockWikiTreeDb)) {
            if ((candidate.Father === p.Id || candidate.Mother === p.Id) && !out[candidate.Name]) {
              addPerson(candidate);
              next.push(candidate);
            }
          }
        }
        descFrontier = next;
      }
      // Mirror WikiTree's real semantics: nuclear expands parents, children, spouses, and siblings
      // on top of the current result set (so combining nuclear with ancestors/descendants is 2 hops).
      let nucFrontier = Object.values(out);
      for (let g = 0; g < nuclear; g++) {
        const next: WikiTreePerson[] = [];
        const addNext = (rel: WikiTreePerson | undefined) => {
          if (rel && !out[rel.Name]) {
            addPerson(rel);
            next.push(rel);
          }
        };
        for (const p of nucFrontier) {
          if (p.Father) addNext(byNumericId.get(p.Father));
          if (p.Mother) addNext(byNumericId.get(p.Mother));
          const spouses = p.Spouses
            ? Array.isArray(p.Spouses)
              ? p.Spouses
              : Object.values(p.Spouses)
            : [];
          for (const sp of spouses) addNext(mockWikiTreeDb[sp.Name] ?? sp);
          for (const candidate of Object.values(mockWikiTreeDb)) {
            if (candidate.Father === p.Id || candidate.Mother === p.Id) addNext(candidate);
            if (
              (p.Father && candidate.Father === p.Father) ||
              (p.Mother && candidate.Mother === p.Mother)
            ) {
              addNext(candidate);
            }
          }
        }
        nucFrontier = next;
      }
      return new Response(JSON.stringify([{ people: out }]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (action === 'searchPerson') {
      return new Response(JSON.stringify([{ matches: [mockWikiTreeDb['Kowalski-1']] }]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (urlStr.includes('photo.php')) {
      if (!urlStr.startsWith(TEST_CORS_PROXY)) {
        throw new TypeError('CORS blocked direct photo fetch');
      }
      return new Response(new Uint8Array([0xff, 0xd8, 0xff]), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    }
    return new Response('not found', { status: 404 });
  }) as unknown as typeof fetch;
}

runDataSourceConformanceSuite(
  'WikiTreeDataSource',
  async () =>
    new WikiTreeDataSource({
      rootWikiTreeId: 'Kowalski-1',
      onWikiTreeDomain: true,
      corsProxyUrl: TEST_CORS_PROXY,
      fetchImpl: createMockWikiTreeFetch(),
    }),
  {
    rootId: 'Kowalski-1',
    parentIds: ['Kowalski-2', 'Nowak-3'],
    grandparentIds: ['Kowalski-4', 'Wisniewska-5'],
    childIds: ['Kowalski-8'],
    spouseIds: ['Zielinska-1'],
    expectCompleteGetAll: false,
  },
);

describe('GEDZIP (.gdz) extraction, IndexedDB persistence, URL normalization & WikiTree extras', () => {
  it('extracts .ged and companion media from a .gdz zip archive and resolves getMedia', async () => {
    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    const zipped = zipSync({
      'tree.ged': strToU8(SAMPLE_GEDCOM),
      'media/lukasz.png': fakePng,
    });
    const ds = GedcomDataSource.fromBuffer('gdz-1', 'family.gdz', zipped);
    expect(ds.individualCount).toBe(8);
    const media = await ds.getMedia('O1');
    expect(media?.mimeType).toBe('image/png');
    expect(new Uint8Array(media!.data)).toEqual(fakePng);
    expect(ds.getPersonWebLinks('I1')).toEqual(['https://example.org/lukasz']);
  });

  it('persists, reloads, lists, measures usage, and deletes trees in IndexedDB', async () => {
    const store = new LocalTreeStore(`test-db-${Date.now()}`);
    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const zipped = zipSync({
      'tree.ged': strToU8(SAMPLE_GEDCOM),
      'media/lukasz.png': fakePng,
    });
    const saved = await store.saveFile('family.gdz', zipped);
    expect(saved.metadata.individualCount).toBe(8);
    expect(saved.metadata.mediaCount).toBe(1);

    const list = await store.listStoredTrees();
    expect(list).toHaveLength(1);
    expect((await store.getStorageUsage()).treeCount).toBe(1);

    const reloaded = await store.loadTree(saved.metadata.id);
    expect(reloaded?.dataSource.individualCount).toBe(8);
    const reloadedMedia = await reloaded?.dataSource.getMedia('O1');
    expect(new Uint8Array(reloadedMedia!.data)).toEqual(fakePng);

    await store.deleteTree(saved.metadata.id);
    expect(await store.listStoredTrees()).toHaveLength(0);
  });

  it('normalizes Google Drive URLs and falls back to configured CORS proxy with provenance flag', async () => {
    expect(normalizeGedcomUrl('https://drive.google.com/file/d/ABC123xyz/view?usp=sharing')).toBe(
      'https://drive.google.com/uc?id=ABC123xyz&export=download',
    );
    expect(normalizeGedcomUrl('https://drive.google.com/open?id=DEF456')).toBe(
      'https://drive.google.com/uc?id=DEF456&export=download',
    );

    const fetchMock = vi.fn(async (url: string) => {
      if (!url.startsWith(TEST_CORS_PROXY)) {
        throw new TypeError('CORS failed');
      }
      return new Response(SAMPLE_GEDCOM, { status: 200 });
    });

    const loaded = await loadGedcomFromUrl({
      url: 'https://remote.example/tree.ged',
      corsProxyUrl: TEST_CORS_PROXY,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(loaded.usedCorsProxy).toBe(true);
    expect(loaded.proxyOrigin).toBe('https://proxy.example');
    expect(loaded.dataSource.getSourceInfo().usedCorsProxy).toBe(true);
    expect(loaded.dataSource.individualCount).toBe(8);
  });

  it('fetches remote OBJE.FILE HTTPS media URLs (respecting CORS proxy opt-in) and rejects unindexed URLs', async () => {
    const remoteGed = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Jan /Kowalski/
1 OBJE @O1@
0 @O1@ OBJE
1 FILE https://cdn.example/photos/jan.jpg
2 FORM jpg
0 TRLR`;
    const fakeJpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    const requestedUrls: string[] = [];

    const fetchMock = vi.fn(async (url: string) => {
      requestedUrls.push(url);
      if (url === `${TEST_CORS_PROXY}https://cdn.example/tree.ged`) {
        return new Response(remoteGed, { status: 200 });
      }
      if (url === `${TEST_CORS_PROXY}https://cdn.example/photos/jan.jpg`) {
        return new Response(fakeJpg, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }
      throw new TypeError('CORS blocked');
    });

    const loaded = await loadGedcomFromUrl({
      url: 'https://cdn.example/tree.ged',
      useCorsProxy: true,
      allowCorsProxyFallback: false,
      corsProxyUrl: TEST_CORS_PROXY,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const asset = await loaded.dataSource.getMedia('O1');
    expect(asset).not.toBeNull();
    expect(asset!.mimeType).toBe('image/jpeg');
    expect(asset!.usedCorsProxy).toBe(true);
    expect(new Uint8Array(asset!.data)).toEqual(fakeJpg);

    // Arbitrary unindexed URL must NEVER be fetched
    const unindexed = await loaded.dataSource.getMedia('https://evil.example/leak.png');
    expect(unindexed).toBeNull();
    expect(requestedUrls.some((u) => u.includes('evil.example'))).toBe(false);
  });

  it('validates WikiTree IDs, supports remote search, and falls back to CORS proxy for photos', async () => {
    expect(isValidWikiTreeId('Windsor-1')).toBe(true);
    expect(isValidWikiTreeId('Skłodowska-2')).toBe(true);
    expect(isValidWikiTreeId('Żółkiewski-15')).toBe(true);
    expect(isValidWikiTreeId('Dvořák-4')).toBe(true);
    expect(isValidWikiTreeId("O'Brien-42")).toBe(true);
    expect(isValidWikiTreeId('St. John-1')).toBe(true);
    expect(isValidWikiTreeId('not-a-valid-id')).toBe(false);
    expect(isValidWikiTreeId('-123')).toBe(false);
    expect(() => new WikiTreeDataSource({ rootWikiTreeId: 'bad' })).toThrow();

    const wt = new WikiTreeDataSource({
      rootWikiTreeId: 'Kowalski-1',
      onWikiTreeDomain: true,
      corsProxyUrl: TEST_CORS_PROXY,
      fetchImpl: createMockWikiTreeFetch(),
    });
    await wt.validateRoot();
    const hits = await wt.searchRemote('Kowalski');
    expect(hits[0]?.id).toBe('Kowalski-1');

    const photo = await wt.getMedia('wikitree-photo:Kowalski-1');
    expect(photo?.usedCorsProxy).toBe(true);
    expect(photo?.mimeType).toBe('image/jpeg');
    expect(wt.getSourceInfo().usedCorsProxy).toBe(true);
    expect(wt.getPersonUrl('Kowalski-1')).toBe('https://www.wikitree.com/wiki/Kowalski-1');
    wt.dispose();
  });

  it('respects allowCorsProxyFallback: false and explicit useCorsProxy: true on WikiTreeDataSource', async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (url: string) => {
      calls.push(url);
      if (!url.startsWith(TEST_CORS_PROXY)) {
        throw new TypeError('CORS blocked');
      }
      return new Response(JSON.stringify([{ people: { '1': mockWikiTreeDb['Kowalski-1'] } }]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const directOnly = new WikiTreeDataSource({
      rootWikiTreeId: 'Kowalski-1',
      onWikiTreeDomain: false,
      allowCorsProxyFallback: false,
      corsProxyUrl: TEST_CORS_PROXY,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await expect(directOnly.validateRoot()).rejects.toThrow('CORS blocked');
    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toContain('proxy.example');
    directOnly.dispose();

    const optedIn = new WikiTreeDataSource({
      rootWikiTreeId: 'Kowalski-1',
      onWikiTreeDomain: false,
      useCorsProxy: true,
      allowCorsProxyFallback: false,
      corsProxyUrl: TEST_CORS_PROXY,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const root = await optedIn.validateRoot();
    expect(root.Name).toBe('Kowalski-1');
    expect(optedIn.getSourceInfo().usedCorsProxy).toBe(true);
    optedIn.dispose();
  });

  it('rejects non-image HTTP 202 / text/html WAF challenge responses in WikiTreeDataSource.getMedia', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('action=getPeople')) {
        return new Response(JSON.stringify([{ people: { '1': mockWikiTreeDb['Kowalski-1'] } }]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      // Simulate www.wikitree.com returning AWS WAF challenge (HTTP 202 text/html) via CORS proxy
      return new Response('<html>challenge</html>', {
        status: 202,
        headers: { 'content-type': 'text/html; charset=UTF-8', 'x-amzn-waf-action': 'challenge' },
      });
    });

    const wt = new WikiTreeDataSource({
      rootWikiTreeId: 'Kowalski-1',
      useCorsProxy: true,
      allowCorsProxyFallback: false,
      corsProxyUrl: TEST_CORS_PROXY,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await wt.validateRoot();
    const photo = await wt.getMedia('wikitree-photo:Kowalski-1');
    expect(photo).toBeNull();
    wt.dispose();
  });

  it('includes children and siblings in getPeople from flat WikiTree action=getPeople responses without nested Children/Siblings arrays', async () => {
    // Mirrors real WikiTree action=getPeople response for Sagtyński-1 (no nested Children/Siblings fields)
    const flatPeople: Record<string, WikiTreePerson> = {
      '16670016': {
        Id: 16670016,
        Name: 'Sagtyński-1',
        FirstName: 'Aleksander',
        LastNameAtBirth: 'Sagtyński',
        Gender: 'Male',
        Father: 0,
        Mother: 0,
        Spouses: [{ Id: 16670026, Name: 'Michałowska-3', FirstName: 'Julianna', Gender: 'Female' }],
      },
      '16670026': {
        Id: 16670026,
        Name: 'Michałowska-3',
        FirstName: 'Julianna',
        LastNameAtBirth: 'Michałowska',
        Gender: 'Female',
        Father: 0,
        Mother: 0,
        Spouses: [{ Id: 16670016, Name: 'Sagtyński-1', FirstName: 'Aleksander', Gender: 'Male' }],
      },
      '16669979': {
        Id: 16669979,
        Name: 'Sagtyńska-1',
        FirstName: 'Salomea',
        LastNameAtBirth: 'Sagtyńska',
        Gender: 'Female',
        Father: 16670016,
        Mother: 16670026,
      },
      '16669980': {
        Id: 16669980,
        Name: 'Sagtyński-2',
        FirstName: 'Jan',
        LastNameAtBirth: 'Sagtyński',
        Gender: 'Male',
        Father: 16670016,
        Mother: 16670026,
      },
    };
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify([{ people: flatPeople }]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );

    const wt = new WikiTreeDataSource({
      rootWikiTreeId: 'Sagtyński-1',
      onWikiTreeDomain: true,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const parentRes = await wt.getPeople({
      ids: ['Sagtyński-1'],
      depth: 1,
      includeParents: true,
      includeSpouses: true,
      includeChildren: true,
      includeSiblings: true,
    });
    const parentNames = parentRes.data.people.map((p) => p.Name);
    expect(parentNames).toContain('Sagtyński-1');
    expect(parentNames).toContain('Michałowska-3');
    expect(parentNames).toContain('Sagtyńska-1');
    expect(parentNames).toContain('Sagtyński-2');

    // Sibling lookup from child's perspective via shared Father/Mother IDs
    const childRes = await wt.getPeople({
      ids: ['Sagtyńska-1'],
      depth: 1,
      includeParents: true,
      includeSiblings: true,
    });
    const childNames = childRes.data.people.map((p) => p.Name);
    expect(childNames).toContain('Sagtyńska-1');
    expect(childNames).toContain('Sagtyński-1');
    expect(childNames).toContain('Michałowska-3');
    expect(childNames).toContain('Sagtyński-2');

    // Hub conversion links children under the parents' spouse family
    const hub = convertSubgraph(parentRes, 'hub');
    const father = hub.data.people.find((p) => p.id === 'Sagtyński-1')!;
    const spouseFam = hub.data.families.find((f) => father.spouseFamilyIds.includes(f.id))!;
    expect(spouseFam.childIds).toContain('Sagtyńska-1');
    expect(spouseFam.childIds).toContain('Sagtyński-2');

    wt.dispose();
  });

  it('throws PRIVATE_PROFILE on validateRoot when WikiTree returns a redacted private stub without Name', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify([
            {
              status: '',
              resultByKey: { 'Hartenthaler-1': { Id: 3072007 } },
              people: {
                '-1': {
                  Id: -1,
                  Privacy: 20,
                  Privacy_IsPrivate: true,
                  Privacy_IsPublic: false,
                  Privacy_IsOpen: false,
                  Privacy_IsAtLeastPublic: false,
                },
              },
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    );

    const wt = new WikiTreeDataSource({
      rootWikiTreeId: 'Hartenthaler-1',
      onWikiTreeDomain: true,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await expect(wt.validateRoot()).rejects.toMatchObject({
      code: 'PRIVATE_PROFILE',
      message: expect.stringMatching(/private/i),
    });
    wt.dispose();
  });

  it('throws NOT_FOUND on validateRoot when WikiTree reports an invalid/non-existent profile', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify([
            {
              status: '',
              resultByKey: {
                'NonExistent-999999': { status: 'Invalid profile', Id: null },
              },
              people: [],
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    );

    const wt = new WikiTreeDataSource({
      rootWikiTreeId: 'NonExistent-999999',
      onWikiTreeDomain: true,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await expect(wt.validateRoot()).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: expect.stringMatching(/not found/i),
    });
    wt.dispose();
  });

  it('filters out redacted private relative stubs from getPeople responses', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify([
            {
              people: {
                '1': mockWikiTreeDb['Kowalski-1'],
                '-1': {
                  Id: -1,
                  Privacy: 20,
                  Privacy_IsPrivate: true,
                },
              },
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    );

    const wt = new WikiTreeDataSource({
      rootWikiTreeId: 'Kowalski-1',
      onWikiTreeDomain: true,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const res = await wt.getPeople({ ids: ['Kowalski-1'], depth: 1, includeParents: true });
    expect(res.data.people.every((p) => Boolean(p.Name))).toBe(true);
    expect(res.data.people.map((p) => p.Name)).toEqual(['Kowalski-1', 'Kowalski-2', 'Nowak-3']);
    wt.dispose();
  });
});

describe('Streaming GEDCOM AST parser (parseGedcomRecords)', () => {
  it('populates numeric level on every node and handles BOM, LF, CRLF, and CR line endings', () => {
    const base = [
      '0 HEAD',
      '1 SOUR TestApp',
      '2 VERS 1.0',
      '1 CHAR UTF-8',
      '',
      '0 @I1@ INDI',
      '1 NAME Jan /Kowalski/',
      '2 GIVN Jan',
      '1 BIRT',
      '2 DATE 14 MAY 1892',
      '2 PLAC Kraków',
      '3 MAP',
      '4 LATI N50.0647',
      '4 LONG E19.9450',
      '1 _CUSTOM_TAG value with @at@ signs',
      '0 TRLR',
    ];

    const lf = parseGedcomRecords(base.join('\n'));
    const crlf = parseGedcomRecords('\uFEFF' + base.join('\r\n'));
    const cr = parseGedcomRecords(base.join('\r'));

    expect(crlf).toEqual(lf);
    expect(cr).toEqual(lf);

    expect(lf).toHaveLength(3);
    expect(lf[0]!.level).toBe(0);
    expect(lf[0]!.tag).toBe('HEAD');
    expect(lf[0]!.tree[0]!.level).toBe(1);
    expect(lf[0]!.tree[0]!.tree[0]!.level).toBe(2);

    const indi = lf[1]!;
    expect(indi.level).toBe(0);
    expect(indi.pointer).toBe('@I1@');
    expect(indi.tag).toBe('INDI');

    const birt = indi.tree.find((n) => n.tag === 'BIRT')!;
    const plac = birt.tree.find((n) => n.tag === 'PLAC')!;
    const map = plac.tree[0]!;
    expect(birt.level).toBe(1);
    expect(plac.level).toBe(2);
    expect(map.level).toBe(3);
    expect(map.tree[0]!.level).toBe(4);
    expect(map.tree[0]!.data).toBe('N50.0647');
    expect(indi.tree.find((n) => n.tag === '_CUSTOM_TAG')?.data).toBe('value with @at@ signs');
  });

  it('handles leading/Unicode whitespace, CONC/CONT, multi-level jumps, empty input, and rejects invalid headers', () => {
    const tricky = [
      '  0 HEAD',
      '0 @I1@ INDI',
      '1 NAME  \u00A0Jan /Kowalski/',
      '1 NOTE First line',
      '2 CONT Second line',
      '2 CONC   continued',
      '3 JUMPED_LEVEL deep',
      '1 SEX M',
      '0 TRLR',
    ].join('\r\n');

    const records = parseGedcomRecords(tricky);
    expect(records).toHaveLength(3);
    const indi = records[1]!;
    expect(indi.tree[0]!.data).toBe('Jan /Kowalski/');
    const note = indi.tree[1]!;
    expect(note.tag).toBe('NOTE');
    expect(note.tree.map((c) => [c.level, c.tag, c.data])).toEqual([
      [2, 'CONT', 'Second line'],
      [2, 'CONC', '  continued'],
    ]);
    expect(note.tree[1]!.tree).toEqual([
      { level: 3, pointer: '', tag: 'JUMPED_LEVEL', data: 'deep', tree: [] },
    ]);
    expect(indi.tree[2]).toEqual({ level: 1, pointer: '', tag: 'SEX', data: 'M', tree: [] });

    expect(parseGedcomRecords('')).toEqual([]);
    expect(parseGedcomRecords('  \r\n\t\n ')).toEqual([]);
    expect(() => parseGedcomRecords('not a gedcom file')).toThrow(/Invalid GEDCOM/);
    expect(() => parseGedcomRecords('1 NAME Missing Level Zero')).toThrow(/Invalid GEDCOM/);
  });

  it('rejects or skips long non-GEDCOM lines without catastrophic regex backtracking', () => {
    const start = performance.now();
    const badLines = [
      '1'.repeat(20_000),
      '0'.repeat(20_000),
      'a' + ' '.repeat(20_000),
      '1 @' + 'a'.repeat(20_000),
    ];
    for (const badFirst of badLines) {
      expect(() => parseGedcomRecords(badFirst)).toThrow(/^Invalid GEDCOM/);
    }
    for (const badLine of badLines) {
      expect(parseGedcomRecords(`0 HEAD\n${badLine}\n`)).toEqual([
        { level: 0, pointer: '', tag: 'HEAD', data: '', tree: [] },
      ]);
    }
    expect(performance.now() - start).toBeLessThan(1000);

    // Preserve fallback matching for leading-zero levels.
    expect(() => parseGedcomRecords('0001 NAME John /Doe/')).toThrow(/^Invalid GEDCOM/);
    expect(() => parseGedcomRecords('000 HEAD')).toThrow(/^Invalid GEDCOM/);
    expect(parseGedcomRecords('0 @I1@ INDI\n0001 NAME Jane /Doe/\n000 TRLR\n')).toEqual([
      {
        level: 0,
        pointer: '@I1@',
        tag: 'INDI',
        data: '',
        tree: [{ level: 1, pointer: '', tag: 'NAME', data: 'Jane /Doe/', tree: [] }],
      },
      { level: 0, pointer: '', tag: 'TRLR', data: '', tree: [] },
    ]);
  });

  it('keeps first-tag-wins semantics and HUSB-before-WIFE partner ordering in GedcomDataSource', () => {
    const ged = [
      '0 HEAD',
      '0 @I1@ INDI',
      '1 NAME First /Name/',
      '1 NAME Second /Name/',
      '1 BIRT',
      '2 DATE 1900',
      '2 PLAC',
      '2 PLAC ShouldNotOverrideFirstEmptyPlac',
      '0 @I2@ INDI',
      '1 NAME Spouse /Two/',
      '0 @F1@ FAM',
      '1 WIFE @I2@',
      '1 HUSB @I1@',
      '0 TRLR',
    ].join('\n');

    const ds = new GedcomDataSource({ id: 'edge', label: 'Edge', gedcomText: ged });
    const candidates = ds.getSearchablePeople();
    const i1 = candidates.find((c) => c.id === 'I1')!;
    expect(i1.name).toBe('First Name');
    expect(i1.birthYear).toBe(1900);
    expect(i1.birthPlace).toBeUndefined();
    ds.dispose();
  });

  it('unescapes GEDCOM 5.5.1 @@ sequences and propagates gedcomVersion on subgraphs', async () => {
    const ged = [
      '0 HEAD',
      '1 GEDC',
      '2 VERS 5.5.1',
      '0 @I1@ INDI',
      '1 NAME Jan @@the Great /Kowalski/',
      '1 BIRT',
      '2 DATE 1900',
      '2 PLAC Cafe @@Warsaw',
      '1 WWW https://example.com/@@jan',
      '1 NOTE Reach me at jan@@example.com',
      '2 CONT @@social',
      '0 TRLR',
    ].join('\n');

    const ds = new GedcomDataSource({ id: 'g551', label: 'G551', gedcomText: ged });
    const candidate = ds.getSearchablePeople().find((c) => c.id === 'I1')!;
    expect(candidate.name).toBe('Jan @the Great Kowalski');
    expect(candidate.birthPlace).toBe('Cafe @Warsaw');
    expect(ds.getPersonWebLinks('I1')).toEqual(['https://example.com/@jan']);

    const sub = await ds.getPeople({ ids: ['I1'] });
    expect(sub.data.gedcomVersion).toBe('5.5.1');
    const hub = convertSubgraph(sub, 'hub').data;
    expect(hub.people[0]!.primaryName.full).toBe('Jan @the Great Kowalski');
    expect(hub.people[0]!.notes?.[0]).toMatchObject({
      text: 'Reach me at jan@example.com\n@social',
    });
    ds.dispose();
  });

  it('indexes HTTP(S) EXID URIs for getPersonWebLinks and validateAndOpenPersonLink', async () => {
    const ged = [
      '0 HEAD',
      '1 GEDC',
      '2 VERS 7.0',
      '0 @I1@ INDI',
      '1 NAME Maria /Skłodowska/',
      '1 EXID Sklodowska-2',
      '2 TYPE https://www.wikitree.com/wiki/',
      '1 WWW https://www.wikitree.com/wiki/Sklodowska-2',
      '1 EXID Q7186',
      '2 TYPE https://www.wikidata.org/wiki/',
      '1 EXID 98765',
      '2 TYPE urn:example:archive:',
      '1 EXID alert(1)',
      '2 TYPE javascript:',
      '1 EXID ABC-123',
      '0 TRLR',
    ].join('\n');

    const ds = new GedcomDataSource({ id: 'exid', label: 'EXID', gedcomText: ged });
    expect(ds.getPersonWebLinks('I1')).toEqual([
      'https://www.wikitree.com/wiki/Sklodowska-2',
      'https://www.wikidata.org/wiki/Q7186',
    ]);

    const opened: string[] = [];
    const opener = (url: string) => {
      opened.push(url);
      return true;
    };
    expect(
      await validateAndOpenPersonLink(ds, 'I1', 'https://www.wikidata.org/wiki/Q7186', opener),
    ).toEqual({ opened: true, normalizedUrl: 'https://www.wikidata.org/wiki/Q7186' });
    expect(await validateAndOpenPersonLink(ds, 'I1', 'urn:example:archive:98765', opener)).toEqual({
      opened: false,
      reason: 'rejected',
    });
    expect(await validateAndOpenPersonLink(ds, 'I1', 'javascript:alert(1)', opener)).toEqual({
      opened: false,
      reason: 'rejected',
    });
    expect(opened).toEqual(['https://www.wikidata.org/wiki/Q7186']);
    ds.dispose();
  });

  it('propagates GEDCOM 7.0 version on partial subgraphs so mid-line @@ is preserved', async () => {
    const ged = [
      '0 HEAD',
      '1 GEDC',
      '2 VERS 7.0',
      '0 @I1@ INDI',
      '1 NAME @@Lead /Smith/',
      '1 BIRT',
      '2 PLAC Room@@42',
      '1 NOTE @@start with user@example.com and mid@@kept',
      '2 CONT @@line2',
      '0 TRLR',
    ].join('\n');

    const ds = new GedcomDataSource({ id: 'g70', label: 'G70', gedcomText: ged });
    const candidate = ds.getSearchablePeople().find((c) => c.id === 'I1')!;
    expect(candidate.name).toBe('@Lead Smith');
    expect(candidate.birthPlace).toBe('Room@@42');

    // Partial subgraph omits HEAD, so gedcomVersion must carry 7.0 semantics
    const sub = await ds.getPeople({ ids: ['I1'] });
    expect(sub.data.records.some((r) => r.tag === 'HEAD')).toBe(false);
    expect(sub.data.gedcomVersion).toBe('7.0');
    const hub = convertSubgraph(sub, 'hub').data;
    expect(hub.people[0]!.primaryName.full).toBe('@Lead Smith');
    expect(hub.people[0]!.events[0]).toMatchObject({ place: { name: 'Room@@42' } });
    expect(hub.people[0]!.notes?.[0]).toMatchObject({
      text: '@start with user@example.com and mid@@kept\n@line2',
    });

    const all = await ds.getAll();
    expect(all.data.gedcomVersion).toBe('7.0');
    ds.dispose();
  });

  it('preserves leading spaces beyond the single delimiter on GEDCOM 5.5.1 CONC/CONT lines', () => {
    const ged = [
      '0 HEAD',
      '1 GEDC',
      '2 VERS 5.5.1',
      '0 @I1@ INDI',
      '1 NAME Jan /Kowalski/',
      '1 NOTE Hello',
      '2 CONC  world',
      '2 CONT   indented',
      '0 TRLR',
    ].join('\n');

    const records = parseGedcomRecords(ged);
    const indi = records.find((r) => r.tag === 'INDI')!;
    const note = indi.tree.find((t) => t.tag === 'NOTE')!;
    expect(note.tree[0]?.tag).toBe('CONC');
    expect(note.tree[0]?.data).toBe(' world');
    expect(note.tree[1]?.tag).toBe('CONT');
    expect(note.tree[1]?.data).toBe('  indented');

    const ds = new GedcomDataSource({ id: 'conc-space', label: 'CONC', gedcomText: ged });
    const hub = convertSubgraph(
      { format: 'gedcom', data: { records, gedcomVersion: '5.5.1' }, complete: true },
      'hub',
    ).data;
    expect(hub.people[0]?.notes?.[0]).toMatchObject({ text: 'Hello world\n  indented' });
    ds.dispose();
  });

  it('recursively resolves shared NOTE/SOUR/REPO records (with cycle guard) and rejects text/html remote media', async () => {
    const ged = [
      '0 HEAD',
      '1 CHAR UTF-8',
      '0 @I1@ INDI',
      '1 NAME Jan /Kowalski/',
      '1 SOUR @S1@',
      '1 OBJE @O1@',
      '0 @S1@ SOUR',
      '1 TITL Parish Book',
      '1 REPO @R1@',
      '1 NOTE @N1@',
      '0 @R1@ REPO',
      '1 NAME State Archive',
      '0 @N1@ NOTE',
      '1 CONT Backref @S1@',
      '0 @O1@ OBJE',
      '1 FILE https://cdn.example/page.jpg',
      '0 TRLR',
    ].join('\n');

    const fetchMock = vi.fn(
      async () =>
        new Response('<html>error</html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
    );

    const ds = new GedcomDataSource({
      id: 'shared-rec',
      label: 'Shared',
      gedcomText: ged,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const sub = await ds.getPeople({ ids: ['I1'], depth: 0 });
    const tags = new Set(sub.data.records.map((r) => `${r.tag}:${r.pointer}`));
    expect(tags.has('SOUR:@S1@')).toBe(true);
    expect(tags.has('REPO:@R1@')).toBe(true);
    expect(tags.has('NOTE:@N1@')).toBe(true);

    // Remote HTML response must be rejected
    expect(await ds.getMedia('O1')).toBeNull();
    // Prototype keys must not collide with mediaIndex
    expect(await ds.getMedia('constructor')).toBeNull();
    ds.dispose();
  });

  it('migrates v1 LocalTreeStore IndexedDB records to split v2 stores and supports MemoryTreeStore', async () => {
    const dbName = `oaks-migrate-${Date.now()}-${Math.random()}`;
    // Seed a legacy v1 database with combined `trees` object store
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open(dbName, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('trees', { keyPath: 'id' });
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('trees', 'readwrite');
        tx.objectStore('trees').put({
          id: 'legacy-1',
          filename: 'old.ged',
          byteSize: SAMPLE_GEDCOM.length,
          individualCount: 8,
          mediaCount: 0,
          updatedAt: 12345,
          gedcomText: SAMPLE_GEDCOM,
          media: [],
        });
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });

    const store = new LocalTreeStore(dbName);
    const list = await store.listStoredTrees();
    expect(list).toHaveLength(1);
    expect(list[0]?.id).toBe('legacy-1');
    const loaded = await store.loadTree('legacy-1');
    expect(loaded?.dataSource.individualCount).toBe(8);
    expect((await store.getStorageUsage()).treeCount).toBe(1);

    const mem = new MemoryTreeStore();
    const saved = await mem.saveFile('mem.ged', SAMPLE_GEDCOM, 'mem-1');
    expect(saved.metadata.individualCount).toBe(8);
    expect((await mem.listStoredTrees()).map((t) => t.id)).toEqual(['mem-1']);
    expect((await mem.loadTree('mem-1'))?.dataSource.individualCount).toBe(8);
    await mem.deleteTree('mem-1');
    expect(await mem.listStoredTrees()).toEqual([]);
  });

  it('does not fall back to CORS proxy on HTTP 500 and rejects unsafe WikiTree photo URLs', async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (url: string) => {
      calls.push(url);
      return new Response('server error', { status: 500, statusText: 'Internal Server Error' });
    });

    const wt = new WikiTreeDataSource({
      rootWikiTreeId: 'Kowalski-1',
      onWikiTreeDomain: false,
      allowCorsProxyFallback: true,
      corsProxyUrl: TEST_CORS_PROXY,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await expect(wt.validateRoot()).rejects.toThrow(/HTTP 500/);
    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toContain('proxy.example');
    wt.dispose();

    // Unsafe photo URL (non-HTTPS external) must be rejected without calling fetch
    const photoFetch = vi.fn(async (url: string) => {
      if (url.includes('action=getPeople')) {
        return new Response(
          JSON.stringify([
            {
              people: {
                '1': {
                  Id: 1,
                  Name: 'Kowalski-1',
                  PhotoData: { url: 'http://evil.example/photo.jpg', type: 'image/jpeg' },
                },
              },
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      throw new Error('Should not fetch unsafe photo URL');
    });
    const wt2 = new WikiTreeDataSource({
      rootWikiTreeId: 'Kowalski-1',
      onWikiTreeDomain: true,
      fetchImpl: photoFetch as unknown as typeof fetch,
    });
    await wt2.validateRoot();
    expect(await wt2.getMedia('wikitree-photo:Kowalski-1')).toBeNull();
    expect(photoFetch).toHaveBeenCalledTimes(1);
    wt2.dispose();
  });

  it('leaves unnamed GEDCOM search candidates with empty name and skips unnamed isolated stubs in getDefaultRootPersonId', async () => {
    const ged = [
      '0 HEAD',
      '1 GEDC',
      '2 VERS 5.5.1',
      '0 @I1@ INDI',
      '1 SEX U',
      '0 @I2@ INDI',
      '1 NAME Jan /Kowalski/',
      '1 FAMS @F1@',
      '0 @F1@ FAM',
      '1 HUSB @I2@',
      '0 TRLR',
    ].join('\n');

    const ds = new GedcomDataSource({ id: 'unnamed-test', label: 'Unnamed', gedcomText: ged });
    const candidates = ds.getSearchablePeople();
    const unnamed = candidates.find((c) => c.id === 'I1');
    expect(unnamed?.name).toBe('');
    expect(await ds.getDefaultRootPersonId()).toBe('I2');
  });

  it('guards loadGedcomFromUrl against HTML responses and enforces fetch timeoutMs', async () => {
    const htmlFetch = vi.fn(
      async () =>
        new Response('<!DOCTYPE html><html><body>Login required</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
    );
    await expect(
      loadGedcomFromUrl({
        url: 'https://example.test/page',
        fetchImpl: htmlFetch as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/HTML web page instead of a GEDCOM/i);

    const sniffFetch = vi.fn(
      async () =>
        new Response('<html><body>Not a GEDCOM</body></html>', {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
        }),
    );
    await expect(
      loadGedcomFromUrl({
        url: 'https://example.test/raw',
        fetchImpl: sniffFetch as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/HTML web page instead of a GEDCOM/i);

    const slowFetch = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    );
    await expect(
      loadGedcomFromUrl({
        url: 'https://example.test/slow.ged',
        timeoutMs: 25,
        fetchImpl: slowFetch as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('surfaces PRIVATE_PROFILE/NOT_FOUND and accurate scope.truncated on WikiTreeDataSource queries', async () => {
    const privateFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify([
            {
              resultByKey: { 'Secret-1': { Id: 999 } },
              people: { '-1': { Id: -1, Privacy_IsPrivate: true } },
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    );
    const wtPriv = new WikiTreeDataSource({
      rootWikiTreeId: 'Secret-1',
      onWikiTreeDomain: true,
      fetchImpl: privateFetch as unknown as typeof fetch,
    });
    await expect(
      wtPriv.getAncestors({ personId: 'Secret-1', generations: 2 }),
    ).rejects.toMatchObject({
      code: 'PRIVATE_PROFILE',
    });
    await expect(wtPriv.getPeople({ ids: ['Secret-1'], depth: 0 })).rejects.toMatchObject({
      code: 'PRIVATE_PROFILE',
    });
    wtPriv.dispose();

    // Complete small neighborhood without further ancestors sets scope.truncated = false
    const completeFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify([
            {
              people: {
                '1': { Id: 1, Name: 'Solo-1', FirstName: 'Solo', Father: 0, Mother: 0 },
              },
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    );
    const wtSolo = new WikiTreeDataSource({
      rootWikiTreeId: 'Solo-1',
      onWikiTreeDomain: true,
      fetchImpl: completeFetch as unknown as typeof fetch,
    });
    const ancRes = await wtSolo.getAncestors({ personId: 'Solo-1', generations: 2 });
    expect(ancRes.scope?.truncated).toBe(false);
    const descRes = await wtSolo.getDescendants({ personId: 'Solo-1', generations: 2 });
    expect(descRes.scope?.truncated).toBe(false);
    wtSolo.dispose();
  });

  it('sends minimal 1-hop WikiTree getPeople relation params without combining nuclear with ancestors/descendants', async () => {
    const calls: Array<{
      ancestors: string | null;
      descendants: string | null;
      nuclear: string | null;
    }> = [];
    const baseFetch = createMockWikiTreeFetch();
    const spyFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const parsed = new URL(String(input).replace(TEST_CORS_PROXY, ''));
      if (parsed.searchParams.get('action') === 'getPeople') {
        calls.push({
          ancestors: parsed.searchParams.get('ancestors'),
          descendants: parsed.searchParams.get('descendants'),
          nuclear: parsed.searchParams.get('nuclear'),
        });
      }
      return baseFetch(input, init);
    });

    const wt = new WikiTreeDataSource({
      rootWikiTreeId: 'Kowalski-1',
      onWikiTreeDomain: true,
      fetchImpl: spyFetch as unknown as typeof fetch,
    });

    const cases: Array<{
      label: string;
      params: Parameters<WikiTreeDataSource['getPeople']>[0];
      expected: { ancestors: string | null; descendants: string | null; nuclear: string | null };
    }> = [
      {
        label: 'depth 0 with all flags',
        params: {
          ids: ['Kowalski-1'],
          depth: 0,
          includeParents: true,
          includeChildren: true,
          includeSpouses: true,
          includeSiblings: true,
        },
        expected: { ancestors: null, descendants: null, nuclear: null },
      },
      {
        label: 'depth 1 with no flags',
        params: { ids: ['Kowalski-1'], depth: 1 },
        expected: { ancestors: null, descendants: null, nuclear: null },
      },
      {
        label: 'parents only',
        params: { ids: ['Kowalski-1'], depth: 1, includeParents: true },
        expected: { ancestors: '1', descendants: null, nuclear: null },
      },
      {
        label: 'children only',
        params: { ids: ['Kowalski-1'], depth: 1, includeChildren: true },
        expected: { ancestors: null, descendants: '1', nuclear: null },
      },
      {
        label: 'parents + children',
        params: { ids: ['Kowalski-1'], depth: 1, includeParents: true, includeChildren: true },
        expected: { ancestors: '1', descendants: '1', nuclear: null },
      },
      {
        label: 'spouses only',
        params: { ids: ['Kowalski-1'], depth: 1, includeSpouses: true },
        expected: { ancestors: null, descendants: null, nuclear: '1' },
      },
      {
        label: 'siblings only',
        params: { ids: ['Kowalski-1'], depth: 1, includeSiblings: true },
        expected: { ancestors: null, descendants: null, nuclear: '1' },
      },
      {
        label: 'parents + spouses',
        params: { ids: ['Kowalski-1'], depth: 1, includeParents: true, includeSpouses: true },
        expected: { ancestors: null, descendants: null, nuclear: '1' },
      },
      {
        label: 'children + siblings',
        params: { ids: ['Kowalski-1'], depth: 1, includeChildren: true, includeSiblings: true },
        expected: { ancestors: null, descendants: null, nuclear: '1' },
      },
      {
        label: 'all directions',
        params: {
          ids: ['Kowalski-1'],
          depth: 1,
          includeParents: true,
          includeChildren: true,
          includeSpouses: true,
          includeSiblings: true,
        },
        expected: { ancestors: null, descendants: null, nuclear: '1' },
      },
    ];

    for (const c of cases) {
      calls.length = 0;
      await wt.getPeople(c.params);
      expect(calls, c.label).toEqual([c.expected]);
    }

    // Verify all-directions query still returns exact 1-hop neighborhood without grandparents
    const allOneHop = await wt.getPeople({
      ids: ['Kowalski-1'],
      depth: 1,
      includeParents: true,
      includeChildren: true,
      includeSpouses: true,
      includeSiblings: true,
    });
    const names = new Set(allOneHop.data.people.map((p) => p.Name));
    expect(names).toEqual(
      new Set(['Kowalski-1', 'Kowalski-2', 'Nowak-3', 'Zielinska-1', 'Kowalski-8']),
    );
    expect(allOneHop.scope?.truncated).toBe(false);
    expect(allOneHop.scope?.reason).toBeUndefined();
    wt.dispose();
  });

  it('detects WikiTree Maximum number of profiles truncation and surfaces scope.truncated and reason', async () => {
    const statusText = 'Maximum number of profiles (1000) reached.';
    const truncatedFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify([
            {
              status: statusText,
              people: {
                '1': { Id: 1, Name: 'Solo-1', FirstName: 'Solo', Father: 0, Mother: 0 },
              },
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    );

    const wt = new WikiTreeDataSource({
      rootWikiTreeId: 'Solo-1',
      onWikiTreeDomain: true,
      fetchImpl: truncatedFetch as unknown as typeof fetch,
    });

    const peopleRes = await wt.getPeople({
      ids: ['Solo-1'],
      depth: 1,
      includeParents: true,
      includeChildren: true,
      includeSpouses: true,
      includeSiblings: true,
    });
    expect(peopleRes.scope?.truncated).toBe(true);
    expect(peopleRes.scope?.reason).toBe(statusText);

    const ancRes = await wt.getAncestors({ personId: 'Solo-1', generations: 5 });
    expect(ancRes.scope?.truncated).toBe(true);
    expect(ancRes.scope?.reason).toBe(statusText);

    const descRes = await wt.getDescendants({ personId: 'Solo-1', generations: 3 });
    expect(descRes.scope?.truncated).toBe(true);
    expect(descRes.scope?.reason).toBe(statusText);

    wt.dispose();
  });
});
