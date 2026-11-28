// Shared Runtime Utilities: LRU Cache (with GPU canvas release), Undo Asset Deduplication & Debug Logger

export interface LruCache<K, V> {
  readonly size: number;
  has(key: K): boolean;
  get(key: K): V | undefined;
  set(key: K, val: V): this;
  delete(key: K): boolean;
  purgeByPrefix(prefix: string): void;
  clear(): void;
}

export interface UndoAssetStore {
  serializePages<T>(pages: T): string;
  deserializePages<T>(jsonStr: string): T;
  clear(): void;
}

export function releaseCanvas(cv: { width?: number; height?: number } | null | undefined): void {
  if (cv && typeof cv.width === "number" && typeof cv.height === "number") {
    cv.width = 0;
    cv.height = 0;
  }
}

export function createLruCache<K, V>(
  maxSize = 64,
  onEvict?: (val: V, key: K) => void
): LruCache<K, V> {
  const map = new Map<K, V>();
  const limit = Math.max(1, maxSize);

  return {
    get size() {
      return map.size;
    },
    has(key: K) {
      return map.has(key);
    },
    get(key: K) {
      if (!map.has(key)) return undefined;
      const val = map.get(key)!;
      map.delete(key);
      map.set(key, val);
      return val;
    },
    set(key: K, val: V) {
      if (map.has(key)) {
        const prev = map.get(key)!;
        map.delete(key);
        if (prev !== val && onEvict) onEvict(prev, key);
      } else if (map.size >= limit) {
        const oldestKey = map.keys().next().value as K;
        const oldestVal = map.get(oldestKey)!;
        map.delete(oldestKey);
        if (onEvict) onEvict(oldestVal, oldestKey);
      }
      map.set(key, val);
      return this;
    },
    delete(key: K) {
      if (!map.has(key)) return false;
      const val = map.get(key)!;
      map.delete(key);
      if (onEvict) onEvict(val, key);
      return true;
    },
    purgeByPrefix(prefix: string) {
      for (const key of Array.from(map.keys())) {
        if (String(key).startsWith(prefix)) {
          this.delete(key);
        }
      }
    },
    clear() {
      if (onEvict) {
        for (const [k, v] of map.entries()) onEvict(v, k);
      }
      map.clear();
    }
  };
}

export function createUndoAssetStore(): UndoAssetStore {
  const idToData = new Map<string, string>();
  const dataToId = new Map<string, string>();
  let seq = 1;

  function intern(dataUrl: string): string {
    if (!dataUrl || typeof dataUrl !== "string" || dataUrl.length < 256) return dataUrl;
    let id = dataToId.get(dataUrl);
    if (!id) {
      id = `__imgAsset_${seq++}`;
      dataToId.set(dataUrl, id);
      idToData.set(id, dataUrl);
    }
    return id;
  }

  return {
    serializePages<T>(pages: T): string {
      return JSON.stringify(pages, (key, value) => {
        if (key === "dataUrl" && typeof value === "string" && value.length >= 256) {
          return intern(value);
        }
        return value;
      });
    },
    deserializePages<T>(jsonStr: string): T {
      return JSON.parse(jsonStr, (key, value) => {
        if (key === "dataUrl" && typeof value === "string" && value.startsWith("__imgAsset_")) {
          return idToData.get(value) || value;
        }
        return value;
      }) as T;
    },
    clear() {
      idToData.clear();
      dataToId.clear();
      seq = 1;
    }
  };
}

export function debugLog(scope: string, err: unknown): void {
  try {
    const enabled =
      Boolean((globalThis as Record<string, unknown>).SHIBA_DEBUG) ||
      (typeof localStorage !== "undefined" && localStorage.getItem("shibapdf_debug") === "1");
    if (enabled) {
      console.debug(`[ShibaPDF:${scope}]`, err);
    }
  } catch {
    // Ignore storage access errors in restricted environments
  }
}

export const ShibaRuntime = {
  releaseCanvas,
  createLruCache,
  createUndoAssetStore,
  debugLog
};
