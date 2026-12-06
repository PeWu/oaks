import { extractGedcomOrGedzip, GedcomDataSource } from './gedcom-source.js';

const DB_NAME = 'oaks-trees';
const DB_VERSION = 1;
const STORE_TREES = 'trees';

/** Media file entry persisted alongside a tree in IndexedDB by `LocalTreeStore`. */
export interface StoredMediaEntry {
  key: string;
  mimeType: string;
  bytes: ArrayBuffer;
}

/** Summary metadata for a single GEDCOM/GEDZIP tree stored in `LocalTreeStore`. */
export interface StoredTreeMetadata {
  id: string;
  filename: string;
  byteSize: number;
  individualCount: number;
  mediaCount: number;
  updatedAt: number;
}

interface StoredTreeRecord extends StoredTreeMetadata {
  gedcomText: string;
  media: StoredMediaEntry[];
}

/** Aggregate count and byte size of all trees persisted in `LocalTreeStore`. */
export interface StorageUsageSummary {
  treeCount: number;
  totalBytes: number;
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
      if (!db.objectStoreNames.contains(STORE_TREES)) {
        db.createObjectStore(STORE_TREES, { keyPath: 'id' });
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

/**
 * IndexedDB store (`oaks-trees` by default) persisting uploaded `.ged`/`.gdz`
 * payloads, extracted companion media blobs, and summary metadata for instant
 * reload and browser Back/Forward restoration.
 */
export class LocalTreeStore {
  private readonly dbName: string;

  constructor(dbName = DB_NAME) {
    this.dbName = dbName;
  }

  async saveFile(
    filename: string,
    payload: ArrayBuffer | Uint8Array | string,
    customId?: string,
  ): Promise<{ metadata: StoredTreeMetadata; dataSource: GedcomDataSource }> {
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

    const media: StoredMediaEntry[] = [];
    let byteSize = new TextEncoder().encode(extracted.gedcomText).byteLength;
    for (const [key, entry] of extracted.mediaFiles.entries()) {
      const copy = new Uint8Array(entry.bytes.byteLength);
      copy.set(entry.bytes);
      byteSize += copy.byteLength;
      media.push({ key, mimeType: entry.mimeType, bytes: copy.buffer });
    }

    const record: StoredTreeRecord = {
      id,
      filename,
      byteSize,
      individualCount: dataSource.individualCount,
      mediaCount: media.length,
      updatedAt: Date.now(),
      gedcomText: extracted.gedcomText,
      media,
    };

    const db = await openDb(this.dbName);
    try {
      const tx = db.transaction(STORE_TREES, 'readwrite');
      tx.objectStore(STORE_TREES).put(record);
      await txDone(tx);
    } finally {
      db.close();
    }

    const { gedcomText: _g, media: _m, ...metadata } = record;
    return { metadata, dataSource };
  }

  async loadTree(
    id: string,
  ): Promise<{ metadata: StoredTreeMetadata; dataSource: GedcomDataSource } | null> {
    const db = await openDb(this.dbName);
    try {
      const tx = db.transaction(STORE_TREES, 'readonly');
      const rec = await idbRequest<StoredTreeRecord | undefined>(
        tx.objectStore(STORE_TREES).get(id),
      );
      if (!rec) return null;

      const mediaFiles = new Map<string, { mimeType: string; bytes: Uint8Array }>();
      for (const entry of rec.media) {
        mediaFiles.set(entry.key, {
          mimeType: entry.mimeType,
          bytes: new Uint8Array(entry.bytes),
        });
      }
      const dataSource = new GedcomDataSource({
        id: rec.id,
        label: rec.filename,
        gedcomText: rec.gedcomText,
        mediaFiles,
      });
      const { gedcomText: _g, media: _m, ...metadata } = rec;
      return { metadata, dataSource };
    } finally {
      db.close();
    }
  }

  async listStoredTrees(): Promise<StoredTreeMetadata[]> {
    const db = await openDb(this.dbName);
    try {
      const tx = db.transaction(STORE_TREES, 'readonly');
      const all = await idbRequest<StoredTreeRecord[]>(tx.objectStore(STORE_TREES).getAll());
      return all
        .map(({ gedcomText: _g, media: _m, ...meta }) => meta)
        .sort((a, b) => b.updatedAt - a.updatedAt);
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
      const tx = db.transaction(STORE_TREES, 'readwrite');
      tx.objectStore(STORE_TREES).delete(id);
      await txDone(tx);
    } finally {
      db.close();
    }
  }

  async clearAll(): Promise<void> {
    const db = await openDb(this.dbName);
    try {
      const tx = db.transaction(STORE_TREES, 'readwrite');
      tx.objectStore(STORE_TREES).clear();
      await txDone(tx);
    } finally {
      db.close();
    }
  }
}
