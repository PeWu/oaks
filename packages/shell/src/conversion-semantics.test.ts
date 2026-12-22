import type { GedcomRecord, HubData, SimpleDate } from '@oaksjs/plugin/types';
import { describe, expect, it } from 'vitest';
import {
  gedcomToHub,
  hubToGedcom,
  hubToSimple,
  hubToWikiTree,
  wikitreeToHub,
} from './converters.js';
import { parseGedcomDateToSimple } from './date-parser.js';

function node(tag: string, data = '', tree: GedcomRecord[] = [], pointer = ''): GedcomRecord {
  return { level: pointer ? 0 : 1, pointer, tag, data, tree };
}
const individual = (id: string, ...tree: GedcomRecord[]) => node('INDI', '', tree, `@${id}@`);

describe('shared notes and occupations', () => {
  it.each([true, false])('reserves imported IDs regardless of person order (%s)', (reverse) => {
    const people = [individual('A', node('NOTE', '@N_1@')), individual('B', node('NOTE', 'Bob'))];
    const hub = gedcomToHub({
      records: [...(reverse ? people.reverse() : people), node('NOTE', 'Alice', [], '@N_1@')],
    });
    expect(new Set(hub.notes?.map((n) => n.id)).size).toBe(2);
    for (const data of [hub, gedcomToHub(hubToGedcom(hub))]) {
      expect(Object.fromEntries(hubToSimple(data).individuals.map((i) => [i.id, i.notes]))).toEqual(
        { A: ['Alice'], B: ['Bob'] },
      );
    }
  });

  it('resolves multiline SNOTE pointers but not literal GEDCOM 7 NOTE text', () => {
    const shared = node('SNOTE', '@N@');
    const hub = gedcomToHub({
      gedcomVersion: '7.0',
      records: [
        individual(
          'A',
          shared,
          node('SNOTE', '@missing@'),
          node('NOTE', '@@N@'),
          node('BIRT', '', [shared]),
          node('OCCU', 'Pilot', [shared]),
        ),
        individual('B', shared),
        node('FAM', '', [shared], '@F@'),
        node('SNOTE', 'First', [node('CONT', 'Second')], '@N@'),
      ],
    });
    expect(hubToSimple(hub).individuals.map((i) => i.notes)).toEqual([
      ['First\nSecond', '@N@'],
      ['First\nSecond'],
    ]);
    expect(hubToSimple(gedcomToHub(hubToGedcom(hub))).individuals[0]?.notes).toEqual([
      'First\nSecond',
      '@N@',
    ]);
    expect(hub.events?.[0]?.notes).toEqual(['N']);
    expect(hub.people[0]?.attributes?.[0]?.notes).toEqual(['N']);
    expect(hub.families[0]?.notes).toEqual(['N']);
  });

  it('recognizes the Gramps attribute without changing custom labels', () => {
    const hub = gedcomToHub({ records: [individual('A')] });
    hub.people[0]!.attributes = [
      { type: 'Occupation', value: 'Engineer' },
      { type: 'Occupation history', value: 'Other' },
    ];
    expect(hubToSimple(hub).individuals[0]?.occupations).toEqual(['Engineer']);
  });
});

function parents(first = '', second = '', reverse = false) {
  const link = (id: string, pedigree: string) =>
    node('FAMC', `@${id}@`, pedigree ? [node('PEDI', pedigree)] : []);
  const links = [link('F1', first), link('F2', second)];
  const hub = gedcomToHub({
    records: [
      individual('C', ...(reverse ? links.reverse() : links)),
      individual('A', node('SEX', 'M')),
      individual('B', node('SEX', 'M')),
      individual('D', node('SEX', 'F')),
    ],
  });
  hub.families = [
    { id: 'F1', partner1Id: 'A', childIds: ['C'], events: [] },
    { id: 'F2', partner1Id: 'D', partner2Id: 'B', childIds: ['C'], events: [] },
  ];
  return hub;
}

describe('parent family projection', () => {
  it('takes both slots from one family and retains alternatives', () => {
    const [child, a] = hubToWikiTree(parents()).people;
    expect(child?.Father).toBe(a?.Id);
    expect(child?.Mother).toBeUndefined();
    expect(Object.keys(child!.Parents!)).toHaveLength(3);
    const hub = parents('', '', true);
    hub.people.splice(2, 1); // unfetched father, reversed partner order
    const [c, , d] = hubToWikiTree(hub).people;
    expect(c?.Mother).toBe(d?.Id);
    expect(c?.Father).toBeDefined();
  });
  it.each([true, false])('prefers explicit birth and re-emits PEDI (%s)', (reverse) => {
    const hub = parents('adopted', 'BIRTH', reverse);
    hub.families[0]!.partner2Id = 'E';
    const roundTrip = gedcomToHub(hubToGedcom(hub));
    expect(roundTrip.people[0]).toMatchObject({
      parentFamilyLinks: expect.arrayContaining([
        { familyId: 'F1', pedigree: 'adopted' },
        { familyId: 'F2', pedigree: 'birth' },
      ]),
    });
    expect(hubToSimple(roundTrip).individuals[0]?.famc).toHaveLength(2);
    const [c, , b, d] = hubToWikiTree(roundTrip).people;
    expect(c).toMatchObject({
      Father: b!.Id,
      Mother: d!.Id,
      FatherPedigree: 'birth',
      MotherPedigree: 'birth',
    });
  });
  it('distinguishes foster-only from untyped links', () => {
    const hub = parents('foster');
    hub.people[0]!.parentFamilyIds = ['F1'];
    expect(hubToWikiTree(hub).people[0]?.FatherPedigree).toBe('foster');
    expect(hubToWikiTree(parents()).people[0]?.FatherPedigree).toBeUndefined();
  });
});

function dated(date: SimpleDate): HubData {
  const hub = gedcomToHub({
    records: [
      individual('A', node('SEX', 'M'), node('FAMS', '@F@')),
      individual('B', node('SEX', 'F'), node('FAMS', '@F@')),
    ],
  });
  hub.people[0]!.events = [
    { id: '1', type: 'BIRT', date },
    { id: '2', type: 'DEAT', date },
  ];
  hub.families = [
    {
      id: 'F',
      partner1Id: 'A',
      partner2Id: 'B',
      childIds: [],
      events: [{ id: '3', type: 'MARR', date }],
    },
  ];
  return hub;
}
const written = (date: SimpleDate) =>
  hubToGedcom(dated(date))
    .records.find((r) => r.tag === 'INDI')
    ?.tree.find((r) => r.tag === 'BIRT')
    ?.tree.find((r) => r.tag === 'DATE')?.data;

describe('date semantics', () => {
  it.each([
    'FROM 1900',
    'TO 1900',
    'FROM 1900 TO 1910',
    'BET 1900 AND 1910',
    '@#DJULIAN@ 12 MAR 1900',
    'undated',
  ])('does not invent a WikiTree point for %s', (raw) => {
    const date = parseGedcomDateToSimple(raw)!;
    expect(written(date)).toBe(raw);
    expect(hubToWikiTree(dated(date)).people[0]?.BirthDate).toBeUndefined();
  });
  it('honors edits instead of replaying stale raw dates', () => {
    expect(written({ ...parseGedcomDateToSimple('@#DJULIAN@ 1900'), year: 1901 })).toBe('1901');
    expect(written({ ...parseGedcomDateToSimple('TO 1900'), end: { year: 1901 } })).toBe('TO 1901');
  });
  it.each([
    ['12 MAR 1900', 'certain'],
    ['BEF 12 MAR 1900', 'before'],
    ['AFT 12 MAR 1900', 'after'],
    ['ABT 12 MAR 1900', 'guess'],
  ])('keeps status for %s', (raw, status) => {
    const date = parseGedcomDateToSimple(raw)!;
    expect(written(date)).toBe(raw);
    const wt = hubToWikiTree(dated(date));
    const person = wt.people[0]!;
    expect(person).toMatchObject({
      BirthDate: '1900-03-12',
      DataStatus: { BirthDate: status, DeathDate: status },
    });
    expect(Object.values(person.Spouses!)[0]).toMatchObject({
      DataStatus: { MarriageDate: status },
    });
    expect(wikitreeToHub(wt).events?.map((e) => e.date?.qualifier)).toEqual(
      Array(3).fill(date.qualifier),
    );
  });
});
