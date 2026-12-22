import type { GetMediaParams, MediaResponse } from '@oaksjs/plugin/types';
import type { DataSource } from './datasource-interface.js';

interface CachedMedia {
  mimeType: string;
  bytes: Uint8Array;
  byteLength: number;
}

/** Configuration options for `MediaProxy`. */
export interface MediaProxyOptions {
  /** Maximum cached media bytes before LRU eviction. Default 32 MB. */
  maxBytes?: number;
}

/**
 * Resolves `getMedia` requests through the active `DataSource`, caches raw bytes
 * in a byte-budgeted LRU cache, optionally resizes raster images via
 * `createImageBitmap` + `OffscreenCanvas` (safe raw fallback for SVG / Node),
 * and returns a fresh transferable `ArrayBuffer`.
 */
export class MediaProxy {
  private readonly cache = new Map<string, CachedMedia>();
  private readonly maxBytes: number;
  private currentBytes = 0;
  private generation = 0;

  constructor(options?: MediaProxyOptions) {
    this.maxBytes = Math.max(1024, options?.maxBytes ?? 32 * 1024 * 1024);
  }

  async resolve(
    dataSource: DataSource,
    params: GetMediaParams,
    signal?: AbortSignal,
  ): Promise<MediaResponse | null> {
    const generation = this.generation;
    const rawKey = JSON.stringify([dataSource.id, params.mediaId]);
    let entry = this.getFromCache(rawKey);
    if (!entry) {
      const asset = await dataSource.getMedia(params.mediaId, { signal });
      if (!asset) return null;
      const bytes = new Uint8Array(asset.data);
      entry = { mimeType: asset.mimeType, bytes, byteLength: bytes.byteLength };
      if (generation === this.generation && !signal?.aborted) this.putInCache(rawKey, entry);
    }

    if (
      (params.maxWidth || params.maxHeight) &&
      entry.mimeType.startsWith('image/') &&
      entry.mimeType !== 'image/svg+xml'
    ) {
      const resized = await tryResizeImage(
        entry.bytes,
        entry.mimeType,
        params.maxWidth,
        params.maxHeight,
      );
      if (resized) {
        return resized;
      }
    }

    // Return an owned ArrayBuffer copy so Transferable detachment never mutates cache.
    const copy = new Uint8Array(entry.bytes.byteLength);
    copy.set(entry.bytes);
    return {
      mimeType: entry.mimeType,
      data: copy.buffer,
    };
  }

  private getFromCache(key: string): CachedMedia | undefined {
    const val = this.cache.get(key);
    if (!val) return undefined;
    this.cache.delete(key);
    this.cache.set(key, val);
    return val;
  }

  private putInCache(key: string, entry: CachedMedia): void {
    if (entry.byteLength > this.maxBytes) {
      return;
    }
    const existing = this.cache.get(key);
    if (existing) {
      this.currentBytes -= existing.byteLength;
      this.cache.delete(key);
    }
    while (this.currentBytes + entry.byteLength > this.maxBytes && this.cache.size > 0) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.cache.get(oldestKey)!;
      this.cache.delete(oldestKey);
      this.currentBytes -= oldest.byteLength;
    }
    this.cache.set(key, entry);
    this.currentBytes += entry.byteLength;
  }

  get cachedBytes(): number {
    return this.currentBytes;
  }

  get entryCount(): number {
    return this.cache.size;
  }

  clear(): void {
    this.generation++;
    this.cache.clear();
    this.currentBytes = 0;
  }
}

async function tryResizeImage(
  bytes: Uint8Array,
  mimeType: string,
  maxWidth?: number,
  maxHeight?: number,
): Promise<MediaResponse | null> {
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined') {
    return null;
  }
  try {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy.buffer], { type: mimeType });
    const bitmap = await createImageBitmap(blob);
    try {
      const scaleW = maxWidth && bitmap.width > maxWidth ? maxWidth / bitmap.width : 1;
      const scaleH = maxHeight && bitmap.height > maxHeight ? maxHeight / bitmap.height : 1;
      const scale = Math.min(scaleW, scaleH);
      if (scale >= 1) {
        return null;
      }
      const targetW = Math.max(1, Math.round(bitmap.width * scale));
      const targetH = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = new OffscreenCanvas(targetW, targetH);
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(bitmap, 0, 0, targetW, targetH);
      const outMime = mimeType === 'image/png' ? 'image/png' : 'image/jpeg';
      const outBlob = await canvas.convertToBlob({ type: outMime, quality: 0.85 });
      return {
        mimeType: outBlob.type || outMime,
        data: await outBlob.arrayBuffer(),
      };
    } finally {
      bitmap.close();
    }
  } catch {
    return null;
  }
}
