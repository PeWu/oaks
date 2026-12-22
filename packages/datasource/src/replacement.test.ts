import { GedcomDataSource } from './gedcom-source.js';
import 'fake-indexeddb/auto';
import { describe, it, expect, vi } from 'vitest';
import { LocalTreeStore, MemoryTreeStore } from './indexeddb-store.js';

describe.each([new LocalTreeStore('replacement-regression'), new MemoryTreeStore()])(
  'tree replacement',
  (store) => {
    it('rejects an empty replacement before writing metadata or payload', async () => {
      const original = await store.saveFile(
        'a.ged',
        '0 HEAD\n0 @I1@ INDI\n1 NAME Alice /Sample/\n0 TRLR',
      );
      const { id } = original.metadata;
      await expect(store.saveFile('a.ged', '0 HEAD\n0 TRLR', id)).rejects.toMatchObject({
        code: 'NO_INDIVIDUALS',
      });
      const retained = await store.loadTree(id);
      expect(retained?.metadata).toEqual(original.metadata);
      expect(retained?.dataSource.getSearchablePeople()[0]?.name).toContain('Alice');
      await store.saveFile('a.ged', '0 HEAD\n0 @I2@ INDI\n1 NAME Bob /Sample/\n0 TRLR', id);
      expect((await store.loadTree(id))?.dataSource.getSearchablePeople()[0]?.name).toContain(
        'Bob',
      );
      expect(await store.listStoredTrees()).toHaveLength(1);
      await store.clearAll();
    });
  },
);

it('reads companions without contacting linked image hosts', async () => {
  const fetchImpl = vi.fn(
    async () => new Response('remote', { headers: { 'Content-Type': 'image/jpeg' } }),
  );
  const ds = new GedcomDataSource({
    id: 'test',
    label: 'test',
    gedcomText:
      '0 HEAD\n0 @I1@ INDI\n1 OBJE @O1@\n0 @O1@ OBJE\n1 FILE https://example.org/p.jpg\n0 TRLR',
    fetchImpl,
    mediaFiles: new Map([['other.jpg', { mimeType: 'image/jpeg', bytes: new Uint8Array([42]) }]]),
  });
  expect(await ds.getBundledMedia('O1')).toBeNull();
  expect(new Uint8Array((await ds.getBundledMedia('other.jpg'))!.data)[0]).toBe(42);
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(await ds.getMedia('O1')).not.toBeNull();
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});
