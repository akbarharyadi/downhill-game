/**
 * The download store: game asset files kept in Cache Storage by URL + content hash (`assets/x.ktx2?v=<hash>`).
 * The hashes come from the manifests (`files`, written by tools/assets/hash.mjs). A file is downloaded only when
 * its URL with this hash is not stored yet. GitHub Pages sends short HTTP cache lifetimes, so the HTTP cache alone
 * does not keep 100 MB. The page writes the entries; the service worker (public sw template in vite.config.ts)
 * reads the same cache. Without Cache Storage (private mode, old browser, plain http) `openStore()` gives null
 * and the loader works as before.
 */

export const ASSET_CACHE = 'downhill-assets-v1';
const BYTES_HEADER = 'x-dh-bytes';

/** The cache is off in `vite dev` (files change without a new hash) and with `?nocache=1`. */
export function storeWanted(): boolean {
  if (!import.meta.env.PROD) return false;
  if (typeof caches === 'undefined') return false;
  return new URLSearchParams(location.search).get('nocache') !== '1';
}

/** The absolute URL of a path under assets/ (the cache key when a hash is given). */
export function assetHref(path: string, hash?: string): string {
  const base = `${import.meta.env.BASE_URL}assets/`;
  return new URL(base + path + (hash ? `?v=${hash}` : ''), location.href).href;
}

export class AssetStore {
  constructor(private cache: Cache) {}

  static async open(): Promise<AssetStore | null> {
    if (!storeWanted()) return null;
    try {
      return new AssetStore(await caches.open(ASSET_CACHE));
    } catch {
      return null; // Firefox private mode and similar
    }
  }

  async has(key: string): Promise<boolean> {
    try {
      return !!(await this.cache.match(key));
    } catch {
      return false;
    }
  }

  async get(key: string): Promise<ArrayBuffer | null> {
    try {
      const res = await this.cache.match(key);
      return res ? await res.arrayBuffer() : null;
    } catch {
      return null;
    }
  }

  /** Store a file. Resolves false when the browser refuses (quota); the game still runs from memory. */
  async put(key: string, buf: ArrayBuffer, type = 'application/octet-stream'): Promise<boolean> {
    try {
      await this.cache.put(key, new Response(buf, { headers: { 'content-type': type, [BYTES_HEADER]: String(buf.byteLength) } }));
      return true;
    } catch {
      return false;
    }
  }

  /** Delete one entry (a file that failed the check or the decoder). */
  async delete(key: string): Promise<void> {
    try {
      await this.cache.delete(key);
    } catch {
      /* ignore */
    }
  }

  /** Delete every entry whose URL is not in `keep` (a file with an old hash, a file that left the manifest). */
  async prune(keep: Set<string>): Promise<number> {
    let n = 0;
    try {
      for (const req of await this.cache.keys()) {
        if (!keep.has(req.url) && (await this.cache.delete(req))) n++;
      }
    } catch {
      /* ignore */
    }
    return n;
  }

  async usage(): Promise<{ files: number; bytes: number }> {
    let files = 0;
    let bytes = 0;
    try {
      for (const req of await this.cache.keys()) {
        const res = await this.cache.match(req);
        files++;
        bytes += Number(res?.headers.get(BYTES_HEADER)) || 0;
      }
    } catch {
      /* ignore */
    }
    return { files, bytes };
  }
}

/** Delete the downloaded files. Works without the page holding a store. */
export async function clearAssetStore(): Promise<void> {
  if (typeof caches === 'undefined') return;
  await caches.delete(ASSET_CACHE);
}

export async function storageUsage(): Promise<{ files: number; bytes: number; persisted: boolean | null; quota: number | null } | null> {
  if (typeof caches === 'undefined') return null;
  try {
    if (!(await caches.has(ASSET_CACHE))) return { files: 0, bytes: 0, persisted: await persisted(), quota: await quota() };
    const store = new AssetStore(await caches.open(ASSET_CACHE));
    const u = await store.usage();
    return { ...u, persisted: await persisted(), quota: await quota() };
  } catch {
    return null;
  }
}

async function persisted(): Promise<boolean | null> {
  try {
    return (await navigator.storage?.persisted?.()) ?? null;
  } catch {
    return null;
  }
}

async function quota(): Promise<number | null> {
  try {
    return (await navigator.storage?.estimate?.())?.quota ?? null;
  } catch {
    return null;
  }
}

/** Ask the browser not to evict the stored files. Called once after the first full download. */
export async function requestPersistence(): Promise<boolean | null> {
  try {
    if (!navigator.storage?.persist) return null;
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch {
    return null;
  }
}
