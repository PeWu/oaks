import type {
  DataFormat,
  FormatPayload,
  GetAncestorsParams,
  GetDescendantsParams,
  GetPeopleParams,
  SourceInfo,
  SubgraphResponse,
} from '@oaksjs/plugin/types';

/** Optional per-query controls (such as cancellation) passed to `DataSource` methods. */
export interface DataSourceQueryOptions {
  signal?: AbortSignal;
}

/** Raw binary media asset returned by `DataSource.getMedia`. */
export interface MediaAsset {
  mimeType: string;
  data: ArrayBuffer;
  usedCorsProxy?: boolean;
}

/** Person search match returned by local indexing or `DataSource.searchRemote`. */
export interface SearchCandidate {
  id: string;
  name: string;
  birthYear?: number;
  deathYear?: number;
  birthPlace?: string;
  source: 'local' | 'remote';
}

/**
 * Abstract genealogy DataSource contract implemented by `@oaksjs/datasource`
 * adapters and custom third-party embedders.
 */
export interface DataSource<F extends DataFormat = DataFormat> {
  readonly id: string;
  readonly label: string;
  readonly nativeFormat: F;
  readonly isEager: boolean;
  /** Opt in only when eager getAll returns the same full graph for every root. */
  readonly getAllScope?: 'root' | 'dataset';

  getSourceInfo(): SourceInfo;
  getDefaultRootPersonId(): Promise<string | null>;

  getPeople(
    params: GetPeopleParams,
    options?: DataSourceQueryOptions,
  ): Promise<SubgraphResponse<FormatPayload<F>>>;

  getAncestors(
    params: GetAncestorsParams,
    options?: DataSourceQueryOptions,
  ): Promise<SubgraphResponse<FormatPayload<F>>>;

  getDescendants(
    params: GetDescendantsParams,
    options?: DataSourceQueryOptions,
  ): Promise<SubgraphResponse<FormatPayload<F>>>;

  getAll(
    options?: DataSourceQueryOptions & { rootPersonId?: string },
  ): Promise<SubgraphResponse<FormatPayload<F>>>;

  getMedia(mediaId: string, options?: DataSourceQueryOptions): Promise<MediaAsset | null>;

  /** Canonical external profile URL for a person (e.g., WikiTree profile page). */
  getPersonUrl(personId: string): Promise<string | null> | string | null;

  /** Additional external `WWW` links stored on a person's record. */
  getPersonWebLinks(personId: string): Promise<string[]> | string[];

  /** Optional local searchable snapshot (all loaded/cached people). */
  getSearchablePeople?(): Promise<SearchCandidate[]> | SearchCandidate[];

  /** Optional remote person search (e.g. WikiTree `action=searchPerson`). */
  searchRemote?(query: string, options?: DataSourceQueryOptions): Promise<SearchCandidate[]>;

  dispose(): void;
}
