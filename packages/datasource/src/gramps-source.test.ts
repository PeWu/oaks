import { convertSubgraph } from '@oaksjs/shell';
import { describe, expect, it, vi } from 'vitest';
import {
  GrampsDataSource,
  parseGrampsDate,
  type GrampsFamily,
  type GrampsPerson,
} from './gramps-source.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createMockGrampsFetch() {
  const people: Record<string, GrampsPerson> = {
    h_child: {
      handle: 'h_child',
      gramps_id: 'I0001',
      gender: 1,
      primary_name: {
        first_name: 'Jan',
        surname_list: [{ surname: 'Kowalski', primary: true }],
      },
      parent_family_list: ['h_fam_parents'],
      family_list: ['h_fam_own'],
      event_ref_list: [{ ref: 'h_ev_birt' }],
      media_list: [{ ref: 'h_media_1', rect: [10, 20, 80, 90] }],
      note_list: ['h_note_1'],
      attribute_list: [{ type: { string: 'Occupation' }, value: 'Engineer' }],
      urls: [{ path: 'https://example.org/jan', desc: 'Homepage' }],
      extended: {
        events: [
          {
            handle: 'h_ev_birt',
            gramps_id: 'E0001',
            type: { string: 'Birth' },
            date: { dateval: [15, 5, 1985, 0], modifier: 0, quality: 0 },
            place: 'h_place_waw',
          },
        ],
        places: [
          {
            handle: 'h_place_waw',
            gramps_id: 'P0001',
            title: 'Warsaw, Poland',
            name: { value: 'Warsaw' },
            lat: '52.2297',
            long: '21.0122',
          },
        ],
        notes: [
          {
            handle: 'h_note_1',
            gramps_id: 'N0001',
            type: { string: 'General' },
            text: { string: 'Test biography note.' },
          },
        ],
        media: [
          {
            handle: 'h_media_1',
            gramps_id: 'O0001',
            desc: 'Portrait of Jan',
            mime: 'image/jpeg',
            path: 'photos/jan.jpg',
          },
        ],
      },
    },
    h_father: {
      handle: 'h_father',
      gramps_id: 'I0002',
      gender: 1,
      primary_name: {
        first_name: 'Adam',
        surname_list: [{ surname: 'Kowalski', primary: true }],
      },
      parent_family_list: [],
      family_list: ['h_fam_parents'],
      event_ref_list: [],
    },
    h_mother: {
      handle: 'h_mother',
      gramps_id: 'I0003',
      gender: 0,
      primary_name: {
        first_name: 'Ewa',
        surname_list: [{ surname: 'Nowak', primary: true }],
      },
      parent_family_list: [],
      family_list: ['h_fam_parents'],
      event_ref_list: [],
    },
    h_spouse: {
      handle: 'h_spouse',
      gramps_id: 'I0004',
      gender: 0,
      primary_name: {
        first_name: 'Anna',
        surname_list: [{ surname: 'Zielińska', primary: true }],
      },
      parent_family_list: [],
      family_list: ['h_fam_own'],
      event_ref_list: [],
    },
    h_grandchild: {
      handle: 'h_grandchild',
      gramps_id: 'I0005',
      gender: 1,
      primary_name: {
        first_name: 'Piotr',
        surname_list: [{ surname: 'Kowalski', primary: true }],
      },
      parent_family_list: ['h_fam_own'],
      family_list: [],
      event_ref_list: [],
    },
  };

  const families: Record<string, GrampsFamily> = {
    h_fam_parents: {
      handle: 'h_fam_parents',
      gramps_id: 'F0001',
      father_handle: 'h_father',
      mother_handle: 'h_mother',
      child_ref_list: [{ ref: 'h_child' }],
    },
    h_fam_own: {
      handle: 'h_fam_own',
      gramps_id: 'F0002',
      father_handle: 'h_child',
      mother_handle: 'h_spouse',
      child_ref_list: [{ ref: 'h_grandchild' }],
    },
  };

  const fetchMock = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    const path = url.pathname;

    if (path.endsWith('/api/metadata/')) {
      return jsonResponse({
        tree_name: 'Kowalski Family Tree',
        person_count: 5,
        default_root_id: 'I0001',
      });
    }

    if (path.endsWith('/api/people/')) {
      const gid = url.searchParams.get('gramps_id');
      if (gid) {
        const hit = Object.values(people).find((p) => p.gramps_id === gid);
        return jsonResponse(hit ? [hit] : []);
      }
      const query = url.searchParams.get('query');
      if (query) {
        const q = query.toLowerCase();
        const hits = Object.values(people).filter((p) =>
          `${p.primary_name?.first_name ?? ''} ${p.primary_name?.surname_list?.[0]?.surname ?? ''}`
            .toLowerCase()
            .includes(q),
        );
        return jsonResponse(hits);
      }
      return jsonResponse([people.h_child]);
    }

    const personMatch = /\/api\/people\/([^/]+)$/.exec(path);
    if (personMatch) {
      const p = people[decodeURIComponent(personMatch[1]!)];
      return p ? jsonResponse(p) : new Response('Not Found', { status: 404 });
    }

    const familyMatch = /\/api\/families\/([^/]+)$/.exec(path);
    if (familyMatch) {
      const f = families[decodeURIComponent(familyMatch[1]!)];
      return f ? jsonResponse(f) : new Response('Not Found', { status: 404 });
    }

    if (path.includes('/api/media/h_media_1/cropped/10/20/80/90')) {
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: { 'Content-Type': 'image/jpeg' },
      });
    }

    if (path.endsWith('/api/media/h_media_1/file')) {
      return new Response(new Uint8Array([9, 8, 7]), {
        status: 200,
        headers: { 'Content-Type': 'image/jpeg' },
      });
    }

    return new Response('Not Found', { status: 404 });
  });

  return fetchMock as unknown as typeof fetch;
}

describe('parseGrampsDate', () => {
  it('parses exact, qualified, range, and text-only Gramps dates', () => {
    expect(parseGrampsDate({ dateval: [15, 5, 1985, 0], modifier: 0 })).toEqual({
      day: 15,
      month: 5,
      year: 1985,
      qualifier: 'exact',
    });
    expect(parseGrampsDate({ dateval: [0, 0, 1900, 0], modifier: 3 })).toEqual({
      year: 1900,
      qualifier: 'about',
    });
    expect(parseGrampsDate({ dateval: [0, 0, 1850, 0, 0, 0, 1860, 0], modifier: 4 })).toEqual({
      year: 1850,
      qualifier: 'between',
      end: { year: 1860 },
    });
    expect(parseGrampsDate({ dateval: [0, 0, 1920, 0], modifier: 0, quality: 1 })).toEqual({
      year: 1920,
      qualifier: 'estimated',
    });
    expect(parseGrampsDate({ modifier: 6, text: '1880' })).toMatchObject({ year: 1880 });
  });
});

describe('GrampsDataSource', () => {
  it('discovers metadata, traverses ancestors/descendants, and converts to SimpleData', async () => {
    const fetchImpl = createMockGrampsFetch();
    const ds = new GrampsDataSource({
      baseUrl: 'http://127.0.0.1:54321/s/secret123',
      fetchImpl,
    });

    const rootId = await ds.getDefaultRootPersonId();
    expect(rootId).toBe('I0001');
    expect(ds.getSourceInfo()).toEqual({
      id: ds.id,
      label: 'Kowalski Family Tree',
      nativeFormat: 'hub',
      isEager: false,
      personCount: 5,
    });

    const all = await ds.getAll({ rootPersonId: 'I0001' });
    expect(all.format).toBe('hub');
    expect(all.data.people.map((p) => p.id).sort()).toEqual([
      'I0001',
      'I0002',
      'I0003',
      'I0004',
      'I0005',
    ]);
    expect(all.data.families.map((f) => f.id).sort()).toEqual(['F0001', 'F0002']);

    const jan = all.data.people.find((p) => p.id === 'I0001')!;
    expect(jan.primaryName.full).toBe('Jan Kowalski');
    expect(jan.primaryMediaId).toBe('h_media_1@10,20,80,90');
    expect(jan.parentFamilyIds).toEqual(['F0001']);
    expect(jan.spouseFamilyIds).toEqual(['F0002']);
    expect(jan.attributes).toEqual([{ type: 'OCCU', value: 'Engineer' }]);
    expect(all.data.places?.[0]?.coordinates).toEqual({ lat: 52.2297, lng: 21.0122 });

    // Verify seamless conversion to SimpleData via @oaksjs/shell
    const simple = convertSubgraph(all, 'simple');
    expect(simple.format).toBe('simple');
    const simpleJan = simple.data.individuals.find((i) => i.id === 'I0001')!;
    expect(simpleJan.occupations).toEqual(['Engineer']);
    expect(simpleJan.birth?.date?.year).toBe(1985);
    expect(simpleJan.birth?.place).toBe('Warsaw, Poland');
  });

  it('fetches cropped media and falls back to raw file', async () => {
    const fetchImpl = createMockGrampsFetch();
    const ds = new GrampsDataSource({
      baseUrl: 'http://127.0.0.1:54321/s/secret123',
      fetchImpl,
    });

    const cropped = await ds.getMedia('h_media_1@10,20,80,90');
    expect(cropped?.mimeType).toBe('image/jpeg');
    expect(new Uint8Array(cropped!.data)).toEqual(new Uint8Array([1, 2, 3, 4]));

    const fallback = await ds.getMedia('h_media_1@1,2,3,4');
    expect(new Uint8Array(fallback!.data)).toEqual(new Uint8Array([9, 8, 7]));
  });

  it('supports person URLs, web links, and remote search', async () => {
    const fetchImpl = createMockGrampsFetch();
    const ds = new GrampsDataSource({
      baseUrl: 'http://127.0.0.1:54321/s/secret123',
      fetchImpl,
    });

    expect(ds.getPersonUrl('I0001')).toBeNull();

    const hits = await ds.searchRemote('kowalski');
    expect(hits.map((h) => h.id).sort()).toEqual(['I0001', 'I0002', 'I0005']);
    expect(ds.getPersonWebLinks('I0001')).toEqual(['https://example.org/jan']);

    const webDs = new GrampsDataSource({
      baseUrl: 'https://tree.example.org',
      fetchImpl,
    });
    expect(webDs.getPersonUrl('I0001')).toBe('https://tree.example.org/person/I0001');
  });
});

// Mirrored in Studio and OAKS until Studio consumes the published adapter.
describe('Gramps JSON contract', () => {
  const baseUrl = 'http://localhost:8555/s/sentinel';
  const summary = {
    handle: 'child',
    gramps_id: 'I1',
    family_list: [],
    event_ref_list: [{ ref: 'birth' }],
  };
  const detail = {
    ...summary,
    event_ref_list: [
      { ref: 'other', role: { string: 'Witness' } },
      { ref: 'birth', role: 'Primary' },
      { ref: 'death', role: 'Witness' },
      { ref: 'cremation' },
    ],
    note_list: ['note'],
    attribute_list: [
      { type: 'Occupation', value: 'Engineer' },
      { type: 'Custom', value: 'Present' },
    ],
    urls: [{ path: baseUrl + '/edit/I1' }],
    extended: {
      events: [
        { handle: 'birth', type: 'Birth', date: { dateval: [0, 0, 1910, 0] }, place: 'place' },
        { handle: 'other', type: 'Birth', date: { dateval: [0, 0, 1880, 0] } },
        { handle: 'death', type: 'Death', date: { dateval: [0, 0, 1980, 0] } },
        { handle: 'cremation', type: 'Cremation' },
      ],
      places: [{ handle: 'place', title: 'Warsaw' }],
      notes: [{ handle: 'note', text: 'Biography' }],
    },
  };

  it.each(['search', 'discovery', 'detail'])(
    'hydrates once with %s first, preserving event roles and search parity',
    async (first) => {
      let details = 0;
      const ds = new GrampsDataSource({
        baseUrl,
        fetchImpl: async (input) => {
          const url = new URL(String(input));
          if (url.pathname.endsWith('/metadata/')) return jsonResponse({});
          if (!url.searchParams.has('extend')) return jsonResponse([summary]);
          details++;
          return jsonResponse(url.pathname.endsWith('/people/') ? [detail] : detail);
        },
      });
      if (first === 'search') await ds.searchRemote('child');
      if (first === 'discovery') expect(await ds.getDefaultRootPersonId()).toBe('I1');
      const read = () => ds.getPeople({ ids: ['I1'] });
      const [graph, concurrent] = await Promise.all([read(), read()]);
      expect(concurrent).toEqual(graph);
      expect(graph.data.people[0]).toMatchObject({
        events: ['birth', 'cremation'],
        notes: ['note'],
        attributes: [
          { type: 'OCCU', value: 'Engineer' },
          { type: 'Custom', value: 'Present' },
          { type: 'GRAMPS_ROLE:Witness', value: 'other' },
          { type: 'GRAMPS_ROLE:Witness', value: 'death' },
        ],
      });
      expect(graph.data.events?.find((e) => e.id === 'cremation')?.type).toBe('CREM');
      expect(graph.data.notes?.[0]?.text).toBe('Biography');
      const person = convertSubgraph(graph, 'simple').data.individuals[0]!;
      expect(person.birth?.date?.year).toBe(1910);
      expect(person.death).toBeUndefined();
      expect(person.occupations).toEqual(['Engineer']);
      const remote = await ds.searchRemote('child');
      for (const result of [remote, ds.getSearchablePeople()]) {
        expect(result[0]).toMatchObject({ birthYear: 1910, birthPlace: 'Warsaw' });
        expect(result[0]?.deathYear).toBeUndefined();
      }
      expect(await read()).toEqual(graph);
      expect(details).toBe(1);
      expect(JSON.stringify([ds.getSourceInfo(), graph, ds.getPersonWebLinks('I1')])).not.toContain(
        'sentinel',
      );
      expect(new GrampsDataSource({ baseUrl }).id).not.toBe(ds.id);
    },
  );

  it('does not assign a shared birth to a witness with no primary event', async () => {
    const ds = new GrampsDataSource({
      baseUrl,
      fetchImpl: async (input) =>
        jsonResponse([
          String(input).includes('gramps_id=I1')
            ? detail
            : {
                handle: 'w',
                gramps_id: 'I2',
                event_ref_list: [{ ref: 'birth', role: { value: 2 } }],
              },
        ]),
    });
    const graph = await ds.getPeople({ ids: ['I2', 'I1'] });
    expect(graph.data.people[0]?.events).toEqual([]);
    expect(
      convertSubgraph(graph, 'simple').data.individuals.find((i) => i.id === 'I2')?.birth,
    ).toBeUndefined();
    expect(ds.getSearchablePeople().find((i) => i.id === 'I2')?.birthYear).toBeUndefined();
  });

  it.each(['metadata', 'first'])(
    'retries cancelled %s and failed discovery, caching successful absence only',
    async (stage) => {
      let attempts = 0;
      const ds = new GrampsDataSource({
        baseUrl,
        fetchImpl: async (input) => {
          const metadata = String(input).endsWith('/metadata/');
          if (metadata === (stage === 'metadata')) {
            attempts++;
            if (attempts === 1) throw new DOMException('cancel', 'AbortError');
            if (attempts === 2) return jsonResponse({}, 503);
          }
          return jsonResponse(metadata ? { tree_name: 'Tree', person_count: 1 } : [summary]);
        },
      });
      await expect(ds.getDefaultRootPersonId()).rejects.toMatchObject({ name: 'AbortError' });
      await expect(ds.getDefaultRootPersonId()).rejects.toMatchObject({ status: 503 });
      expect(await ds.getDefaultRootPersonId()).toBe('I1');
      expect(ds.getSourceInfo()).toMatchObject({ label: 'Tree', personCount: 1 });
      expect(attempts).toBe(3);
      const fetchImpl = vi.fn(async () => jsonResponse([]));
      const empty = new GrampsDataSource({ baseUrl, initialMetadata: {}, fetchImpl });
      expect(await empty.getDefaultRootPersonId()).toBeNull();
      expect(await empty.getDefaultRootPersonId()).toBeNull();
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['root', 'family', 'parent'])(
    'rejects failed %s reads, retries unchanged, and joins both family edges',
    async (failure) => {
      let fail = true;
      const ds = new GrampsDataSource({
        baseUrl,
        rootPersonId: 'I1',
        fetchImpl: async (input) => {
          const path = new URL(String(input)).pathname;
          const part = path.endsWith('/people/')
            ? 'root'
            : path.endsWith('/families/up')
              ? 'family'
              : path.endsWith('/people/parent')
                ? 'parent'
                : 'down';
          if (fail && part === failure) {
            fail = false;
            return jsonResponse({}, 503);
          }
          if (part === 'root')
            return jsonResponse([
              { ...summary, parent_family_list: ['up'], family_list: ['down'] },
            ]);
          if (part === 'parent') return jsonResponse({ handle: 'parent', gramps_id: 'I2' });
          if (part === 'family') {
            await Promise.resolve();
            return jsonResponse({
              handle: 'up',
              gramps_id: 'F1',
              father_handle: 'parent',
              child_ref_list: [{ ref: 'child', frel: 'Adopted' }],
            });
          }
          return jsonResponse({
            handle: 'down',
            gramps_id: 'F2',
            father_handle: 'child',
            event_ref_list: [{ ref: 'marriage', role: 'Family' }],
            extended: { events: [{ handle: 'marriage', type: 'Marriage' }] },
          });
        },
      });
      await expect(ds.getAll()).rejects.toThrow('Gramps HTTP 503');
      const graph = await ds.getAll();
      expect(graph.data.people[0]).toMatchObject({
        parentFamilyIds: ['F1'],
        spouseFamilyIds: ['F2'],
        parentFamilyLinks: [{ familyId: 'F1', pedigree: 'adopted' }],
      });
      expect(graph.data.families).toMatchObject([
        { id: 'F1', partner1Id: 'I2' },
        { id: 'F2', events: ['marriage'] },
      ]);
      const simple = convertSubgraph(graph, 'simple');
      expect(simple.data.individuals.find((i) => i.id === 'I1')).toMatchObject({
        famc: ['F1'],
        fams: ['F2'],
      });
      expect(await ds.getAll()).toEqual(graph);
    },
  );

  it('requests cropped media before falling back to the original', async () => {
    const paths: string[] = [];
    const ds = new GrampsDataSource({
      baseUrl,
      fetchImpl: async (input) => {
        paths.push(new URL(String(input)).pathname);
        return paths.length === 1
          ? new Response(null, { status: 404 })
          : new Response('image', { headers: { 'Content-Type': 'image/jpeg' } });
      },
    });
    expect((await ds.getMedia('photo@10,20,80,90'))?.mimeType).toBe('image/jpeg');
    expect(paths).toEqual([
      '/s/sentinel/api/media/photo/cropped/10/20/80/90',
      '/s/sentinel/api/media/photo/file',
    ]);
  });

  it('distinguishes missing records from invalid or failed reads without disclosing session URLs', async () => {
    const read = (fetchImpl: typeof fetch) =>
      new GrampsDataSource({ baseUrl, fetchImpl }).getPeople({ ids: ['x'] });
    expect((await read(async () => jsonResponse({}, 404))).data.people).toEqual([]);
    await expect(read(async () => jsonResponse({}, 403))).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(read(async () => new Response(baseUrl))).rejects.toThrow(/^Invalid Gramps JSON$/);
    await expect(
      read(async () => {
        throw new Error(baseUrl);
      }),
    ).rejects.toThrow(/^Gramps request failed$/);
  });
});
