const DB_NAME = "hd-collab-notes-cache"
const DB_VERSION = 1
const STORE_NAME = "docs"
const MAX_CACHED_DOCS = 120

export interface CachedDocRecord {
  docPath: string
  snapshotBytes: Uint8Array | null
  snapshotUpdatedAt: number | null
  snapshotRev: string | null
  dirtyUpdate: Uint8Array | null
  lastAccessedAt: number
}

let dbPromise: Promise<IDBDatabase | null> | null = null

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof window === "undefined" || typeof window.indexedDB === "undefined") {
    return Promise.resolve(null)
  }
  if (dbPromise) return dbPromise

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "docPath" })
        }
      }
      req.onsuccess = () => {
        const db = req.result
        db.onclose = () => {
          dbPromise = null
        }
        db.onversionchange = () => {
          db.close()
          dbPromise = null
        }
        resolve(db)
      }
      req.onerror = () => {
        dbPromise = null
        resolve(null)
      }
      req.onblocked = () => {
        resolve(null)
      }
    } catch {
      dbPromise = null
      resolve(null)
    }
  })

  return dbPromise
}

function normalizeBytes(val: unknown): Uint8Array | null {
  if (val instanceof Uint8Array) return val
  if (val instanceof ArrayBuffer) return new Uint8Array(val)
  return null
}

function createEmptyRecord(docPath: string): CachedDocRecord {
  return {
    docPath,
    snapshotBytes: null,
    snapshotUpdatedAt: null,
    snapshotRev: null,
    dirtyUpdate: null,
    lastAccessedAt: Date.now(),
  }
}

async function pruneIfNeeded(db: IDBDatabase): Promise<void> {
  try {
    const tx = db.transaction(STORE_NAME, "readwrite")
    const store = tx.objectStore(STORE_NAME)
    const allReq = store.getAll()
    await new Promise<void>((resolve) => {
      allReq.onsuccess = () => {
        const rows = (allReq.result as CachedDocRecord[]) || []
        if (rows.length <= MAX_CACHED_DOCS) {
          resolve()
          return
        }
        // Never evict records that still carry unsent local edits
        const evictable = rows
          .filter((r) => !normalizeBytes(r.dirtyUpdate))
          .sort((a, b) => Number(a.lastAccessedAt || 0) - Number(b.lastAccessedAt || 0))
        const toRemove = rows.length - MAX_CACHED_DOCS
        for (let i = 0; i < Math.min(toRemove, evictable.length); i++) {
          store.delete(evictable[i].docPath)
        }
        resolve()
      }
      allReq.onerror = () => resolve()
    })
  } catch {
    // Ignore pruning failures
  }
}

export async function loadCachedDoc(docPath: string): Promise<CachedDocRecord | null> {
  const db = await openCacheDb()
  if (!db) return null

  return new Promise<CachedDocRecord | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly")
      const req = tx.objectStore(STORE_NAME).get(docPath)
      req.onsuccess = () => {
        const raw = req.result as Partial<CachedDocRecord> | undefined
        if (!raw || raw.docPath !== docPath) {
          resolve(null)
          return
        }
        resolve({
          docPath,
          snapshotBytes: normalizeBytes(raw.snapshotBytes),
          snapshotUpdatedAt:
            typeof raw.snapshotUpdatedAt === "number" ? raw.snapshotUpdatedAt : null,
          snapshotRev: typeof raw.snapshotRev === "string" ? raw.snapshotRev : null,
          dirtyUpdate: normalizeBytes(raw.dirtyUpdate),
          lastAccessedAt: typeof raw.lastAccessedAt === "number" ? raw.lastAccessedAt : 0,
        })
      }
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

export async function saveCachedDocSnapshot(
  docPath: string,
  snapshotBytes: Uint8Array | null,
  snapshotUpdatedAt: number | null,
  snapshotRev: string | null,
): Promise<void> {
  const db = await openCacheDb()
  if (!db) return

  let insertedNew = false
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite")
      const store = tx.objectStore(STORE_NAME)
      const getReq = store.get(docPath)
      getReq.onsuccess = () => {
        const existing = getReq.result as Partial<CachedDocRecord> | undefined
        insertedNew = !existing
        const next: CachedDocRecord = {
          docPath,
          snapshotBytes,
          snapshotUpdatedAt,
          snapshotRev,
          dirtyUpdate: normalizeBytes(existing?.dirtyUpdate),
          lastAccessedAt: Date.now(),
        }
        store.put(next)
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    } catch {
      resolve()
    }
  })

  if (insertedNew) {
    void pruneIfNeeded(db)
  }
}

export async function saveCachedDirtyUpdate(
  docPath: string,
  dirtyUpdate: Uint8Array | null,
): Promise<void> {
  const db = await openCacheDb()
  if (!db) return

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite")
      const store = tx.objectStore(STORE_NAME)
      const getReq = store.get(docPath)
      getReq.onsuccess = () => {
        const existing =
          (getReq.result as Partial<CachedDocRecord> | undefined) || createEmptyRecord(docPath)
        const nextSnapshot = normalizeBytes(existing.snapshotBytes)
        if (!dirtyUpdate && !nextSnapshot) {
          store.delete(docPath)
          return
        }
        const next: CachedDocRecord = {
          docPath,
          snapshotBytes: nextSnapshot,
          snapshotUpdatedAt:
            typeof existing.snapshotUpdatedAt === "number" ? existing.snapshotUpdatedAt : null,
          snapshotRev: typeof existing.snapshotRev === "string" ? existing.snapshotRev : null,
          dirtyUpdate,
          lastAccessedAt: Date.now(),
        }
        store.put(next)
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    } catch {
      resolve()
    }
  })
}

export async function deleteCachedDoc(docPath: string): Promise<void> {
  const db = await openCacheDb()
  if (!db) return

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite")
      tx.objectStore(STORE_NAME).delete(docPath)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    } catch {
      resolve()
    }
  })
}
