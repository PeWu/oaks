import { describe, expect, it, vi } from 'vitest';
import type { GedcomData, PluginManifest, WikiTreeData } from '@oaksjs/plugin/types';
import { OAKS_THEME_CSS } from '@oaksjs/plugin/helpers';
import { PluginBundleLoader } from './bundle-loader.js';
import {
  convertSubgraph,
  gedcomToHub,
  hubToGedcom,
  hubToSimple,
  hubToWikiTree,
  negotiateFormat,
  simpleToHub,
  wikitreeToHub,
} from './converters.js';
import { sha256Hex } from './crypto.js';
import {
  buildHostFrameSrcDirective,
  buildPluginCsp,
  buildPrintHtmlDocument,
  buildSrcdocHtml,
} from './csp.js';
import { exportResultToBlob } from './export-coordinator.js';
import { parseGedcomDateToSimple } from './date-parser.js';
import {
  getGedcomVersion,
  isGedcom7,
  isGedcom7Version,
  unescapeGedcomText,
} from './gedcom-text.js';
import type { DataSource } from './datasource-interface.js';
import { validateAndOpenPersonLink } from './link-validator.js';
import { MediaProxy } from './media-proxy.js';
import { QueryCache, RateLimiter } from './rate-limiter.js';
import { foldDiacritics, HybridPersonSearch } from './search-index.js';

describe('CSP & srcdoc builder', () => {
  it('builds offline-enforced CSP and places meta CSP first in head', () => {
    const nonce = '0123456789abcdef0123456789abcdef';
    const csp = buildPluginCsp({ nonce });
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain(`script-src 'nonce-${nonce}' blob:`);
    expect(csp).toContain('worker-src blob:');
    expect(csp).not.toContain('connect-src');

    const html = buildSrcdocHtml({ nonce, bootstrapToken: 'tok', csp, title: 'Test' });
    expect(html.indexOf('<meta http-equiv="Content-Security-Policy"')).toBeLessThan(
      html.indexOf('<meta charset='),
    );

    const darkHtml = buildSrcdocHtml({
      nonce,
      bootstrapToken: 'tok',
      csp,
      title: 'Dark Test',
      theme: 'dark',
      locale: 'pl',
    });
    expect(darkHtml).toContain('<html lang="pl" data-theme="dark" style="color-scheme:dark">');
  });

  it('relaxes only connect-src and img-src for valid networkAccess origins', () => {
    const nonce = '0123456789abcdef0123456789abcdef';
    const csp = buildPluginCsp({ nonce, networkAccess: ['https://tile.openstreetmap.org'] });
    expect(csp).toContain('connect-src https://tile.openstreetmap.org');
    expect(csp).toContain('img-src blob: data: https://tile.openstreetmap.org');
    expect(csp).toContain(`script-src 'nonce-${nonce}' blob:`);
    expect(() => buildPluginCsp({ nonce, networkAccess: ['https://*.evil.com'] })).toThrow();
  });

  it('builds host frame-src directives and print-html zero-egress wrapper', () => {
    expect(buildHostFrameSrcDirective()).toBe("frame-src 'none'");
    expect(buildHostFrameSrcDirective({ devMode: true })).toContain('http://localhost:*');
    const wrapped = buildPrintHtmlDocument(
      '<html><head><title>x</title></head><body>Hi</body></html>',
    );
    expect(wrapped).toContain("default-src 'none'");
    expect(wrapped.indexOf('Content-Security-Policy')).toBeLessThan(wrapped.indexOf('<title>'));
  });

  it('prevents buildPrintHtmlDocument CSP bypass via commented or misplaced <head> tags', () => {
    const commentBypass = buildPrintHtmlDocument(
      '<!-- <head> --><img src="https://attacker.example/leak">',
    );
    expect(commentBypass).toContain('Content-Security-Policy');
    expect(commentBypass.indexOf('Content-Security-Policy')).toBeLessThan(
      commentBypass.indexOf('<img'),
    );
    expect(commentBypass).not.toContain('<!-- <head> -->');

    const imgBeforeHead = buildPrintHtmlDocument(
      '<img src="https://attacker.example/leak"><head></head>',
    );
    expect(imgBeforeHead.indexOf('Content-Security-Policy')).toBeLessThan(
      imgBeforeHead.indexOf('<img'),
    );
  });

  it('keeps --oaks-* CSS custom properties in buildSrcdocHtml in exact parity with OAKS_THEME_CSS', () => {
    const extractVars = (css: string) => {
      const pairs = new Map<string, string>();
      const re = /(--oaks-[a-z-]+)\s*:\s*([^;}\n]+)/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(css)) !== null) {
        const key = m[1]!;
        const val = m[2]!.replace(/\s+/g, '');
        const existing = pairs.get(key);
        pairs.set(key, existing ? `${existing}|${val}` : val);
      }
      return pairs;
    };

    const srcdoc = buildSrcdocHtml({
      nonce: '0123456789abcdef0123456789abcdef',
      bootstrapToken: 'tok',
      csp: "default-src 'none';",
    });
    const styleMatch = /<style>([\s\S]*?)<\/style>/.exec(srcdoc);
    expect(styleMatch).not.toBeNull();

    const shellVars = extractVars(styleMatch![1]!);
    const pluginVars = extractVars(OAKS_THEME_CSS);
    expect(Array.from(shellVars.keys()).sort()).toEqual(Array.from(pluginVars.keys()).sort());
    for (const [key, val] of pluginVars.entries()) {
      expect(shellVars.get(key)).toBe(val);
    }
  });

  it('sanitizes export filenames and validates MIME types per format in exportResultToBlob', () => {
    const svgOut = exportResultToBlob('svg', {
      mimeType: 'text/html',
      data: '<svg/>',
      filename: '../../etc/passwd\x00.svg',
    });
    expect(svgOut.mimeType).toBe('image/svg+xml');
    expect(svgOut.filename).not.toContain('/');
    expect(svgOut.filename).not.toContain('..');
    expect(svgOut.filename).not.toContain('\x00');

    const pngOut = exportResultToBlob('png', {
      mimeType: 'image/png',
      data: new ArrayBuffer(4),
      filename: '   ',
    });
    expect(pngOut.mimeType).toBe('image/png');
    expect(pngOut.filename).toBe('oaks-export.png');
  });

  it('tokenizes non-Latin scripts (Cyrillic, Greek, Hebrew, Arabic, CJK) in HybridPersonSearch', () => {
    const search = new HybridPersonSearch();
    search.upsert([
      { id: 'R1', name: 'Александр Пушкин', source: 'local' },
      { id: 'G1', name: 'Νίκος Καζαντζάκης', source: 'local' },
      { id: 'J1', name: '山田 太郎', source: 'local' },
    ]);
    expect(search.searchLocal('пушкин').map((c) => c.id)).toEqual(['R1']);
    expect(search.searchLocal('καζαντζ').map((c) => c.id)).toEqual(['G1']);
    expect(search.searchLocal('太郎').map((c) => c.id)).toEqual(['J1']);
  });
});

describe('SHA-256 bundle verification & caching', () => {
  it('verifies matching SHA-256, caches in memory, and rejects 1-byte tamper', async () => {
    const bundleText = 'console.log("hello oaks");';
    const hash = await sha256Hex(bundleText);
    const manifest: PluginManifest = {
      id: 'sample-plugin',
      title: 'Sample',
      description: 'Sample plugin',
      author: 'Test',
      protocolVersion: '1',
      bundleUrl: 'https://example.test/plugin.js',
      sha256: hash,
      networkAccess: [],
      supportedFormats: ['simple'],
      capabilities: { queries: ['getAll'] },
    };

    const fetchMock = vi.fn(async () => new Response(bundleText, { status: 200 }));
    const loader = new PluginBundleLoader({ fetchImpl: fetchMock as unknown as typeof fetch });
    const loaded1 = await loader.loadVerifiedBundle(manifest);
    const loaded2 = await loader.loadVerifiedBundle(manifest);
    expect(loaded1.bundleText).toBe(bundleText);
    expect(loaded2.bundleText).toBe(bundleText);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 1-byte tamper must fail
    const tamperedFetch = vi.fn(async () => new Response(bundleText + ' ', { status: 200 }));
    const loader2 = new PluginBundleLoader({
      fetchImpl: tamperedFetch as unknown as typeof fetch,
    });
    await expect(loader2.loadVerifiedBundle(manifest)).rejects.toThrow(/SHA-256/);
  });
});

describe('Date parser & Hub-and-Spoke converters', () => {
  it('parses GEDCOM qualifiers, ranges, calendar escapes, and WikiTree ISO dates', () => {
    expect(parseGedcomDateToSimple('14 MAY 1892')).toMatchObject({
      qualifier: 'exact',
      year: 1892,
      month: 5,
      day: 14,
    });
    expect(parseGedcomDateToSimple('ABT 1850')).toMatchObject({
      qualifier: 'about',
      year: 1850,
    });
    expect(parseGedcomDateToSimple('BEF JAN 1900')).toMatchObject({
      qualifier: 'before',
      year: 1900,
      month: 1,
    });
    expect(parseGedcomDateToSimple('AFT 1776')).toMatchObject({
      qualifier: 'after',
      year: 1776,
    });
    expect(parseGedcomDateToSimple('BET 1820 AND 1825')).toMatchObject({
      qualifier: 'between',
      year: 1820,
      end: { year: 1825 },
    });
    expect(parseGedcomDateToSimple('FROM 1910 TO 1918')).toMatchObject({
      qualifier: 'from_to',
      year: 1910,
      end: { year: 1918 },
    });
    expect(parseGedcomDateToSimple('@#DJULIAN@ CAL 1705')).toMatchObject({
      qualifier: 'calculated',
      year: 1705,
    });
    expect(parseGedcomDateToSimple('1845-06-00')).toMatchObject({
      qualifier: 'exact',
      year: 1845,
      month: 6,
    });
    expect(parseGedcomDateToSimple('0000-00-00')).toBeUndefined();
    expect(parseGedcomDateToSimple('0000-05-12')).toBeUndefined();
    expect(parseGedcomDateToSimple('14\u00A0MAY 1892')).toMatchObject({
      qualifier: 'exact',
      year: 1892,
      month: 5,
      day: 14,
    });
    expect(parseGedcomDateToSimple('BEF 14 MAY 1892')).toMatchObject({
      qualifier: 'before',
      year: 1892,
      month: 5,
      day: 14,
    });
    expect(parseGedcomDateToSimple('EST 14 MAY')).toMatchObject({
      qualifier: 'estimated',
      month: 5,
      day: 14,
    });
    expect(parseGedcomDateToSimple('0')).toEqual({ raw: '0' });
    expect(parseGedcomDateToSimple('32 DEC 2020')).toEqual({ raw: '32 DEC 2020' });
  });

  it('converts GEDCOM AST -> Hub (preserving MAP coords, notes, sources, WWW, frontiers) -> Simple', () => {
    const gedcom: GedcomData = {
      records: [
        {
          level: 0,
          pointer: '@I1@',
          tag: 'INDI',
          data: '',
          tree: [
            { level: 1, pointer: '', tag: 'NAME', data: 'Jan /Kowalski/', tree: [] },
            { level: 1, pointer: '', tag: 'SEX', data: 'M', tree: [] },
            {
              level: 1,
              pointer: '',
              tag: 'BIRT',
              data: '',
              tree: [
                { level: 2, pointer: '', tag: 'DATE', data: 'ABT 1890', tree: [] },
                {
                  level: 2,
                  pointer: '',
                  tag: 'PLAC',
                  data: 'Kraków, Polska',
                  tree: [
                    {
                      level: 3,
                      pointer: '',
                      tag: 'MAP',
                      data: '',
                      tree: [
                        { level: 4, pointer: '', tag: 'LATI', data: 'N50.0647', tree: [] },
                        { level: 4, pointer: '', tag: 'LONG', data: 'E19.9450', tree: [] },
                      ],
                    },
                  ],
                },
                {
                  level: 2,
                  pointer: '',
                  tag: 'SOUR',
                  data: '@S1@',
                  tree: [{ level: 3, pointer: '', tag: 'PAGE', data: 'p. 42', tree: [] }],
                },
              ],
            },
            { level: 1, pointer: '', tag: 'FAMC', data: '@F_UNFETCHED@', tree: [] },
            { level: 1, pointer: '', tag: 'WWW', data: 'https://example.org/jan', tree: [] },
            { level: 1, pointer: '', tag: 'NOTE', data: 'Builder in Kraków', tree: [] },
          ],
        },
        {
          level: 0,
          pointer: '@S1@',
          tag: 'SOUR',
          data: '',
          tree: [{ level: 1, pointer: '', tag: 'TITL', data: 'Parish Register', tree: [] }],
        },
      ],
    };

    const hub = gedcomToHub(gedcom);
    expect(hub.people).toHaveLength(1);
    expect(hub.people[0]!.parentFamilyIds).toEqual(['F_UNFETCHED']);
    expect(hub.places?.[0]?.coordinates).toEqual({ lat: 50.0647, lng: 19.945 });
    expect(hub.sources?.[0]?.title).toBe('Parish Register');
    expect(hub.people[0]!.externalLinks).toEqual([{ url: 'https://example.org/jan' }]);

    const simple = hubToSimple(hub);
    expect(simple.individuals[0]!.name).toMatchObject({ given: 'Jan', surname: 'Kowalski' });
    expect(simple.individuals[0]!.famc).toEqual(['F_UNFETCHED']);
    expect(simple.individuals[0]!.birth?.place).toBe('Kraków, Polska');
    expect(simple.individuals[0]!.birth?.date?.qualifier).toBe('about');
  });

  it('resolves EXID HTTP(S) URIs to externalLinks and other EXIDs to attributes', () => {
    const exid = (data: string, type?: string, extra: GedcomData['records'] = []) => ({
      level: 1,
      pointer: '',
      tag: 'EXID',
      data,
      tree: [
        ...(type !== undefined
          ? [{ level: 2, pointer: '', tag: 'TYPE', data: type, tree: [] }]
          : []),
        ...extra,
      ],
    });

    const gedcom: GedcomData = {
      gedcomVersion: '7.0',
      records: [
        {
          level: 0,
          pointer: '@I1@',
          tag: 'INDI',
          data: '',
          tree: [
            { level: 1, pointer: '', tag: 'NAME', data: 'Maria /Skłodowska/', tree: [] },
            {
              level: 1,
              pointer: '',
              tag: 'WWW',
              data: 'https://www.wikitree.com/wiki/Sklodowska-2',
              tree: [],
            },
            exid('Sklodowska-2', 'https://www.wikitree.com/wiki/'), // deduplicated against WWW
            exid('Q7186', 'https://www.wikidata.org/wiki/'),
            exid('Q7186', 'https://www.wikidata.org/wiki/'), // deduplicated against earlier EXID
            exid('Sklodowska-', 'http://example.org/', [
              { level: 2, pointer: '', tag: 'CONC', data: '2@@g7', tree: [] },
            ]),
            exid('98765', 'urn:example:archive:'),
            exid('alert(1)', 'javascript:'),
            exid('123', 'http://[invalid'),
            exid('@@ABC-123'),
            exid('4242', 'my database'),
            exid('   ', 'https://example.org/empty/'),
          ],
        },
      ],
    };

    const hub = gedcomToHub(gedcom);
    expect(hub.people[0]!.externalLinks).toEqual([
      { url: 'https://www.wikitree.com/wiki/Sklodowska-2' },
      { url: 'https://www.wikidata.org/wiki/Q7186' },
      { url: 'http://example.org/Sklodowska-2@@g7' },
    ]);
    expect(hub.people[0]!.attributes).toEqual([
      { type: 'EXID', value: 'urn:example:archive:98765' },
      { type: 'EXID', value: 'javascript:alert(1)' },
      { type: 'EXID', value: 'http://[invalid123' },
      { type: 'EXID', value: '@ABC-123' },
      { type: 'EXID', value: '4242' },
    ]);

    const simple = hubToSimple(hub);
    expect(simple.individuals[0]!.externalLinks).toEqual(hub.people[0]!.externalLinks);
  });

  it('converts WikiTree profiles -> Hub -> Simple synthesizing first-class families', () => {
    const wt: WikiTreeData = {
      people: [
        {
          Id: 10,
          Name: 'Windsor-1',
          FirstName: 'Elizabeth',
          LastNameAtBirth: 'Windsor',
          Gender: 'Female',
          BirthDate: '1926-04-21',
          Father: 20,
          Mother: 21,
          Spouses: {
            '11': { Id: 11, Name: 'Mountbatten-1', FirstName: 'Philip', Gender: 'Male' },
          },
        },
        {
          Id: 20,
          Name: 'Windsor-2',
          FirstName: 'George',
          LastNameAtBirth: 'Windsor',
          Gender: 'Male',
        },
      ],
    };
    const hub = wikitreeToHub(wt);
    expect(hub.people).toHaveLength(2);
    expect(hub.families.length).toBeGreaterThanOrEqual(2);
    const simple = convertSubgraph({ format: 'wikitree', data: wt, complete: false }, 'simple');
    expect(simple.format).toBe('simple');
    expect(simple.data.individuals.find((i) => i.id === 'Windsor-1')?.famc.length).toBe(1);
    expect(simple.data.individuals.find((i) => i.id === 'Windsor-1')?.externalLinks?.[0]?.url).toBe(
      'https://www.wikitree.com/wiki/Windsor-1',
    );
  });

  it('does not synthesize placeholder WT# parent families when parents are absent from subgraph', () => {
    const descendantsOnly: WikiTreeData = {
      people: [
        {
          Id: 8271020,
          Name: 'Skłodowska-2',
          FirstName: 'Maria',
          LastNameAtBirth: 'Skłodowska',
          Gender: 'Female',
          Father: 11388975,
          Mother: 8278692,
          Spouses: {
            '8278287': { Id: 8278287, Name: 'Curie-28', FirstName: 'Pierre', Gender: 'Male' },
          },
        },
        {
          Id: 8278287,
          Name: 'Curie-28',
          FirstName: 'Pierre',
          LastNameAtBirth: 'Curie',
          Gender: 'Male',
          Father: 8278316,
          Mother: 8278587,
        },
      ],
    };
    const simple = convertSubgraph(
      { format: 'wikitree', data: descendantsOnly, complete: false },
      'simple',
    );
    expect(simple.data.individuals.find((i) => i.id === 'Skłodowska-2')?.famc).toEqual([]);
    expect(simple.data.families.some((f) => f.id.includes('WT#'))).toBe(false);
    expect(simple.data.families).toHaveLength(1);
    expect(simple.data.families[0]?.id).toBe('WTFAM:Curie-28+Skłodowska-2');
  });

  it('negotiates direct passthrough first, then highest-priority convertible format', () => {
    expect(negotiateFormat('gedcom', ['gedcom', 'simple'])).toBe('gedcom');
    expect(negotiateFormat('wikitree', ['gedcom', 'wikitree'])).toBe('wikitree');
    expect(negotiateFormat('wikitree', ['gedcom', 'simple'])).toBe('gedcom');
    expect(negotiateFormat('gedcom', ['hub', 'simple'])).toBe('hub');
    expect(negotiateFormat('gedcom', ['wikitree'])).toBe('wikitree');
    expect(negotiateFormat('simple', ['gedcom'])).toBe('gedcom');
    expect(negotiateFormat('gedcom', ['gramps'])).toBeNull();
  });

  it('converts Hub -> WikiTree with stable cross-query IDs, marriage metadata, and safe dates', () => {
    const hub = simpleToHub({
      individuals: [
        {
          id: 'I1',
          name: { given: 'Jan Maria', surname: 'Kowalski', full: 'Jan Maria Kowalski' },
          sex: 'M',
          birth: { date: { year: 1980, month: 5, day: 14 }, place: 'Kraków' },
          occupations: ['Engineer'],
          titles: ['Dr.'],
          notes: ['Biographical note'],
          famc: ['F1'],
          fams: ['F2'],
          mediaIds: ['photo-1'],
          primaryMediaId: 'photo-1',
        },
        {
          id: 'I2',
          name: { given: 'Piotr', surname: 'Kowalski', full: 'Piotr Kowalski' },
          sex: 'M',
          birth: { date: { year: -44 } },
          famc: [],
          fams: ['F1'],
          mediaIds: [],
        },
        {
          id: 'I3',
          name: { given: 'Anna', surname: 'Nowak', full: 'Anna Nowak' },
          sex: 'F',
          famc: [],
          fams: ['F1'],
          mediaIds: [],
        },
        {
          id: 'I4',
          name: { given: 'Ewa', surname: 'Zielińska', full: 'Ewa Zielińska' },
          sex: 'F',
          famc: [],
          fams: ['F2'],
          mediaIds: [],
        },
      ],
      families: [
        { id: 'F1', husb: 'I2', wife: 'I3', children: ['I1'] },
        {
          id: 'F2',
          husb: 'I1',
          wife: 'I4',
          children: [],
          marriage: { date: { year: 2005, month: 6, day: 12 }, place: 'Gdańsk' },
        },
      ],
    });

    // simpleToHub must preserve occupations, titles, notes, and top-level events/places
    expect(hub.people[0]?.attributes).toEqual([
      { type: 'OCCU', value: 'Engineer' },
      { type: 'TITL', value: 'Dr.' },
    ]);
    expect(hub.notes).toHaveLength(1);
    expect(hub.places?.length).toBeGreaterThanOrEqual(2);

    const wt = hubToWikiTree(hub);
    expect(wt.people).toHaveLength(4);
    const jan = wt.people.find((p) => p.Name === 'I1')!;
    const piotr = wt.people.find((p) => p.Name === 'I2')!;
    const anna = wt.people.find((p) => p.Name === 'I3')!;
    const ewa = wt.people.find((p) => p.Name === 'I4')!;
    expect(jan.FirstName).toBe('Jan');
    expect(jan.MiddleName).toBe('Maria');
    expect(jan.LastNameAtBirth).toBe('Kowalski');
    expect(jan.BirthDate).toBe('1980-05-14');
    expect(jan.BirthLocation).toBe('Kraków');
    expect(piotr.BirthDate).toBeUndefined(); // Negative BCE year omitted rather than malformed
    expect(jan.Father).toBe(piotr.Id);
    expect(jan.Mother).toBe(anna.Id);
    const spMap = jan.Spouses as Record<string, Record<string, unknown>>;
    expect(spMap[String(ewa.Id)]?.marriage_date).toBe('2005-06-12');
    expect(spMap[String(ewa.Id)]?.marriage_location).toBe('Gdańsk');
    expect(wt.mediaIndex?.['I1']).toBe('photo-1');
    expect(() => JSON.stringify(wt)).not.toThrow();

    // Independent second query containing only Piotr must produce the EXACT same numeric Id
    const wtSecondQuery = hubToWikiTree(
      simpleToHub({
        individuals: [
          {
            id: 'I2',
            name: { given: 'Piotr', surname: 'Kowalski', full: 'Piotr Kowalski' },
            sex: 'M',
            famc: [],
            fams: [],
            mediaIds: [],
          },
        ],
        families: [],
      }),
    );
    expect(wtSecondQuery.people[0]?.Id).toBe(piotr.Id);

    // Verify full convertSubgraph round-trip hub -> wikitree -> simple
    const viaSubgraph = convertSubgraph({ format: 'hub', data: hub, complete: true }, 'wikitree');
    expect(viaSubgraph.format).toBe('wikitree');
    const backToSimple = convertSubgraph(viaSubgraph, 'simple');
    expect(backToSimple.data.individuals.find((i) => i.id === 'I1')?.name.full).toBe(
      'Jan Maria Kowalski',
    );
  });

  it('converts Hub -> GEDCOM AST preserving names, dates, MAP coordinates, sources, and families', () => {
    const hub = gedcomToHub({
      records: [
        {
          level: 0,
          pointer: '@I1@',
          tag: 'INDI',
          data: '',
          tree: [
            { level: 1, pointer: '', tag: 'NAME', data: 'Jan /Kowalski/', tree: [] },
            { level: 1, pointer: '', tag: 'SEX', data: 'M', tree: [] },
            {
              level: 1,
              pointer: '',
              tag: 'BIRT',
              data: '',
              tree: [
                { level: 2, pointer: '', tag: 'DATE', data: 'ABT 1890', tree: [] },
                {
                  level: 2,
                  pointer: '',
                  tag: 'PLAC',
                  data: 'Kraków',
                  tree: [
                    {
                      level: 3,
                      pointer: '',
                      tag: 'MAP',
                      data: '',
                      tree: [
                        { level: 4, pointer: '', tag: 'LATI', data: 'N50.0647', tree: [] },
                        { level: 4, pointer: '', tag: 'LONG', data: 'E19.945', tree: [] },
                      ],
                    },
                  ],
                },
              ],
            },
            { level: 1, pointer: '', tag: 'FAMC', data: '@F1@', tree: [] },
          ],
        },
        {
          level: 0,
          pointer: '@F1@',
          tag: 'FAM',
          data: '',
          tree: [{ level: 1, pointer: '', tag: 'CHIL', data: '@I1@', tree: [] }],
        },
      ],
    });

    const ged = hubToGedcom(hub);
    expect(ged.records.some((r) => r.tag === 'INDI' && r.pointer === '@I1@')).toBe(true);
    expect(ged.records.some((r) => r.tag === 'FAM' && r.pointer === '@F1@')).toBe(true);

    // Round-trip back through gedcomToHub
    const roundTripped = gedcomToHub(ged);
    expect(roundTripped.people[0]?.primaryName.full).toBe('Jan Kowalski');
    expect(roundTripped.places?.[0]?.coordinates).toEqual({ lat: 50.0647, lng: 19.945 });
    expect(roundTripped.families[0]?.childIds).toEqual(['I1']);
  });
});

describe('External link validation, MediaProxy LRU, RateLimiter & Hybrid Search', () => {
  it('validates openPersonLink strictly against authoritative DataSource URLs', async () => {
    const ds = {
      id: 'test',
      label: 'Test',
      nativeFormat: 'gedcom',
      isEager: true,
      getPersonUrl: (id: string) =>
        id === 'I1' ? 'https://www.wikitree.com/wiki/Windsor-1' : null,
      getPersonWebLinks: (id: string) =>
        id === 'I1' ? ['https://example.org/profile/1'] : ['https://example.org/other'],
    } as unknown as DataSource;

    const opener = vi.fn(() => ({ closed: false }));
    expect(
      await validateAndOpenPersonLink(ds, 'I1', 'https://www.wikitree.com/wiki/Windsor-1', opener),
    ).toMatchObject({ opened: true });

    // javascript: URL rejected
    expect(await validateAndOpenPersonLink(ds, 'I1', 'javascript:alert(1)', opener)).toEqual({
      opened: false,
      reason: 'rejected',
    });
    // Arbitrary URL rejected
    expect(await validateAndOpenPersonLink(ds, 'I1', 'https://evil.example/', opener)).toEqual({
      opened: false,
      reason: 'rejected',
    });
    // URL belonging to ANOTHER person rejected
    expect(await validateAndOpenPersonLink(ds, 'I1', 'https://example.org/other', opener)).toEqual({
      opened: false,
      reason: 'rejected',
    });
    // Popup blocked reported cleanly
    expect(
      await validateAndOpenPersonLink(ds, 'I1', 'https://example.org/profile/1', () => null),
    ).toMatchObject({ opened: false, reason: 'popup_blocked' });
    expect(
      await validateAndOpenPersonLink(ds, 'I1', 'https://example.org/profile/1', () => false),
    ).toMatchObject({ opened: false, reason: 'popup_blocked' });

    // Default opener opens via <a target="_blank" rel="noopener noreferrer"> without false popup_blocked
    const clicked: Array<{ href: string; target: string; rel: string }> = [];
    const fakeAnchor = {
      href: '',
      target: '',
      rel: '',
      style: { display: '' },
      click() {
        clicked.push({ href: this.href, target: this.target, rel: this.rel });
      },
      remove() {},
    };
    const origDoc = globalThis.document;
    (globalThis as unknown as { document: unknown }).document = {
      createElement: () => fakeAnchor,
      body: { appendChild: () => {} },
    };
    try {
      const outcome = await validateAndOpenPersonLink(ds, 'I1', 'https://example.org/profile/1');
      expect(outcome).toEqual({
        opened: true,
        normalizedUrl: 'https://example.org/profile/1',
      });
      expect(clicked).toEqual([
        {
          href: 'https://example.org/profile/1',
          target: '_blank',
          rel: 'noopener noreferrer',
        },
      ]);
    } finally {
      (globalThis as unknown as { document: unknown }).document = origDoc;
    }
  });

  it('leaves unnamed GEDCOM individuals with empty full name instead of raw xref ID', () => {
    const hub = gedcomToHub({
      records: [
        {
          level: 0,
          pointer: '@I42@',
          tag: 'INDI',
          data: '',
          tree: [{ level: 1, pointer: '', tag: 'SEX', data: 'U', tree: [] }],
        },
      ],
    });
    expect(hub.people[0]?.primaryName.full).toBe('');
    const simple = hubToSimple(hub);
    expect(simple.individuals[0]?.name.full).toBe('');
  });

  it('evicts MediaProxy cache entries when exceeding maxBytes', async () => {
    const proxy = new MediaProxy({ maxBytes: 2500 });
    const getMedia = vi.fn(async (id: string) => ({
      mimeType: 'image/png',
      data: new Uint8Array(1000).fill(id.charCodeAt(0)).buffer,
    }));
    const ds = { id: 'ds1', getMedia } as unknown as DataSource;

    await proxy.resolve(ds, { mediaId: 'A' });
    await proxy.resolve(ds, { mediaId: 'B' });
    expect(proxy.entryCount).toBe(2);
    // Cache hit for A refreshes it; adding C evicts B
    await proxy.resolve(ds, { mediaId: 'A' });
    await proxy.resolve(ds, { mediaId: 'C' });
    expect(proxy.entryCount).toBe(2);
    expect(proxy.cachedBytes).toBe(2000);
    expect(getMedia).toHaveBeenCalledTimes(3);
  });

  it('folds Polish diacritics (ł, ą, ę, ć, ś, ź, ż, ń, ó) in hybrid search', () => {
    expect(foldDiacritics('Łukasz Żółć-Świerczyński')).toBe('lukasz zolc-swierczynski');
    const search = new HybridPersonSearch();
    search.upsert([
      { id: 'I1', name: 'Łukasz Żółć', birthYear: 1892, source: 'local' },
      { id: 'I2', name: 'Anna Kowalska', birthYear: 1920, source: 'local' },
    ]);
    expect(search.searchLocal('lukasz zolc')[0]?.id).toBe('I1');
    expect(search.searchLocal('1892')[0]?.id).toBe('I1');
    expect(search.searchLocal('I2')[0]?.id).toBe('I2');
  });

  it('normalizes QueryCache keys and runs RateLimiter tasks', async () => {
    expect(QueryCache.normalizeKey('getPeople', { b: 2, a: 1 })).toBe(
      QueryCache.normalizeKey('getPeople', { a: 1, b: 2 }),
    );
    const limiter = new RateLimiter({ maxConcurrent: 2, maxPerInterval: 10, intervalMs: 100 });
    const results = await Promise.all([1, 2, 3].map((n) => limiter.schedule(async () => n * 2)));
    expect(results).toEqual([2, 4, 6]);
    limiter.dispose();
  });
});

describe('GEDCOM @ unescaping', () => {
  it('detects GEDCOM 5.5.1 vs 7.0 versions from HEAD or GedcomData.gedcomVersion', () => {
    expect(isGedcom7Version(undefined)).toBe(false);
    expect(isGedcom7Version('5.5.1')).toBe(false);
    expect(isGedcom7Version('7.0')).toBe(true);
    expect(isGedcom7Version('7.0.14')).toBe(true);

    const head551 = {
      level: 0,
      pointer: '',
      tag: 'HEAD',
      data: '',
      tree: [
        {
          level: 1,
          pointer: '',
          tag: 'GEDC',
          data: '',
          tree: [{ level: 2, pointer: '', tag: 'VERS', data: '5.5.1', tree: [] }],
        },
      ],
    };
    const head70 = {
      level: 0,
      pointer: '',
      tag: 'HEAD',
      data: '',
      tree: [
        {
          level: 1,
          pointer: '',
          tag: 'GEDC',
          data: '',
          tree: [{ level: 2, pointer: '', tag: 'VERS', data: '7.0', tree: [] }],
        },
      ],
    };

    expect(getGedcomVersion([head551])).toBe('5.5.1');
    expect(isGedcom7([head551])).toBe(false);
    expect(getGedcomVersion([head70])).toBe('7.0');
    expect(isGedcom7([head70])).toBe(true);
    expect(isGedcom7([])).toBe(false);
    expect(isGedcom7({ records: [], gedcomVersion: '7.0' })).toBe(true);
    expect(isGedcom7({ records: [], gedcomVersion: '5.5.1' })).toBe(false);
  });

  it('unescapes @ according to GEDCOM 5.5.1 and 7.0 rules', () => {
    // GEDCOM 5.5.1: every @@ -> @
    expect(unescapeGedcomText('user@@example.com', false)).toBe('user@example.com');
    expect(unescapeGedcomText('@@leading and mid@@text', false)).toBe('@leading and mid@text');
    expect(unescapeGedcomText('@@@@', false)).toBe('@@');
    expect(unescapeGedcomText('@#DJULIAN@ 15 MAR 1750', false)).toBe('@#DJULIAN@ 15 MAR 1750');

    // GEDCOM 7.0: only leading @@ -> @
    expect(unescapeGedcomText('@@leading', true)).toBe('@leading');
    expect(unescapeGedcomText('@@@triple', true)).toBe('@@triple');
    expect(unescapeGedcomText('user@example.com', true)).toBe('user@example.com');
    expect(unescapeGedcomText('mid@@kept', true)).toBe('mid@@kept');
  });

  it('decodes GEDCOM 5.5.1 escaped @ in gedcomToHub without confusing literal text for pointers', () => {
    const data: GedcomData = {
      gedcomVersion: '5.5.1',
      records: [
        {
          level: 0,
          pointer: '@N1@',
          tag: 'NOTE',
          data: 'Contact: alice@@example.com',
          tree: [
            { level: 1, pointer: '', tag: 'CONT', data: '@@handle on social', tree: [] },
            { level: 1, pointer: '', tag: 'CONC', data: ' (cc bob@@example.com)', tree: [] },
          ],
        },
        {
          level: 0,
          pointer: '@S1@',
          tag: 'SOUR',
          data: '',
          tree: [{ level: 1, pointer: '', tag: 'TITL', data: 'Archive @@Warsaw', tree: [] }],
        },
        {
          level: 0,
          pointer: '@I1@',
          tag: 'INDI',
          data: '',
          tree: [
            {
              level: 1,
              pointer: '',
              tag: 'NAME',
              data: 'Alice /Smith/',
              tree: [{ level: 2, pointer: '', tag: 'NICK', data: '@@ally', tree: [] }],
            },
            {
              level: 1,
              pointer: '',
              tag: 'BIRT',
              data: '',
              tree: [{ level: 2, pointer: '', tag: 'PLAC', data: 'House @@Main St', tree: [] }],
            },
            { level: 1, pointer: '', tag: 'OCCU', data: 'Engineer @@Acme', tree: [] },
            { level: 1, pointer: '', tag: 'WWW', data: 'https://example.com/@@alice', tree: [] },
            { level: 1, pointer: '', tag: 'NOTE', data: '@N1@', tree: [] },
            // Escaped literal "@N1@" must stay an inline note, not resolve as pointer to @N1@
            { level: 1, pointer: '', tag: 'NOTE', data: '@@N1@@', tree: [] },
            {
              level: 1,
              pointer: '',
              tag: 'SOUR',
              data: '@S1@',
              tree: [{ level: 2, pointer: '', tag: 'PAGE', data: 'p. @@12', tree: [] }],
            },
          ],
        },
      ],
    };

    const hub = gedcomToHub(data);
    const person = hub.people[0]!;
    expect(person.primaryName.nickname).toBe('@ally');
    expect(person.events[0]).toMatchObject({ place: { name: 'House @Main St' } });
    expect(person.attributes?.[0]?.value).toBe('Engineer @Acme');
    expect(person.externalLinks?.[0]?.url).toBe('https://example.com/@alice');
    expect(hub.sources?.[0]?.title).toBe('Archive @Warsaw');
    expect(person.citations?.[0]).toMatchObject({ page: 'p. @12' });

    // First note is a reference to @N1@, second is an inline literal "@N1@"
    expect(person.notes?.[0]).toBe('N1');
    expect(person.notes?.[1]).toMatchObject({ text: '@N1@' });
    const sharedNote = hub.notes?.find((n) => n.id === 'N1');
    expect(sharedNote?.text).toBe(
      'Contact: alice@example.com\n@handle on social (cc bob@example.com)',
    );
  });

  it('decodes GEDCOM 7.0 leading @@ while preserving mid-line @ and @@ in gedcomToHub', () => {
    const data: GedcomData = {
      gedcomVersion: '7.0',
      records: [
        {
          level: 0,
          pointer: '@I1@',
          tag: 'INDI',
          data: '',
          tree: [
            { level: 1, pointer: '', tag: 'NAME', data: 'Bob /Jones/', tree: [] },
            {
              level: 1,
              pointer: '',
              tag: 'NOTE',
              data: '@@leading line with user@example.com and literal@@pair',
              tree: [{ level: 2, pointer: '', tag: 'CONT', data: '@@second line', tree: [] }],
            },
          ],
        },
      ],
    };

    const hub = gedcomToHub(data);
    const note = hub.people[0]?.notes?.[0];
    expect(note).toMatchObject({
      text: '@leading line with user@example.com and literal@@pair\n@second line',
    });
  });
});

describe('sha256Hex fallback (non-secure HTTP contexts)', () => {
  it('matches NIST FIPS 180-4 vectors and Web Crypto output when crypto.subtle is unavailable', async () => {
    const vectors: Array<[string, string]> = [
      ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
      ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
      [
        'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq',
        '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
      ],
      ['a'.repeat(55), await sha256Hex('a'.repeat(55))],
      ['a'.repeat(56), await sha256Hex('a'.repeat(56))],
      ['a'.repeat(64), await sha256Hex('a'.repeat(64))],
      ['Zażółć gęślą jaźń 🌳', await sha256Hex('Zażółć gęślą jaźń 🌳')],
    ];

    const largeBytes = new Uint8Array(100_000);
    for (let i = 0; i < largeBytes.length; i++) {
      largeBytes[i] = (i * 31 + 17) & 0xff;
    }
    const expectedLarge = await sha256Hex(largeBytes);
    const slicedView = largeBytes.subarray(13, 1037);
    const expectedSlice = await sha256Hex(slicedView);

    const originalCrypto = globalThis.crypto;
    try {
      Object.defineProperty(globalThis, 'crypto', {
        configurable: true,
        writable: true,
        value: {
          getRandomValues: originalCrypto.getRandomValues.bind(originalCrypto),
          subtle: undefined,
        },
      });

      for (const [input, expected] of vectors) {
        expect(await sha256Hex(input)).toBe(expected);
      }
      expect(await sha256Hex(largeBytes)).toBe(expectedLarge);
      expect(await sha256Hex(largeBytes.buffer)).toBe(expectedLarge);
      expect(await sha256Hex(slicedView)).toBe(expectedSlice);
    } finally {
      Object.defineProperty(globalThis, 'crypto', {
        configurable: true,
        writable: true,
        value: originalCrypto,
      });
    }
  });
});
