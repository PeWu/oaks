/**
 * OAKS v1 Performance & Resource Benchmark Suite.
 *
 * Stress-tests synthetic GEDCOMs at 1,000 / 10,000 / 50,000 individuals:
 * - GEDCOM parse & graph indexing time
 * - Local hybrid search latency (< 50 ms target)
 * - Subgraph query + Hub/Simple conversion + JSON serialization latency
 * - IndexedDB write/read latency (1,000 & 10,000 individuals)
 * - MediaProxy LRU eviction accuracy
 */
import 'fake-indexeddb/auto';
import { performance } from 'node:perf_hooks';
import { GedcomDataSource, LocalTreeStore } from '@oaksjs/datasource';
import { convertSubgraph, HybridPersonSearch, MediaProxy } from '@oaksjs/shell';

function generateSyntheticGedcom(count: number): string {
  const lines: string[] = ['0 HEAD', '1 SOUR OAKS_BENCH', '1 CHAR UTF-8'];
  const surnames = [
    'Kowalski',
    'Nowak',
    'Wiśniewski',
    'Wójcik',
    'Kowalczyk',
    'Kamiński',
    'Lewandowski',
    'Zieliński',
    'Szymański',
    'Żółć',
  ];
  const givens = [
    'Jan',
    'Anna',
    'Piotr',
    'Maria',
    'Łukasz',
    'Katarzyna',
    'Stanisław',
    'Zofia',
    'Tomasz',
    'Ewa',
  ];

  for (let i = 1; i <= count; i++) {
    const given = givens[i % givens.length]!;
    const surname = surnames[(i * 7) % surnames.length]!;
    const year = 1800 + (i % 200);
    const sex = i % 2 === 0 ? 'F' : 'M';
    lines.push(`0 @I${i}@ INDI`);
    lines.push(`1 NAME ${given} /${surname}/`);
    lines.push(`1 SEX ${sex}`);
    lines.push(`1 BIRT`);
    lines.push(`2 DATE ${year}`);
    lines.push(`2 PLAC Kraków, Polska`);
    if (i > 2) {
      const famId = Math.floor((i - 1) / 2);
      lines.push(`1 FAMC @F${famId}@`);
    }
    if (i * 2 + 1 <= count) {
      lines.push(`1 FAMS @F${i}@`);
    }
  }

  const famCount = Math.floor(count / 2);
  for (let f = 1; f <= famCount; f++) {
    const husb = f;
    const wife = Math.min(count, f + 1);
    const child1 = f * 2;
    const child2 = f * 2 + 1;
    lines.push(`0 @F${f}@ FAM`);
    lines.push(`1 HUSB @I${husb}@`);
    if (wife !== husb) lines.push(`1 WIFE @I${wife}@`);
    if (child1 <= count) lines.push(`1 CHIL @I${child1}@`);
    if (child2 <= count) lines.push(`1 CHIL @I${child2}@`);
  }

  lines.push('0 TRLR');
  return lines.join('\n');
}

async function runBench() {
  const sizes = [1_000, 10_000, 50_000];
  console.log('=== OAKS v1 Performance Benchmarks ===\n');

  for (const n of sizes) {
    const gedcom = generateSyntheticGedcom(n);
    const byteKb = (Buffer.byteLength(gedcom, 'utf8') / 1024).toFixed(1);

    const tParseStart = performance.now();
    const ds = new GedcomDataSource({
      id: `bench-${n}`,
      label: `Bench ${n}`,
      gedcomText: gedcom,
    });
    const parseMs = performance.now() - tParseStart;

    const search = new HybridPersonSearch();
    const tIndexStart = performance.now();
    await search.indexFromDataSource(ds);
    const indexMs = performance.now() - tIndexStart;

    const tSearchStart = performance.now();
    const hits = search.searchLocal('lukasz zolc', 25);
    const searchMs = performance.now() - tSearchStart;

    const tQueryStart = performance.now();
    const anc = await ds.getAncestors({ personId: `I${Math.min(n, 500)}`, generations: 5 });
    const simple = convertSubgraph(anc, 'simple');
    const serialized = JSON.stringify(simple);
    const queryMs = performance.now() - tQueryStart;

    let idbNote = 'skipped (>10k in fake-indexeddb)';
    if (n <= 10_000) {
      const store = new LocalTreeStore(`bench-idb-${n}-${Date.now()}`);
      const tWrite = performance.now();
      const saved = await store.saveFile(`bench-${n}.ged`, gedcom);
      const writeMs = performance.now() - tWrite;
      const tRead = performance.now();
      await store.loadTree(saved.metadata.id);
      const readMs = performance.now() - tRead;
      await store.clearAll();
      idbNote = `write=${writeMs.toFixed(1)}ms, read=${readMs.toFixed(1)}ms`;
    }

    console.log(
      `[${n.toLocaleString()} people | ${byteKb} KB GEDCOM]\n` +
        `  parse+graph: ${parseMs.toFixed(1)} ms\n` +
        `  search index: ${indexMs.toFixed(1)} ms | query ("lukasz zolc" -> ${hits.length} hits): ${searchMs.toFixed(2)} ms (target < 50 ms)\n` +
        `  getAncestors(5)+convert+JSON: ${queryMs.toFixed(2)} ms (${serialized.length} chars)\n` +
        `  IndexedDB: ${idbNote}\n`,
    );

    if (searchMs >= 50) {
      throw new Error(
        `Search latency budget exceeded at ${n} people: ${searchMs.toFixed(2)} ms >= 50 ms`,
      );
    }
    ds.dispose();
  }

  // Verify MediaProxy LRU cap
  const proxy = new MediaProxy({ maxBytes: 4096 });
  const fakeDs = {
    id: 'lru',
    async getMedia(id: string) {
      return { mimeType: 'image/png', data: new Uint8Array(1500).fill(id.charCodeAt(0)).buffer };
    },
  } as any;
  for (const id of ['A', 'B', 'C', 'D', 'E']) {
    await proxy.resolve(fakeDs, { mediaId: id });
  }
  if (proxy.cachedBytes > 4096) {
    throw new Error(`MediaProxy exceeded byte budget: ${proxy.cachedBytes} > 4096`);
  }
  console.log(
    `[MediaProxy LRU] entryCount=${proxy.entryCount}, cachedBytes=${proxy.cachedBytes} / 4096 bytes OK`,
  );
}

await runBench();
