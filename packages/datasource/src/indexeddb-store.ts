import { extractGedcomOrGedzip, GedcomDataSource } from './gedcom-source.js';

const DB_NAME = 'oaks-trees';
const DB_VERSION = 2;
const LEGACY_STORE_TREES = 'trees';
const STORE_META = 'trees_meta';
const STORE_PAYLOAD = 'trees_payload';

/** Media file entry persisted alongside a tree by a `TreeStore`. */
export interface StoredMediaEntry {
  key: string;
  mimeType: string;
  bytes: ArrayBuffer;
}

/** Summary metadata for a single GEDCOM/GEDZIP tree stored in a `TreeStore`. */
export interface StoredTreeMetadata {
  id: string;
  filename: string;
  byteSize: number;
  individualCount: number;
  mediaCount: number;
  updatedAt: number;
}

interface StoredTreePayload {
  id: string;
  gedcomText: string;
  media: StoredMediaEntry[];
}

interface LegacyStoredTreeRecord extends StoredTreeMetadata {
  gedcomText: string;
  media: StoredMediaEntry[];
}

/** Aggregate count and byte size of all trees persisted in a `TreeStore`. */
export interface StorageUsageSummary {
  treeCount: number;
  totalBytes: number;
}

/** Common persistence interface implemented by `LocalTreeStore` (IndexedDB) and `MemoryTreeStore`. */
export interface TreeStore {
  saveFile(
    filename: string,
    payload: ArrayBuffer | Uint8Array | string,
    customId?: string,
  ): Promise<{ metadata: StoredTreeMetadata; dataSource: GedcomDataSource }>;
  loadTree(
    id: string,
  ): Promise<{ metadata: StoredTreeMetadata; dataSource: GedcomDataSource } | null>;
  listStoredTrees(): Promise<StoredTreeMetadata[]>;
  getStorageUsage(): Promise<StorageUsageSummary>;
  deleteTree(id: string): Promise<void>;
  clearAll(): Promise<void>;
}

function openDb(dbName = DB_NAME): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available in this environment'));
      return;
    }
    const req = indexedDB.open(dbName, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      const tx = req.transaction!;
      const metaStore = db.objectStoreNames.contains(STORE_META)
        ? tx.objectStore(STORE_META)
        : db.createObjectStore(STORE_META, { keyPath: 'id' });
      const payloadStore = db.objectStoreNames.contains(STORE_PAYLOAD)
        ? tx.objectStore(STORE_PAYLOAD)
        : db.createObjectStore(STORE_PAYLOAD, { keyPath: 'id' });

      // Migrate v1 combined `trees` store into split `trees_meta` + `trees_payload`
      if (db.objectStoreNames.contains(LEGACY_STORE_TREES)) {
        const legacyStore = tx.objectStore(LEGACY_STORE_TREES);
        const getAllReq = legacyStore.getAll() as IDBRequest<LegacyStoredTreeRecord[]>;
        getAllReq.onsuccess = () => {
          for (const rec of getAllReq.result ?? []) {
            const { gedcomText, media, ...metadata } = rec;
            metaStore.put(metadata);
            payloadStore.put({ id: rec.id, gedcomText, media });
          }
          db.deleteObjectStore(LEGACY_STORE_TREES);
        };
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
  });
}

function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

function prepareTreeRecords(
  filename: string,
  payload: ArrayBuffer | Uint8Array | string,
  customId?: string,
): {
  metadata: StoredTreeMetadata;
  treePayload: StoredTreePayload;
  dataSource: GedcomDataSource;
} {
  const extracted = extractGedcomOrGedzip(payload);
  const id =
    customId ?? `local_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

  // Validate & count individuals via GedcomDataSource
  const dataSource = new GedcomDataSource({
    id,
    label: filename,
    gedcomText: extracted.gedcomText,
    mediaFiles: extracted.mediaFiles,
  });

  // Never overwrite a previous good snapshot with a rejected empty import.
  // Both backing stores prepare their records before opening the write transaction.
  if (customId !== undefined && dataSource.individualCount === 0) {
    dataSource.dispose();
    throw Object.assign(new Error('Cannot replace a stored tree with an empty dataset'), {
      code: 'NO_INDIVIDUALS',
    });
  }

  const media: StoredMediaEntry[] = [];
  let byteSize = new TextEncoder().encode(extracted.gedcomText).byteLength;
  for (const [key, entry] of extracted.mediaFiles.entries()) {
    const copy = new Uint8Array(entry.bytes.byteLength);
    copy.set(entry.bytes);
    byteSize += copy.byteLength;
    media.push({ key, mimeType: entry.mimeType, bytes: copy.buffer });
  }

  const metadata: StoredTreeMetadata = {
    id,
    filename,
    byteSize,
    individualCount: dataSource.individualCount,
    mediaCount: media.length,
    updatedAt: Date.now(),
  };

  return {
    metadata,
    treePayload: { id, gedcomText: extracted.gedcomText, media },
    dataSource,
  };
}

function hydrateDataSource(
  metadata: StoredTreeMetadata,
  treePayload: StoredTreePayload,
): GedcomDataSource {
  const mediaFiles = new Map<string, { mimeType: string; bytes: Uint8Array }>();
  for (const entry of treePayload.media) {
    mediaFiles.set(entry.key, {
      mimeType: entry.mimeType,
      bytes: new Uint8Array(entry.bytes),
    });
  }
  return new GedcomDataSource({
    id: metadata.id,
    label: metadata.filename,
    gedcomText: treePayload.gedcomText,
    mediaFiles,
  });
}

/**
 * IndexedDB store (`oaks-trees` by default) persisting uploaded `.ged`/`.gdz`
 * payloads and companion media blobs in `trees_payload` separately from summary
 * metadata in `trees_meta`, so listing trees and computing storage usage never
 * load media blobs into RAM.
 */
export class LocalTreeStore implements TreeStore {
  private readonly dbName: string;

  constructor(dbName = DB_NAME) {
    this.dbName = dbName;
  }

  async saveFile(
    filename: string,
    payload: ArrayBuffer | Uint8Array | string,
    customId?: string,
  ): Promise<{ metadata: StoredTreeMetadata; dataSource: GedcomDataSource }> {
    const { metadata, treePayload, dataSource } = prepareTreeRecords(filename, payload, customId);

    const db = await openDb(this.dbName);
    try {
      const tx = db.transaction([STORE_META, STORE_PAYLOAD], 'readwrite');
      tx.objectStore(STORE_META).put(metadata);
      tx.objectStore(STORE_PAYLOAD).put(treePayload);
      await txDone(tx);
    } finally {
      db.close();
    }

    return { metadata, dataSource };
  }

  async loadTree(
    id: string,
  ): Promise<{ metadata: StoredTreeMetadata; dataSource: GedcomDataSource } | null> {
    const db = await openDb(this.dbName);
    try {
      const tx = db.transaction([STORE_META, STORE_PAYLOAD], 'readonly');
      const [metadata, treePayload] = await Promise.all([
        idbRequest<StoredTreeMetadata | undefined>(tx.objectStore(STORE_META).get(id)),
        idbRequest<StoredTreePayload | undefined>(tx.objectStore(STORE_PAYLOAD).get(id)),
      ]);
      if (!metadata || !treePayload) return null;

      return { metadata, dataSource: hydrateDataSource(metadata, treePayload) };
    } finally {
      db.close();
    }
  }

  async listStoredTrees(): Promise<StoredTreeMetadata[]> {
    const db = await openDb(this.dbName);
    try {
      const tx = db.transaction(STORE_META, 'readonly');
      const all = await idbRequest<StoredTreeMetadata[]>(tx.objectStore(STORE_META).getAll());
      return all.sort((a, b) => b.updatedAt - a.updatedAt);
    } finally {
      db.close();
    }
  }

  async getStorageUsage(): Promise<StorageUsageSummary> {
    const trees = await this.listStoredTrees();
    return {
      treeCount: trees.length,
      totalBytes: trees.reduce((sum, t) => sum + t.byteSize, 0),
    };
  }

  async deleteTree(id: string): Promise<void> {
    const db = await openDb(this.dbName);
    try {
      const tx = db.transaction([STORE_META, STORE_PAYLOAD], 'readwrite');
      tx.objectStore(STORE_META).delete(id);
      tx.objectStore(STORE_PAYLOAD).delete(id);
      await txDone(tx);
    } finally {
      db.close();
    }
  }

  async clearAll(): Promise<void> {
    const db = await openDb(this.dbName);
    try {
      const tx = db.transaction([STORE_META, STORE_PAYLOAD], 'readwrite');
      tx.objectStore(STORE_META).clear();
      tx.objectStore(STORE_PAYLOAD).clear();
      await txDone(tx);
    } finally {
      db.close();
    }
  }
}

/**
 * In-memory `TreeStore` implementation suitable for tests, SSR, or environments
 * where IndexedDB is unavailable (e.g. restricted private browsing).
 */
export class MemoryTreeStore implements TreeStore {
  private readonly meta = new Map<string, StoredTreeMetadata>();
  private readonly payloads = new Map<string, StoredTreePayload>();

  async saveFile(
    filename: string,
    payload: ArrayBuffer | Uint8Array | string,
    customId?: string,
  ): Promise<{ metadata: StoredTreeMetadata; dataSource: GedcomDataSource }> {
    const { metadata, treePayload, dataSource } = prepareTreeRecords(filename, payload, customId);
    this.meta.set(metadata.id, metadata);
    this.payloads.set(metadata.id, treePayload);
    return { metadata, dataSource };
  }

  async loadTree(
    id: string,
  ): Promise<{ metadata: StoredTreeMetadata; dataSource: GedcomDataSource } | null> {
    const metadata = this.meta.get(id);
    const treePayload = this.payloads.get(id);
    if (!metadata || !treePayload) return null;
    return { metadata, dataSource: hydrateDataSource(metadata, treePayload) };
  }

  async listStoredTrees(): Promise<StoredTreeMetadata[]> {
    return Array.from(this.meta.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async getStorageUsage(): Promise<StorageUsageSummary> {
    const trees = await this.listStoredTrees();
    return {
      treeCount: trees.length,
      totalBytes: trees.reduce((sum, t) => sum + t.byteSize, 0),
    };
  }

  async deleteTree(id: string): Promise<void> {
    this.meta.delete(id);
    this.payloads.delete(id);
  }

  async clearAll(): Promise<void> {
    this.meta.clear();
    this.payloads.clear();
  }
}
