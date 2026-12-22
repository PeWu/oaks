import { expect, it } from 'vitest';
import type { DataSource, SearchCandidate } from './datasource-interface.js';
import { HybridPersonSearch } from './search-index.js';

function deferred() {
  let resolve!: (rows: SearchCandidate[]) => void;
  const pending = new Promise<SearchCandidate[]>((done) => {
    resolve = done;
  });
  return { resolve, source: { getSearchablePeople: () => pending } as DataSource };
}

it.each(['clear', 'replace'])('ignores late index loads after %s', async (mode) => {
  const engine = new HybridPersonSearch();
  const first = deferred();
  const old = engine.indexFromDataSource(first.source);
  if (mode === 'replace') {
    const second = deferred();
    const current = engine.indexFromDataSource(second.source);
    second.resolve([{ id: '1', name: 'Current', source: 'local' }]);
    await current;
  } else engine.clear();
  first.resolve(['1', '2'].map((id) => ({ id, name: 'Old', source: 'local' })));
  await old;
  expect(engine.searchLocal('').map((p) => p.name)).toEqual(mode === 'replace' ? ['Current'] : []);
});

it.each([0, 1, 20])('caps hybrid matches at %i in either remote order', async (limit) => {
  const engine = new HybridPersonSearch();
  engine.upsert(
    Array.from({ length: 20 }, (_, i) => ({ id: String(i), name: `Test ${i}`, source: 'local' })),
  );
  const remote = ['new', '0'].map((id) => ({ id, name: 'Remote', source: 'remote' as const }));
  for (const hits of [remote, [...remote].reverse()]) {
    const { local, remotePromise } = engine.searchHybrid(
      'Test',
      { searchRemote: async () => hits } as unknown as DataSource,
      { limit },
    );
    expect(local).toHaveLength(limit);
    expect(await remotePromise).toEqual(local);
  }
});
