import type { DataSource, SearchCandidate } from './datasource-interface.js';

/**
 * Normalizes strings for diacritic-insensitive matching, explicitly folding
 * Polish `ł`/`Ł` (which Unicode NFD does not decompose) as well as standard
 * combining diacritical marks.
 */
export function foldDiacritics(input: string): string {
  return input
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'l')
    .replace(/ø/g, 'o')
    .replace(/Ø/g, 'o')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

interface IndexedEntry {
  candidate: SearchCandidate;
  foldedName: string;
  foldedId: string;
  tokens: string[];
  years: string[];
}

/** Immediate local matches and optional asynchronous remote search promise from `HybridPersonSearch.search`. */
export interface HybridSearchResult {
  local: SearchCandidate[];
  remotePromise?: Promise<SearchCandidate[]>;
}

/**
 * Local normalized person search index merged with optional debounced remote
 * search (`DataSource.searchRemote`).
 */
export class HybridPersonSearch {
  private epoch = 0;
  private entries: IndexedEntry[] = [];
  private byId = new Map<string, IndexedEntry>();

  clear(): void {
    this.epoch++;
    this.entries = [];
    this.byId.clear();
  }

  /** Replaces or merges searchable individuals into the local index. */
  upsert(candidates: readonly SearchCandidate[]): void {
    for (const candidate of candidates) {
      const foldedName = foldDiacritics(candidate.name);
      const foldedId = foldDiacritics(candidate.id);
      const tokens = foldedName.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
      const years: string[] = [];
      if (candidate.birthYear !== undefined) years.push(String(candidate.birthYear));
      if (candidate.deathYear !== undefined) years.push(String(candidate.deathYear));

      const entry: IndexedEntry = {
        candidate: { ...candidate, source: 'local' },
        foldedName,
        foldedId,
        tokens,
        years,
      };
      this.byId.set(candidate.id, entry);
    }
    this.entries = Array.from(this.byId.values());
  }

  async indexFromDataSource(dataSource: DataSource): Promise<void> {
    this.clear();
    if (dataSource.getSearchablePeople) {
      const epoch = this.epoch;
      const list = await dataSource.getSearchablePeople();
      if (epoch !== this.epoch) return;
      this.upsert(list);
    }
  }

  /** Synchronous instant local search (< 50 ms even for 50k individuals). */
  searchLocal(rawQuery: string, limit = 25): SearchCandidate[] {
    if (limit <= 0) return [];
    const q = foldDiacritics(rawQuery.trim());
    if (!q) {
      return this.entries.slice(0, limit).map((e) => e.candidate);
    }

    const queryTokens = q.split(/\s+/).filter(Boolean);
    const scored: Array<{ score: number; candidate: SearchCandidate }> = [];

    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i]!;
      let score = 0;

      if (entry.foldedId === q) {
        score = 1000;
      } else if (entry.foldedId.startsWith(q)) {
        score = 800;
      } else {
        let allMatched = true;
        let tokenScore = 0;
        for (const qt of queryTokens) {
          if (/^\d{4}$/.test(qt)) {
            if (entry.years.includes(qt)) {
              tokenScore += 200;
              continue;
            }
          }
          if (entry.foldedId === qt) {
            tokenScore += 300;
            continue;
          }
          const prefixIdx = entry.tokens.findIndex((t) => t.startsWith(qt));
          if (prefixIdx !== -1) {
            tokenScore += prefixIdx === 0 ? 150 : 120;
          } else if (entry.foldedName.includes(qt)) {
            tokenScore += 60;
          } else {
            allMatched = false;
            break;
          }
        }
        if (allMatched && tokenScore > 0) {
          score = tokenScore;
        }
      }

      if (score > 0) {
        scored.push({ score, candidate: entry.candidate });
      }
    }

    scored.sort((a, b) => b.score - a.score || a.candidate.name.localeCompare(b.candidate.name));
    return scored.slice(0, limit).map((s) => s.candidate);
  }

  /**
   * Executes instant local search plus optional remote search, merging and
   * deduplicating by person ID (local matches take precedence for ordering).
   */
  searchHybrid(
    rawQuery: string,
    dataSource: DataSource,
    options?: { limit?: number; signal?: AbortSignal },
  ): HybridSearchResult {
    const limit = Math.max(0, Math.floor(options?.limit ?? 25));
    const local = this.searchLocal(rawQuery, limit);

    if (!dataSource.searchRemote || rawQuery.trim().length < 2) {
      return { local };
    }

    const remotePromise = dataSource
      .searchRemote(rawQuery.trim(), { signal: options?.signal })
      .then((remoteHits) => {
        const seen = new Set(local.map((c) => c.id));
        const merged = [...local];
        for (const hit of remoteHits) {
          if (merged.length >= limit) break;
          if (!seen.has(hit.id)) {
            seen.add(hit.id);
            merged.push({ ...hit, source: 'remote' });
          }
        }
        return merged;
      });

    return { local, remotePromise };
  }

  get size(): number {
    return this.entries.length;
  }
}
