const DB_NAME = "hd-collab-notes-cache"
const DB_VERSION = 1
const STORE_NAME = "docs"
const MAX_CACHED_DOCS = 120
const MAX_MEMORY_DOCS = 30

export interface CachedDocRecord {
  docPath: string
  snapshotBytes: Uint8Array | null
  snapshotUpdatedAt: number | null
  snapshotRev: string | null
  lastUpdateKey: string | null
  dirtyUpdate: Uint8Array | null
  lastAccessedAt: number
}

let dbPromise: Promise<IDBDatabase | null> | null = null
const memoryCache = new Map<string, CachedDocRecord>()

function cloneRecord(rec: CachedDocRecord): CachedDocRecord {
  return { ...rec }
}

function touchMemoryCache(rec: CachedDocRecord): void {
  memoryCache.delete(rec.docPath)
  memoryCache.set(rec.docPath, cloneRecord(rec))
  while (memoryCache.size > MAX_MEMORY_DOCS) {
    const oldestKey = memoryCache.keys().next().value
    if (typeof oldestKey !== "string") break
    memoryCache.delete(oldestKey)
  }
}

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

function normalizeRecord(docPath: string, raw: Partial<CachedDocRecord>): CachedDocRecord {
  return {
    docPath,
    snapshotBytes: normalizeBytes(raw.snapshotBytes),
    snapshotUpdatedAt: typeof raw.snapshotUpdatedAt === "number" ? raw.snapshotUpdatedAt : null,
    snapshotRev: typeof raw.snapshotRev === "string" ? raw.snapshotRev : null,
    lastUpdateKey: typeof raw.lastUpdateKey === "string" ? raw.lastUpdateKey : null,
    dirtyUpdate: normalizeBytes(raw.dirtyUpdate),
    lastAccessedAt: typeof raw.lastAccessedAt === "number" ? raw.lastAccessedAt : 0,
  }
}

function createEmptyRecord(docPath: string): CachedDocRecord {
  return {
    docPath,
    snapshotBytes: null,
    snapshotUpdatedAt: null,
    snapshotRev: null,
    lastUpdateKey: null,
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
          const evictedPath = evictable[i].docPath
          memoryCache.delete(evictedPath)
          store.delete(evictedPath)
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
  const memHit = memoryCache.get(docPath)
  if (memHit) {
    memHit.lastAccessedAt = Date.now()
    touchMemoryCache(memHit)
    return cloneRecord(memHit)
  }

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
        const normalized = normalizeRecord(docPath, raw)
        touchMemoryCache(normalized)
        resolve(cloneRecord(normalized))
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
  lastUpdateKey: string | null = null,
): Promise<void> {
  const existingMem = memoryCache.get(docPath)
  const memNext: CachedDocRecord = {
    docPath,
    snapshotBytes,
    snapshotUpdatedAt,
    snapshotRev,
    lastUpdateKey,
    dirtyUpdate: existingMem?.dirtyUpdate ?? null,
    lastAccessedAt: Date.now(),
  }
  touchMemoryCache(memNext)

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
          lastUpdateKey,
          dirtyUpdate: memNext.dirtyUpdate ?? normalizeBytes(existing?.dirtyUpdate),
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
  const existingMem = memoryCache.get(docPath)
  if (existingMem) {
    if (!dirtyUpdate && !existingMem.snapshotBytes) {
      memoryCache.delete(docPath)
    } else {
      existingMem.dirtyUpdate = dirtyUpdate
      existingMem.lastAccessedAt = Date.now()
      touchMemoryCache(existingMem)
    }
  } else if (dirtyUpdate) {
    const next = createEmptyRecord(docPath)
    next.dirtyUpdate = dirtyUpdate
    touchMemoryCache(next)
  }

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
          lastUpdateKey: typeof existing.lastUpdateKey === "string" ? existing.lastUpdateKey : null,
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
  memoryCache.delete(docPath)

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
