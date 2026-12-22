import 'fake-indexeddb/auto';
import { strToU8, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { convertSubgraph } from '@oaksjs/shell';
import { GedcomDataSource } from './gedcom-source.js';
import { LocalTreeStore } from './indexeddb-store.js';
import { WikiTreeDataSource } from './wikitree-source.js';

function wiki(rows: (keys: string) => unknown[]) {
  return new WikiTreeDataSource({
    rootWikiTreeId: 'Root-1',
    onWikiTreeDomain: true,
    fetchImpl: async (url) =>
      Response.json([{ people: rows(new URL(String(url)).searchParams.get('keys')!) }]),
  });
}

it('expands each flat frontier once with identical cold and warm scopes', async () => {
  const root = { Name: 'Root-1', Id: 1, Spouses: [{ Name: 'Other-1' }] };
  const child = { Name: 'Child-2', Id: 2, Father: 1 };
  const grand = { Name: 'Grand-3', Id: 3, Father: 2 };
  const calls: string[] = [];
  const ds = wiki((keys) => {
    calls.push(keys);
    return keys === root.Name
      ? [root, child, { Name: 'Other-1' }]
      : [child, grand, { Name: 'Other-2' }];
  });
  try {
    for (const depth of [2, 0, 1, 2]) {
      const res = await ds.getPeople({ ids: [root.Name], depth, includeChildren: true });
      expect(res.data.people.map((p) => p.Name)).toEqual(
        [root.Name, child.Name, grand.Name].slice(0, depth + 1),
      );
    }
    expect(calls).toEqual([root.Name, child.Name, root.Name, root.Name, root.Name, child.Name]);
  } finally {
    ds.dispose();
  }
});

it('resolves numeric-only parents without importing unrelated rows', async () => {
  const ds = wiki((keys) =>
    keys === 'Root-1'
      ? [{ Name: 'Root-1', Father: 2 }]
      : [
          { Name: 'Parent-2', Id: 2 },
          { Name: 'Other-3', Id: 3 },
        ],
  );
  try {
    expect(
      (await ds.getPeople({ ids: ['Root-1'], includeParents: true, depth: 1 })).data.people.map(
        (p) => p.Name,
      ),
    ).toEqual(['Root-1', 'Parent-2']);
  } finally {
    ds.dispose();
  }
});

it.each([false, true])('expands a spouse reached by descent, reversed=%s', async (reverse) => {
  const order = reverse ? ['B', 'A'] : ['A', 'B'];
  const ged = GedcomDataSource.fromBuffer(
    'tree',
    'tree.ged',
    `0 @R@ INDI
1 FAMS @F@
0 @A@ INDI
1 FAMS @FA@
0 @B@ INDI
1 FAMS @FB@
0 @X@ INDI
1 FAMS @FX@
0 @Y@ INDI
0 @S@ INDI
1 FAMS @FS@
0 @Z@ INDI
0 @F@ FAM
1 HUSB @R@
1 WIFE @S@
${order.map((id) => `1 CHIL @${id}@`).join('\n')}
0 @FA@ FAM
1 HUSB @A@
1 WIFE @X@
0 @FB@ FAM
1 HUSB @B@
1 CHIL @X@
0 @FX@ FAM
1 WIFE @X@
1 CHIL @Y@
0 @FS@ FAM
1 WIFE @S@
1 CHIL @Z@
0 TRLR`,
  );
  const scoped = await ged.getDescendants({ personId: 'R', generations: 3 });
  const ids = scoped.data.records.map((r) => r.pointer);
  expect(ids).toContain('@Y@');
  expect(ids).not.toContain('@Z@');
  const ds = wiki(() => [
    { Name: 'Root-1', Children: order.map((Name) => ({ Name })), Spouses: [{ Name: 'S' }] },
    { Name: 'A', Spouses: [{ Name: 'X' }] },
    { Name: 'B', Children: [{ Name: 'X' }] },
    { Name: 'X', Children: [{ Name: 'Y' }] },
    { Name: 'S', Children: [{ Name: 'Z' }] },
  ]);
  try {
    const names = (await ds.getDescendants({ personId: 'Root-1', generations: 3 })).data.people.map(
      (p) => p.Name,
    );
    expect(names).toContain('Y');
    expect(names).not.toContain('Z');
  } finally {
    ds.dispose();
  }
});

it.each(['7.0', '5.5.1'])('includes shared notes once in scoped %s reads', async (version) => {
  const tag = version === '7.0' ? 'SNOTE' : 'NOTE';
  const source = GedcomDataSource.fromBuffer(
    'notes',
    'notes.ged',
    `0 HEAD
1 GEDC
2 VERS ${version}
0 @I1@ INDI
1 ${tag} @N1@
1 ${tag} @Missing@
0 @I2@ INDI
1 ${tag} @N1@
1 NOTE @N2@
0 @N1@ ${tag} Biography
1 CONT Continued
0 @N2@ ${tag} Other
0 TRLR`,
  );
  const full = (await source.getAll()).data.records;
  const scoped = (await source.getPeople({ ids: ['I1', 'I2'] })).data.records;
  expect(scoped.filter((r) => r.tag === tag)).toEqual(
    full.filter((r) => r.tag === tag && (version === '5.5.1' || r.pointer === '@N1@')),
  );
  expect(scoped.find((r) => r.pointer === '@N1@')?.tree[0]?.data).toBe('Continued');
});

it.each([false, true])(
  'preserves case-distinct portraits across persistence, reversed=%s',
  async (reverse) => {
    const entries = [
      ['photos/A.jpg', new Uint8Array([1])],
      ['photos/a.jpg', new Uint8Array([2])],
    ] as const;
    const zip = zipSync({
      'tree.ged': strToU8(`0 @I1@ INDI
1 OBJE @M1@
0 @I2@ INDI
1 OBJE @M2@
0 @M1@ OBJE
1 FILE photos/A.jpg
0 @M2@ OBJE
1 FILE photos/a.jpg
0 TRLR`),
      ...Object.fromEntries(reverse ? [...entries].reverse() : entries),
      'photos/Unique.JPG': new Uint8Array([3]),
    });
    const store = new LocalTreeStore(`case-${reverse}`);
    const saved = await store.saveFile('tree.gdz', zip);
    const loaded = await store.loadTree(saved.metadata.id);
    for (const ds of [saved.dataSource, loaded!.dataSource]) {
      const hub = convertSubgraph(await ds.getAll(), 'hub');
      const byte = async (id: string) => new Uint8Array((await ds.getMedia(id))!.data)[0];
      for (const i of [1, 2]) {
        expect(await byte(`M${i}`)).toBe(i);
        expect(await byte(hub.data.people.find((p) => p.id === `I${i}`)!.primaryMediaId!)).toBe(i);
      }
      expect(await byte('UNIQUE.jpg')).toBe(3);
      expect(await ds.getMedia('PHOTOS/A.JPG')).toBeNull();
    }
    await store.deleteTree(saved.metadata.id);
  },
);
