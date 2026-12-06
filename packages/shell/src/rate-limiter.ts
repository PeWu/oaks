/**
 * Token-bucket + concurrency rate limiter and normalized LRU query cache.
 */

export interface RateLimiterOptions {
  /** Maximum concurrent in-flight tasks. Default 4. */
  maxConcurrent?: number;
  /** Maximum requests per intervalMs. Default 20. */
  maxPerInterval?: number;
  /** Token refill interval in ms. Default 1000. */
  intervalMs?: number;
}

/** Token-bucket and concurrency-bounded task scheduler supporting `AbortSignal` cancellation. */
export class RateLimiter {
  private readonly maxConcurrent: number;
  private readonly maxPerInterval: number;
  private readonly intervalMs: number;
  private active = 0;
  private tokens: number;
  private lastRefill: number;
  private readonly queue: Array<{
    run: () => void;
    reject: (err: unknown) => void;
    signal?: AbortSignal;
    onAbort?: () => void;
  }> = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(options?: RateLimiterOptions) {
    this.maxConcurrent = Math.max(1, options?.maxConcurrent ?? 4);
    this.maxPerInterval = Math.max(1, options?.maxPerInterval ?? 20);
    this.intervalMs = Math.max(50, options?.intervalMs ?? 1000);
    this.tokens = this.maxPerInterval;
    this.lastRefill = Date.now();
  }

  private refill() {
    const now = Date.now();
    const elapsed = now - this.lastRefill;
    if (elapsed >= this.intervalMs) {
      const periods = Math.floor(elapsed / this.intervalMs);
      this.tokens = Math.min(this.maxPerInterval, this.tokens + periods * this.maxPerInterval);
      this.lastRefill += periods * this.intervalMs;
    }
  }

  private pump() {
    this.refill();
    while (this.queue.length > 0 && this.active < this.maxConcurrent && this.tokens > 0) {
      const item = this.queue.shift()!;
      if (item.signal && item.onAbort) {
        item.signal.removeEventListener('abort', item.onAbort);
      }
      if (item.signal?.aborted) {
        item.reject(new DOMException('Aborted', 'AbortError'));
        continue;
      }
      this.active++;
      this.tokens--;
      item.run();
    }

    if (this.queue.length > 0 && this.tokens === 0 && !this.timer) {
      const delay = Math.max(10, this.intervalMs - (Date.now() - this.lastRefill));
      this.timer = setTimeout(() => {
        this.timer = null;
        this.pump();
      }, delay);
    }
  }

  schedule<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) {
      return Promise.reject(new DOMException('Aborted', 'AbortError'));
    }
    return new Promise<T>((resolve, reject) => {
      const entry = {
        run: () => {
          Promise.resolve()
            .then(fn)
            .then(
              (val) => {
                this.active--;
                this.pump();
                resolve(val);
              },
              (err) => {
                this.active--;
                this.pump();
                reject(err);
              },
            );
        },
        reject,
        signal,
        onAbort: undefined as (() => void) | undefined,
      };
      if (signal) {
        const onAbort = () => {
          const idx = this.queue.indexOf(entry);
          if (idx !== -1) {
            this.queue.splice(idx, 1);
            reject(new DOMException('Aborted', 'AbortError'));
          }
        };
        entry.onAbort = onAbort;
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.queue.push(entry);
      this.pump();
    });
  }

  dispose(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    for (const item of this.queue.splice(0)) {
      if (item.signal && item.onAbort) {
        item.signal.removeEventListener('abort', item.onAbort);
      }
      item.reject(new DOMException('Disposed', 'AbortError'));
    }
  }
}

/**
 * Simple bounded LRU cache keyed by normalized JSON query strings.
 */
export class QueryCache<V = unknown> {
  private readonly map = new Map<string, V>();
  private readonly maxEntries: number;

  constructor(maxEntries = 200) {
    this.maxEntries = Math.max(1, maxEntries);
  }

  static normalizeKey(method: string, params: unknown): string {
    return `${method}:${stableStringify(params)}`;
  }

  get(key: string): V | undefined {
    const val = this.map.get(key);
    if (val === undefined) return undefined;
    // Refresh LRU position
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  set(key: string, value: V): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(key, value);
  }

  clear(): void {
    this.map.clear();
  }

  get size(): number {
    return this.map.size;
  }
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(',')}}`;
}
