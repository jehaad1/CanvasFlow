import type { StorageAdapter } from '../core/index'

/** `localStorage`, or `undefined` where the browser refuses it (sandboxed frames, blocked cookies: even reading the property throws). */
export function safeLocalStorage(): Storage | undefined {
  try {
    return globalThis.localStorage ?? undefined
  } catch {
    return undefined
  }
}

/** localStorage adapter (sync, ~5 MB). Good for session state and small boards. */
export function localStorageAdapter(storage: Storage = safeLocalStorage() as Storage): StorageAdapter {
  return {
    get: (k) => storage.getItem(k),
    set: (k, v) => storage.setItem(k, v),
    remove: (k) => storage.removeItem(k),
    setSync: (k, v) => storage.setItem(k, v),
    // The storage event only fires in other tabs, so a tab never hears its own writes.
    subscribe(k, cb) {
      if (typeof addEventListener !== 'function') return () => {}
      const on = (e: StorageEvent) => {
        if (e.storageArea === storage && e.key === k) cb()
      }
      addEventListener('storage', on)
      return () => removeEventListener('storage', on)
    },
  }
}

/**
 * IndexedDB adapter (async, large quota). Synchronous unload saves fall back to localStorage under
 * a pending key and are promoted on the next load, so nothing typed before closing is lost.
 */
export function indexedDBAdapter(dbName = 'canvasflow', storeName = 'documents'): StorageAdapter {
  let dbp: Promise<IDBDatabase> | null = null
  const db = () =>
    (dbp ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbName, 1)
      req.onupgradeneeded = () => req.result.createObjectStore(storeName)
      req.onsuccess = () => {
        // Another tab upgrading the database must not be blocked by this one.
        req.result.onversionchange = () => {
          req.result.close()
          dbp = null
        }
        resolve(req.result)
      }
      req.onerror = () => reject(req.error)
    }).catch((err) => {
      dbp = null // allow a retry (private mode, a transient failure) instead of caching the failure forever
      throw err
    }))
  const tx = async <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const open = db()
    const d = await open
    let t: IDBTransaction
    try {
      t = d.transaction(storeName, mode)
    } catch (e) {
      if ((e as Error | null)?.name !== 'InvalidStateError') throw e
      // The browser closed the connection (site data cleared, iOS dropping it in the background): open a new one, or every save
      // until the next reload would fail.
      if (dbp === open) dbp = null
      t = (await db()).transaction(storeName, mode)
    }
    return new Promise((resolve, reject) => {
      const req = fn(t.objectStore(storeName))
      t.oncomplete = () => resolve(req.result)
      t.onerror = () => reject(t.error)
      t.onabort = () => reject(t.error ?? new Error('Transaction aborted'))
    })
  }
  const pendingKey = (k: string) => `${k}:pending`
  // The crash-recovery copy is `{at, text}` (older versions stored the bare text, which reads as time 0).
  const readPending = (k: string): { at: number; text: string } | null => {
    const raw = localStorage.getItem(pendingKey(k))
    if (raw === null) return null
    try {
      const o = JSON.parse(raw) as { at?: unknown; text?: unknown } | null
      if (o && typeof o === 'object' && typeof o.text === 'string') return { at: typeof o.at === 'number' ? o.at : 0, text: o.text }
    } catch {
      // A bare document text.
    }
    return { at: 0, text: raw }
  }
  // A save that started after the recovery copy was written supersedes it, or the next `get` in any tab would write older
  // text back. A copy written while the save was in flight (a newer edit) stays.
  const clearPending = (k: string, startedAt: number) => {
    try {
      const p = readPending(k)
      if (p && p.at <= startedAt) localStorage.removeItem(pendingKey(k))
    } catch {
      // localStorage unavailable: nothing to clear.
    }
  }
  // Tabs tell each other about writes (IndexedDB has no change events of its own).
  const channelName = `canvasflow-idb:${dbName}/${storeName}`
  let outbox: BroadcastChannel | null = null
  // Another channel object in this same tab also receives our posts: tag them so we skip our own.
  const self = Math.random().toString(36).slice(2)
  const announce = (k: string) => {
    try {
      if (typeof BroadcastChannel === 'undefined') return
      ;(outbox ??= new BroadcastChannel(channelName)).postMessage({ key: k, from: self })
    } catch {
      // No channel (old browser, opaque origin): tabs fall back to last write wins.
    }
  }
  return {
    async get(k) {
      try {
        const found = readPending(k)
        const pending = found?.text
        if (pending) {
          await tx('readwrite', (s) => s.put(pending, k))
          clearPending(k, found!.at)
          // Other tabs hold the text this write replaced.
          announce(k)
          return pending
        }
      } catch {
        // localStorage unavailable: fine.
      }
      const v = await tx<unknown>('readonly', (s) => s.get(k))
      // Older versions stored objects; normalize to JSON text.
      return v == null ? null : typeof v === 'string' ? v : JSON.stringify(v)
    },
    async set(k, v) {
      const startedAt = Date.now()
      await tx('readwrite', (s) => s.put(v, k))
      clearPending(k, startedAt)
      announce(k)
    },
    async remove(k) {
      const startedAt = Date.now()
      await tx('readwrite', (s) => s.delete(k))
      clearPending(k, startedAt)
      announce(k)
    },
    subscribe(k, cb) {
      if (typeof BroadcastChannel === 'undefined') return () => {}
      let ch: BroadcastChannel
      try {
        ch = new BroadcastChannel(channelName)
      } catch {
        return () => {}
      }
      ch.onmessage = (e: MessageEvent) => {
        const d = e.data as { key?: unknown; from?: unknown } | null
        if (d?.key === k && d.from !== self) cb()
      }
      return () => ch.close()
    },
    setSync(k, v) {
      try {
        localStorage.setItem(pendingKey(k), JSON.stringify({ at: Date.now(), text: v }))
      } catch {
        // Quota: the async save is still in flight.
      }
    },
  }
}
