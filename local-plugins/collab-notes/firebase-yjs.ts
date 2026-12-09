import * as Y from "yjs"
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness"
import {
  Database,
  DatabaseReference,
  DataSnapshot,
  Query,
  child,
  increment,
  onChildAdded,
  onChildChanged,
  onChildRemoved,
  onDisconnect,
  onValue,
  orderByKey,
  push,
  query,
  ref,
  remove,
  runTransaction,
  serverTimestamp,
  set,
  startAfter,
  update,
} from "firebase/database"
import {
  CachedDocRecord,
  deleteCachedDoc,
  loadCachedDoc,
  saveCachedDirtyUpdate,
  saveCachedDocSnapshot,
} from "./doc-cache"
import { docPathToStorageKey, getCurrentTrafficMonthKey } from "./notes-config"

export type SyncStatus = "connecting" | "synced" | "saving" | "error"

export interface PeerPresence {
  clientId: number
  name: string
  color: string
  uid?: string
}

export interface FirebaseYjsProviderOptions {
  db: Database
  docPath: string
  ydoc: Y.Doc
  uid: string
  enableAwareness?: boolean
  onStatusChange?: (status: SyncStatus, detail?: string) => void
  onPeersChange?: (peers: PeerPresence[]) => void
  onSynced?: () => void
  onSuperseded?: () => void
  onError?: (err: unknown) => void
}

export interface CacheSyncPlan {
  applyCachedImmediately: boolean
  canUseCachedBase: boolean
  fetchSnapshot: boolean
  updatesStartAfterKey: string | null
}

const FLUSH_DELAY_MS = 350
const COMPACT_THRESHOLD = 100
export const LARGE_UPDATE_COMPACT_BYTES = 512 * 1024
export const LARGE_COMPACT_MIN_KEYS = 15
const STORAGE_REPORT_INTERVAL_MS = 15_000
const TRAFFIC_FLUSH_INTERVAL_MS = 30_000
const TRAFFIC_MIN_BATCH_BYTES = 2048
const AWARENESS_WRITE_THROTTLE_MS = 450
const DIRTY_CACHE_SAVE_DEBOUNCE_MS = 120
const CACHE_PERSIST_DEBOUNCE_MS = 400

/**
 * Determines whether local cache can satisfy the base snapshot and/or incremental updates tail via startAfter().
 */
export function decideCacheSyncPlan(
  cached: Pick<
    CachedDocRecord,
    "snapshotBytes" | "snapshotUpdatedAt" | "snapshotRev" | "lastUpdateKey"
  > | null,
  serverUpdatedAt: number | null,
  serverRev: string | null,
): CacheSyncPlan {
  const hasCachedState = Boolean(cached?.snapshotBytes && cached.snapshotBytes.byteLength > 0)
  const serverHasSnapshotMeta = serverUpdatedAt !== null || serverRev !== null
  const snapshotMetaMatches =
    hasCachedState &&
    cached!.snapshotUpdatedAt === serverUpdatedAt &&
    cached!.snapshotRev === serverRev
  const canUseCachedBase =
    snapshotMetaMatches && (cached!.lastUpdateKey !== null || serverHasSnapshotMeta)

  return {
    applyCachedImmediately: hasCachedState,
    canUseCachedBase,
    fetchSnapshot: !canUseCachedBase && serverHasSnapshotMeta,
    updatesStartAfterKey: canUseCachedBase ? cached!.lastUpdateKey : null,
  }
}

/**
 * Triggers compaction only after enough updates or accumulated payload build up, avoiding per-paste snapshot churn.
 */
export function shouldTriggerCompaction(updateCount: number, accumulatedBytes: number): boolean {
  return (
    updateCount >= COMPACT_THRESHOLD ||
    (updateCount >= LARGE_COMPACT_MIN_KEYS && accumulatedBytes >= LARGE_UPDATE_COMPACT_BYTES)
  )
}

function createSnapshotRev(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = ""
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize)
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary)
}

function base64ToUint8(base64: string): Uint8Array {
  const binary = atob(base64)
  const len = binary.length
  const bytes = new Uint8Array(len)
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

/**
 * Merges a base64-encoded Yjs snapshot and incremental updates map into one compact Yjs state update.
 */
export function mergeSnapshotAndUpdates(
  snapshotB64: string | null | undefined,
  updates: Record<string, unknown> | null | undefined,
): Uint8Array | null {
  const tempDoc = new Y.Doc()
  let applied = false

  try {
    if (typeof snapshotB64 === "string" && snapshotB64.length > 0) {
      try {
        const bytes = base64ToUint8(snapshotB64)
        if (bytes.byteLength > 0) {
          Y.applyUpdate(tempDoc, bytes)
          applied = true
        }
      } catch {
        // Ignore malformed snapshot
      }
    }

    if (updates && typeof updates === "object") {
      for (const val of Object.values(updates)) {
        if (typeof val === "string" && val.length > 0) {
          try {
            const bytes = base64ToUint8(val)
            if (bytes.byteLength > 0) {
              Y.applyUpdate(tempDoc, bytes)
              applied = true
            }
          } catch {
            // Ignore malformed incremental update
          }
        }
      }
    }

    if (!applied) return null
    return Y.encodeStateAsUpdate(tempDoc)
  } finally {
    tempDoc.destroy()
  }
}

export class FirebaseYjsProvider {
  public readonly ydoc: Y.Doc
  public readonly awareness: Awareness
  private readonly docRef: DatabaseReference
  private readonly snapshotRef: DatabaseReference
  private readonly snapshotRevRef: DatabaseReference
  private readonly updatedAtRef: DatabaseReference
  private readonly updatesRef: DatabaseReference
  private readonly presenceRootRef: DatabaseReference
  private readonly localPresenceRef: DatabaseReference
  private readonly storageStatRef: DatabaseReference
  private readonly opts: FirebaseYjsProviderOptions

  private unsubscribers: Array<() => void> = []
  private pendingUpdates: Uint8Array[] = []
  private inFlightFlushes = new Set<Uint8Array>()
  private flushTimer: number | null = null
  private dirtyPersistTimer: number | null = null
  private cachePersistTimer: number | null = null
  private cacheDirty = false
  private retryTimer: number | null = null
  private retryAttempt = 0
  private isConnected = true
  private compacting = false
  private knownUpdateKeys = new Set<string>()
  private lastUpdateKey: string | null = null
  private initialUpdatesBuffer: string[] = []
  private initialUpdatesBytes = 0
  private accumulatedUpdateBytes = 0
  private destroyed = false
  private synced = false
  private currentSnapshotUpdatedAt: number | null = null
  private currentSnapshotRev: string | null = null
  private localCompactedAt: number | null = null
  private refreshingSnapshot = false
  private lastEmittedStatus: SyncStatus | null = null
  private lastEmittedDetail: string | undefined
  private latestLocalAwarenessB64 = ""
  private lastFlushedAwarenessB64 = ""
  private pendingAwarenessB64: string | null = null
  private awarenessThrottleTimer: number | null = null
  private hasWrittenInitialAwareness = false
  private lastAwarenessWriteAt = 0
  private remotePresenceKeys = new Set<string>()
  private lastReportedBytes = -1
  private lastStorageReportAt = 0
  private storageDirty = false
  private pendingDownloadBytes = 0
  private lastTrafficFlushAt = Date.now()
  private localServerStartedAt: number | null = null
  private remoteSameUidStartedAt = new Map<string, number>()
  private superseded = false

  constructor(opts: FirebaseYjsProviderOptions) {
    this.opts = opts
    this.ydoc = opts.ydoc
    this.awareness = new Awareness(this.ydoc)

    this.docRef = ref(opts.db, opts.docPath)
    this.snapshotRef = child(this.docRef, "snapshot")
    this.snapshotRevRef = child(this.docRef, "snapshotRev")
    this.updatedAtRef = child(this.docRef, "updatedAt")
    this.updatesRef = child(this.docRef, "updates")
    this.presenceRootRef = child(this.docRef, "presence")
    this.localPresenceRef = child(this.presenceRootRef, String(this.ydoc.clientID))
    this.storageStatRef = ref(opts.db, `notes/storage/${docPathToStorageKey(opts.docPath)}`)

    this.bindLocalAndPresenceListeners()
    void this.initSync()
  }

  private emitStatus(status: SyncStatus, detail?: string): void {
    if (this.destroyed) return
    if (this.lastEmittedStatus === status && this.lastEmittedDetail === detail) return
    this.lastEmittedStatus = status
    this.lastEmittedDetail = detail
    this.opts.onStatusChange?.(status, detail)
  }

  private onceValue(targetRef: DatabaseReference | Query): Promise<DataSnapshot> {
    return new Promise((resolve, reject) => {
      let settled = false
      let unsub: (() => void) | null = null
      const cleanup = () => {
        if (unsub) {
          unsub()
          unsub = null
        }
        const idx = this.unsubscribers.indexOf(cleanup)
        if (idx >= 0) {
          this.unsubscribers.splice(idx, 1)
        }
      }
      this.unsubscribers.push(cleanup)
      unsub = onValue(
        targetRef,
        (snap) => {
          settled = true
          cleanup()
          resolve(snap)
        },
        (err) => {
          settled = true
          cleanup()
          reject(err)
        },
        { onlyOnce: true },
      )
      if (settled) {
        cleanup()
      }
    })
  }

  private applyRemoteBase64(b64: string): void {
    try {
      const bytes = base64ToUint8(b64)
      if (bytes.byteLength > 0) {
        Y.applyUpdate(this.ydoc, bytes, "remote")
      }
    } catch (err) {
      this.opts.onError?.(err)
    }
  }

  private advanceLastUpdateKey(key: string | null | undefined): void {
    if (!key) return
    if (!this.lastUpdateKey || key > this.lastUpdateKey) {
      this.lastUpdateKey = key
      this.cacheDirty = true
    }
  }

  private persistCachedStateNow(forceIfHasState = false): void {
    if (this.cachePersistTimer !== null) {
      window.clearTimeout(this.cachePersistTimer)
      this.cachePersistTimer = null
    }
    if (!this.synced) return
    if (!forceIfHasState && !this.cacheDirty) return
    if (this.pendingUpdates.length > 0 || this.inFlightFlushes.size > 0) return

    const bytes = Y.encodeStateAsUpdate(this.ydoc)
    if (
      bytes.byteLength <= 2 &&
      this.lastUpdateKey === null &&
      this.currentSnapshotUpdatedAt === null
    ) {
      this.cacheDirty = false
      return
    }
    this.cacheDirty = false
    void saveCachedDocSnapshot(
      this.opts.docPath,
      bytes,
      this.currentSnapshotUpdatedAt,
      this.currentSnapshotRev,
      this.lastUpdateKey,
    )
  }

  private scheduleCachePersist(): void {
    if (this.destroyed || !this.synced || !this.cacheDirty) return
    if (this.cachePersistTimer !== null) return
    this.cachePersistTimer = window.setTimeout(() => {
      this.cachePersistTimer = null
      this.persistCachedStateNow()
    }, CACHE_PERSIST_DEBOUNCE_MS)
  }

  private computeDirtyBlob(): Uint8Array | null {
    const parts: Uint8Array[] = []
    this.inFlightFlushes.forEach((chunk) => parts.push(chunk))
    for (const chunk of this.pendingUpdates) {
      parts.push(chunk)
    }
    if (parts.length === 0) return null
    return parts.length === 1 ? parts[0] : Y.mergeUpdates(parts)
  }

  private persistDirtyNow(): void {
    if (this.dirtyPersistTimer !== null) {
      window.clearTimeout(this.dirtyPersistTimer)
      this.dirtyPersistTimer = null
    }
    const blob = this.computeDirtyBlob()
    if (blob) {
      void saveCachedDirtyUpdate(this.opts.docPath, blob)
    }
  }

  private scheduleDirtyPersist(): void {
    if (this.destroyed || this.dirtyPersistTimer !== null) return
    this.dirtyPersistTimer = window.setTimeout(() => {
      this.dirtyPersistTimer = null
      const blob = this.computeDirtyBlob()
      void saveCachedDirtyUpdate(this.opts.docPath, blob)
    }, DIRTY_CACHE_SAVE_DEBOUNCE_MS)
  }

  private scheduleFlushPendingUpdates(): void {
    if (this.flushTimer !== null) {
      window.clearTimeout(this.flushTimer)
    }
    this.flushTimer = window.setTimeout(() => {
      this.flushTimer = null
      void this.flushPendingUpdates()
    }, FLUSH_DELAY_MS)
  }

  private async refreshSnapshotFromServer(expectedUpdatedAt: number): Promise<void> {
    if (this.destroyed || this.refreshingSnapshot) return
    this.refreshingSnapshot = true
    try {
      const revResult = await this.onceValue(this.snapshotRevRef)
      if (this.destroyed) return
      const revVal = typeof revResult.val() === "string" ? (revResult.val() as string) : null
      if (revVal && revVal === this.currentSnapshotRev) {
        this.currentSnapshotUpdatedAt = expectedUpdatedAt
        this.cacheDirty = true
        this.scheduleCachePersist()
        return
      }
      const snapResult = await this.onceValue(this.snapshotRef)
      if (this.destroyed) return
      const snapVal = snapResult.val()
      if (typeof snapVal === "string" && snapVal.length > 0) {
        this.recordDownloadBytes(snapVal.length)
        const bytes = base64ToUint8(snapVal)
        if (bytes.byteLength > 0) {
          Y.applyUpdate(this.ydoc, bytes, "remote")
        }
        this.knownUpdateKeys.clear()
        this.lastUpdateKey = null
        this.accumulatedUpdateBytes = 0
        this.currentSnapshotUpdatedAt = expectedUpdatedAt
        this.currentSnapshotRev = revVal
        this.cacheDirty = false
        void saveCachedDocSnapshot(this.opts.docPath, bytes, expectedUpdatedAt, revVal, null)
      }
    } catch {
      // Non-fatal: active updates listener keeps state consistent
    } finally {
      this.refreshingSnapshot = false
    }
  }

  private async initSync(): Promise<void> {
    try {
      // Phase 1: Instant cache-first display from RAM LRU / IndexedDB before hitting network
      const cached = await loadCachedDoc(this.opts.docPath)
      if (this.destroyed) return

      const hasCachedState = Boolean(cached?.snapshotBytes && cached.snapshotBytes.byteLength > 0)
      if (hasCachedState && cached?.snapshotBytes) {
        Y.applyUpdate(this.ydoc, cached.snapshotBytes, "remote")
        this.currentSnapshotUpdatedAt = cached.snapshotUpdatedAt
        this.currentSnapshotRev = cached.snapshotRev
        this.lastUpdateKey = cached.lastUpdateKey
        this.emitStatus("synced")
      } else {
        this.emitStatus("connecting")
      }

      // Phase 2: Lightweight scalar metadata check (~30 bytes)
      const [serverUpdatedAt, revSnap] = await Promise.all([
        this.bindUpdatedAtStream(),
        this.onceValue(this.snapshotRevRef),
      ])
      if (this.destroyed) return

      const serverRev = typeof revSnap.val() === "string" ? (revSnap.val() as string) : null
      const plan = decideCacheSyncPlan(cached, serverUpdatedAt, serverRev)

      // Phase 3: Fetch ONLY missing snapshot and/or updates tail strictly after lastUpdateKey
      const updatesTarget: DatabaseReference | Query = plan.updatesStartAfterKey
        ? query(this.updatesRef, orderByKey(), startAfter(plan.updatesStartAfterKey))
        : this.updatesRef

      const [_, snapResult] = await Promise.all([
        this.bindUpdatesStream(updatesTarget),
        plan.fetchSnapshot ? this.onceValue(this.snapshotRef) : Promise.resolve(null),
      ])
      if (this.destroyed) return

      let initDownloaded = this.initialUpdatesBytes
      let snapshotBytesToApply: Uint8Array | null = null
      let serverHasSnapshot =
        plan.canUseCachedBase && (serverUpdatedAt !== null || serverRev !== null)

      if (plan.fetchSnapshot && snapResult) {
        const snapVal = snapResult.val()
        if (typeof snapVal === "string" && snapVal.length > 0) {
          initDownloaded += snapVal.length
          const bytes = base64ToUint8(snapVal)
          if (bytes.byteLength > 0) {
            snapshotBytesToApply = bytes
            serverHasSnapshot = true
            this.currentSnapshotUpdatedAt = serverUpdatedAt
            this.currentSnapshotRev = serverRev
            this.cacheDirty = true
          }
        }
      } else if (plan.canUseCachedBase) {
        this.currentSnapshotUpdatedAt = serverUpdatedAt
        this.currentSnapshotRev = serverRev
      }

      const updatesExistOnServer = this.initialUpdatesBuffer.length > 0
      const queriedFullUpdates = plan.updatesStartAfterKey === null
      const serverClearedDoc =
        !serverHasSnapshot &&
        serverUpdatedAt === null &&
        serverRev === null &&
        !updatesExistOnServer &&
        cached !== null &&
        (cached.snapshotUpdatedAt !== null || (queriedFullUpdates && cached.snapshotBytes !== null))

      if (serverClearedDoc) {
        this.lastUpdateKey = null
        this.cacheDirty = false
        void deleteCachedDoc(this.opts.docPath)
      }

      if (snapshotBytesToApply && snapshotBytesToApply.byteLength > 0) {
        Y.applyUpdate(this.ydoc, snapshotBytesToApply, "remote")
      }

      if (updatesExistOnServer) {
        this.cacheDirty = true
        while (this.initialUpdatesBuffer.length > 0) {
          const b64 = this.initialUpdatesBuffer.shift()
          if (b64) {
            this.applyRemoteBase64(b64)
          }
        }
      }

      this.synced = true
      if (
        !serverClearedDoc &&
        (this.cacheDirty || (!hasCachedState && (serverHasSnapshot || updatesExistOnServer)))
      ) {
        this.persistCachedStateNow(true)
      }

      // Reconcile any unsent offline tail against pure server state before emitting completion
      let restoredUnsentCount = 0
      if (!serverClearedDoc && cached?.dirtyUpdate && cached.dirtyUpdate.byteLength > 0) {
        const serverSv = Y.encodeStateVector(this.ydoc)
        try {
          Y.applyUpdate(this.ydoc, cached.dirtyUpdate, "remote")
          const missingOnServer = Y.encodeStateAsUpdate(this.ydoc, serverSv)
          if (missingOnServer.byteLength > 2) {
            restoredUnsentCount = 1
            this.pendingUpdates.push(missingOnServer)
            this.scheduleFlushPendingUpdates()
          } else {
            void saveCachedDirtyUpdate(this.opts.docPath, null)
          }
        } catch {
          void saveCachedDirtyUpdate(this.opts.docPath, null)
        }
      }

      if (initDownloaded > 0) {
        this.recordDownloadBytes(initDownloaded)
      }

      this.emitStatus(
        restoredUnsentCount > 0 || this.pendingUpdates.length > 0 ? "saving" : "synced",
      )
      this.opts.onSynced?.()
      this.flushTrafficStats(false)

      if (shouldTriggerCompaction(this.knownUpdateKeys.size, this.accumulatedUpdateBytes)) {
        void this.compactUpdates(this.accumulatedUpdateBytes >= LARGE_UPDATE_COMPACT_BYTES)
      }
    } catch (err) {
      this.emitStatus("error", "Ошибка синхронизации")
      this.opts.onError?.(err)
    }
  }

  private bindUpdatedAtStream(): Promise<number | null> {
    return new Promise((resolve, reject) => {
      let settled = false
      const unsubUpdatedAt = onValue(
        this.updatedAtRef,
        (snap: DataSnapshot) => {
          if (this.destroyed) {
            if (!settled) {
              settled = true
              resolve(null)
            }
            return
          }
          const nextUpdatedAt = typeof snap.val() === "number" ? (snap.val() as number) : null
          if (!settled) {
            settled = true
            resolve(nextUpdatedAt)
            return
          }
          if (!this.synced || nextUpdatedAt === null) return
          if (
            nextUpdatedAt === this.localCompactedAt ||
            nextUpdatedAt === this.currentSnapshotUpdatedAt
          ) {
            return
          }
          void this.refreshSnapshotFromServer(nextUpdatedAt)
        },
        (err) => {
          if (!settled) {
            settled = true
            reject(err)
            return
          }
          this.emitStatus("error", "Нет доступа к заметке")
          this.opts.onError?.(err)
        },
      )
      this.unsubscribers.push(unsubUpdatedAt)
    })
  }

  private bindUpdatesStream(updatesTarget: DatabaseReference | Query): Promise<void> {
    const unsubUpdates = onChildAdded(
      updatesTarget,
      (snap: DataSnapshot) => {
        if (this.destroyed) return
        const key = snap.key
        const val = snap.val()
        if (key) {
          if (this.knownUpdateKeys.has(key)) return
          this.knownUpdateKeys.add(key)
          this.advanceLastUpdateKey(key)
        }
        if (typeof val === "string" && val.length > 0) {
          this.accumulatedUpdateBytes += val.length
          if (!this.synced) {
            this.initialUpdatesBytes += val.length
            this.initialUpdatesBuffer.push(val)
          } else {
            this.cacheDirty = true
            this.recordDownloadBytes(val.length)
            this.applyRemoteBase64(val)
            this.scheduleCachePersist()
            if (shouldTriggerCompaction(this.knownUpdateKeys.size, this.accumulatedUpdateBytes)) {
              void this.compactUpdates(this.accumulatedUpdateBytes >= LARGE_UPDATE_COMPACT_BYTES)
            }
          }
        }
      },
      (err) => {
        this.emitStatus("error", "Ошибка потока обновлений")
        this.opts.onError?.(err)
      },
    )
    this.unsubscribers.push(unsubUpdates)

    const unsubUpdatesRemoved = onChildRemoved(updatesTarget, (snap: DataSnapshot) => {
      if (snap.key) this.knownUpdateKeys.delete(snap.key)
    })
    this.unsubscribers.push(unsubUpdatesRemoved)

    return this.onceValue(updatesTarget).then(() => undefined)
  }

  private bindLocalAndPresenceListeners(): void {
    const onDocUpdate = (upd: Uint8Array, origin: unknown) => {
      if (this.destroyed || origin === "remote") return
      this.pendingUpdates.push(upd)
      this.emitStatus("saving")
      this.scheduleDirtyPersist()
      this.scheduleFlushPendingUpdates()
    }
    this.ydoc.on("update", onDocUpdate)
    this.unsubscribers.push(() => this.ydoc.off("update", onDocUpdate))

    if (this.opts.enableAwareness !== false) {
      this.bindAwareness()
    }

    const connectedRef = ref(this.opts.db, ".info/connected")
    const unsubConnected = onValue(connectedRef, (snap: DataSnapshot) => {
      if (this.destroyed) return
      const connected = Boolean(snap.val())
      const wasDisconnected = !this.isConnected
      this.isConnected = connected
      if (
        connected &&
        (wasDisconnected || this.retryTimer !== null) &&
        this.pendingUpdates.length > 0
      ) {
        if (this.retryTimer !== null) {
          window.clearTimeout(this.retryTimer)
          this.retryTimer = null
        }
        this.retryAttempt = 0
        void this.flushPendingUpdates()
      }
    })
    this.unsubscribers.push(unsubConnected)

    const onPageHide = () => {
      this.persistCachedStateNow()
      this.persistDirtyNow()
      void this.flushPendingUpdates()
      this.flushTrafficStats(true)
    }
    window.addEventListener("beforeunload", onPageHide)
    window.addEventListener("pagehide", onPageHide)
    this.unsubscribers.push(() => {
      window.removeEventListener("beforeunload", onPageHide)
      window.removeEventListener("pagehide", onPageHide)
    })
  }

  private bindAwareness(): void {
    try {
      void onDisconnect(this.localPresenceRef).remove()
    } catch {
      // Ignore if offline during setup
    }

    // Фиксируем серверное время старта сессии один раз, чтобы определять более новую вкладку того же пользователя.
    void update(this.localPresenceRef, {
      uid: this.opts.uid,
      ts: Date.now(),
      startedAt: serverTimestamp(),
    })
      .then(() => {
        if (this.destroyed) {
          void remove(this.localPresenceRef).catch(() => undefined)
        }
      })
      .catch(() => undefined)

    const isRemoteNewer = (remoteStartedAt: number, remoteClientId: number): boolean => {
      if (this.localServerStartedAt === null) return false
      if (remoteStartedAt > this.localServerStartedAt) return true
      return remoteStartedAt === this.localServerStartedAt && remoteClientId > this.ydoc.clientID
    }

    const triggerSuperseded = () => {
      if (this.destroyed || this.superseded) return
      this.superseded = true
      this.opts.onSuperseded?.()
    }

    const writeAwarenessPayload = (b64: string) => {
      if (this.destroyed || this.superseded) return
      this.lastAwarenessWriteAt = Date.now()
      this.lastFlushedAwarenessB64 = b64
      void update(this.localPresenceRef, {
        data: b64,
        uid: this.opts.uid,
        ts: Date.now(),
      })
        .then(() => {
          if (this.destroyed) {
            void remove(this.localPresenceRef).catch(() => undefined)
          }
        })
        .catch(() => undefined)
    }

    const applyPresenceSnap = (snap: DataSnapshot) => {
      if (this.destroyed || this.superseded || !snap.key) return
      const val = snap.val() as { data?: string; uid?: string; startedAt?: number } | null

      if (snap.key === String(this.ydoc.clientID)) {
        if (val && typeof val.startedAt === "number") {
          this.localServerStartedAt = val.startedAt
          for (const [otherKey, otherStarted] of Array.from(
            this.remoteSameUidStartedAt.entries(),
          )) {
            if (isRemoteNewer(otherStarted, Number(otherKey))) {
              triggerSuperseded()
              return
            }
            this.remoteSameUidStartedAt.delete(otherKey)
            void remove(child(this.presenceRootRef, otherKey)).catch(() => undefined)
          }
        }
        return
      }

      if (val && val.uid === this.opts.uid) {
        if (typeof val.startedAt === "number") {
          if (isRemoteNewer(val.startedAt, Number(snap.key))) {
            this.remoteSameUidStartedAt.set(snap.key, val.startedAt)
            triggerSuperseded()
            return
          }
          if (this.localServerStartedAt !== null) {
            void remove(child(this.presenceRootRef, snap.key)).catch(() => undefined)
          } else {
            this.remoteSameUidStartedAt.set(snap.key, val.startedAt)
          }
        } else {
          void remove(child(this.presenceRootRef, snap.key)).catch(() => undefined)
        }
        return
      }

      const wasSolo = this.remotePresenceKeys.size === 0
      this.remotePresenceKeys.add(snap.key)

      if (val && typeof val.data === "string" && val.data.length > 0) {
        this.recordDownloadBytes(val.data.length + 32)
        try {
          applyAwarenessUpdate(this.awareness, base64ToUint8(val.data), "remote")
        } catch {
          // Ignore malformed awareness payload
        }
      }

      if (
        wasSolo &&
        this.latestLocalAwarenessB64 &&
        this.latestLocalAwarenessB64 !== this.lastFlushedAwarenessB64
      ) {
        writeAwarenessPayload(this.latestLocalAwarenessB64)
      }
    }

    const unsubPresenceAdded = onChildAdded(this.presenceRootRef, applyPresenceSnap)
    const unsubPresenceChanged = onChildChanged(this.presenceRootRef, applyPresenceSnap)
    const unsubPresenceRemoved = onChildRemoved(this.presenceRootRef, (snap: DataSnapshot) => {
      if (this.destroyed || !snap.key) return
      this.remoteSameUidStartedAt.delete(snap.key)
      this.remotePresenceKeys.delete(snap.key)
      if (this.remotePresenceKeys.size === 0 && this.awarenessThrottleTimer !== null) {
        window.clearTimeout(this.awarenessThrottleTimer)
        this.awarenessThrottleTimer = null
        this.pendingAwarenessB64 = null
      }
      const clientId = Number(snap.key)
      if (!Number.isNaN(clientId) && clientId !== this.ydoc.clientID) {
        removeAwarenessStates(this.awareness, [clientId], "remote")
      }
    })
    this.unsubscribers.push(unsubPresenceAdded, unsubPresenceChanged, unsubPresenceRemoved)

    const onAwarenessUpdate = (
      changes: { added: number[]; updated: number[]; removed: number[] },
      origin: unknown,
    ) => {
      if (this.destroyed || this.superseded) return
      this.emitPeers()

      if (origin === "remote") return
      const localId = this.ydoc.clientID
      if (changes.added.includes(localId) || changes.updated.includes(localId)) {
        const localState = this.awareness.getLocalState()
        if (!localState) {
          this.latestLocalAwarenessB64 = ""
          this.lastFlushedAwarenessB64 = ""
          this.pendingAwarenessB64 = null
          if (this.awarenessThrottleTimer !== null) {
            window.clearTimeout(this.awarenessThrottleTimer)
            this.awarenessThrottleTimer = null
          }
          void remove(this.localPresenceRef).catch(() => undefined)
        } else {
          const encoded = encodeAwarenessUpdate(this.awareness, [localId])
          const b64 = uint8ToBase64(encoded)
          this.latestLocalAwarenessB64 = b64

          if (!this.hasWrittenInitialAwareness) {
            this.hasWrittenInitialAwareness = true
            this.pendingAwarenessB64 = null
            writeAwarenessPayload(b64)
            return
          }

          // Suppress high-frequency cursor/selection writes when editing solo
          if (this.remotePresenceKeys.size === 0 || b64 === this.lastFlushedAwarenessB64) {
            return
          }

          const elapsed = Date.now() - this.lastAwarenessWriteAt
          if (elapsed >= AWARENESS_WRITE_THROTTLE_MS && this.awarenessThrottleTimer === null) {
            this.pendingAwarenessB64 = null
            writeAwarenessPayload(b64)
          } else {
            this.pendingAwarenessB64 = b64
            if (this.awarenessThrottleTimer === null) {
              const waitMs = Math.max(40, AWARENESS_WRITE_THROTTLE_MS - elapsed)
              this.awarenessThrottleTimer = window.setTimeout(() => {
                this.awarenessThrottleTimer = null
                const queued = this.pendingAwarenessB64
                this.pendingAwarenessB64 = null
                if (
                  queued &&
                  this.remotePresenceKeys.size > 0 &&
                  queued !== this.lastFlushedAwarenessB64
                ) {
                  writeAwarenessPayload(queued)
                }
              }, waitMs)
            }
          }
        }
      } else if (changes.removed.includes(localId)) {
        this.latestLocalAwarenessB64 = ""
        this.lastFlushedAwarenessB64 = ""
        this.pendingAwarenessB64 = null
        if (this.awarenessThrottleTimer !== null) {
          window.clearTimeout(this.awarenessThrottleTimer)
          this.awarenessThrottleTimer = null
        }
        void remove(this.localPresenceRef).catch(() => undefined)
      }
    }

    this.awareness.on("update", onAwarenessUpdate)
    this.unsubscribers.push(() => this.awareness.off("update", onAwarenessUpdate))
  }

  private emitPeers(): void {
    if (!this.opts.onPeersChange || this.destroyed) return
    const peers: PeerPresence[] = []
    this.awareness.getStates().forEach((state, clientId) => {
      const user = (state as { user?: { name?: string; color?: string; uid?: string } })?.user
      if (user && user.name) {
        peers.push({
          clientId,
          name: user.name,
          color: user.color || "#8a6a00",
          uid: user.uid,
        })
      }
    })
    this.opts.onPeersChange(peers)
  }

  private recordDownloadBytes(bytes: number): void {
    if (bytes <= 0 || this.destroyed) return
    this.pendingDownloadBytes += bytes
    this.flushTrafficStats(false)
  }

  private flushTrafficStats(force = false): void {
    if (this.pendingDownloadBytes <= 0) return
    const now = Date.now()
    if (
      !force &&
      (this.pendingDownloadBytes < TRAFFIC_MIN_BATCH_BYTES ||
        now - this.lastTrafficFlushAt < TRAFFIC_FLUSH_INTERVAL_MS)
    ) {
      return
    }
    const delta = this.pendingDownloadBytes
    this.pendingDownloadBytes = 0
    this.lastTrafficFlushAt = now
    const trafficRef = ref(
      this.opts.db,
      `notes/traffic/${getCurrentTrafficMonthKey()}/downloadBytes`,
    )
    void set(trafficRef, increment(delta)).catch(() => undefined)
  }

  private reportStorageSize(force = false, skipIfEmpty = false): void {
    const now = Date.now()
    if (!force && now - this.lastStorageReportAt < STORAGE_REPORT_INTERVAL_MS) {
      return
    }
    const rawBytes = Y.encodeStateAsUpdate(this.ydoc).byteLength
    // Yjs empty doc is typically <= 2 bytes; skip writing stats for untouched empty notes
    if (skipIfEmpty && rawBytes <= 2) return
    const approxBytes = Math.ceil(rawBytes * 1.34)
    if (
      !force &&
      this.lastReportedBytes >= 0 &&
      Math.abs(approxBytes - this.lastReportedBytes) < 512
    ) {
      return
    }
    this.lastReportedBytes = approxBytes
    this.lastStorageReportAt = now
    this.storageDirty = false
    void set(this.storageStatRef, approxBytes).catch(() => undefined)
  }

  public async flushPendingUpdates(): Promise<void> {
    if (this.flushTimer !== null) {
      window.clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    if (this.pendingUpdates.length === 0) return

    const batch = this.pendingUpdates.splice(0, this.pendingUpdates.length)
    const merged = batch.length === 1 ? batch[0] : Y.mergeUpdates(batch)
    const b64 = uint8ToBase64(merged)
    this.inFlightFlushes.add(merged)

    try {
      const newRef = push(this.updatesRef)
      if (newRef.key) {
        this.knownUpdateKeys.add(newRef.key)
      }
      await set(newRef, b64)
      this.inFlightFlushes.delete(merged)
      if (newRef.key) {
        this.advanceLastUpdateKey(newRef.key)
      }
      this.accumulatedUpdateBytes += b64.length
      this.cacheDirty = true
      this.retryAttempt = 0
      if (this.retryTimer !== null) {
        window.clearTimeout(this.retryTimer)
        this.retryTimer = null
      }
      if (this.inFlightFlushes.size === 0 && this.pendingUpdates.length === 0) {
        if (this.dirtyPersistTimer !== null) {
          window.clearTimeout(this.dirtyPersistTimer)
          this.dirtyPersistTimer = null
        }
        void saveCachedDirtyUpdate(this.opts.docPath, null)
        this.scheduleCachePersist()
      }
      this.storageDirty = true
      this.reportStorageSize(false)
      if (!this.destroyed && this.pendingUpdates.length === 0) {
        this.emitStatus("synced")
      }
      if (
        !this.destroyed &&
        this.synced &&
        shouldTriggerCompaction(this.knownUpdateKeys.size, this.accumulatedUpdateBytes)
      ) {
        void this.compactUpdates(this.accumulatedUpdateBytes >= LARGE_UPDATE_COMPACT_BYTES)
      }
    } catch (err) {
      this.inFlightFlushes.delete(merged)
      // Re-queue on transient failure so edits are not lost
      this.pendingUpdates.unshift(merged)
      this.scheduleDirtyPersist()
      this.emitStatus("error", "Не удалось сохранить")
      this.opts.onError?.(err)
      if (!this.destroyed && this.retryTimer === null) {
        const delayMs = Math.min(15_000, 1500 * Math.pow(2, this.retryAttempt))
        this.retryAttempt += 1
        this.retryTimer = window.setTimeout(() => {
          this.retryTimer = null
          if (!this.destroyed && this.isConnected && this.pendingUpdates.length > 0) {
            void this.flushPendingUpdates()
          }
        }, delayMs)
      }
    }
  }

  private async compactUpdates(force = false): Promise<void> {
    if (this.compacting || this.destroyed || !this.synced) return
    this.compacting = true
    try {
      let committedBytes: Uint8Array | null = null
      let committedAt = 0
      let committedRev = ""
      let committedKeys: string[] = []

      const result = await runTransaction(
        this.docRef,
        (current) => {
          committedBytes = null
          committedAt = 0
          committedRev = ""
          committedKeys = []

          if (this.destroyed) return undefined
          if (current === null || current === undefined) return current
          if (typeof current !== "object") return undefined

          const obj = current as Record<string, unknown>
          const updatesObj = obj.updates
          if (!updatesObj || typeof updatesObj !== "object") return undefined

          const keys = Object.keys(updatesObj)
          if (keys.length === 0 || (!force && keys.length < COMPACT_THRESHOLD)) {
            return undefined
          }

          const snapshotStr = typeof obj.snapshot === "string" ? obj.snapshot : null
          const mergedBytes = mergeSnapshotAndUpdates(
            snapshotStr,
            updatesObj as Record<string, unknown>,
          )
          if (!mergedBytes) return undefined

          const compactedAt = Date.now()
          const nextRev = createSnapshotRev()
          committedBytes = mergedBytes
          committedAt = compactedAt
          committedRev = nextRev
          committedKeys = keys

          return {
            ...obj,
            snapshot: uint8ToBase64(mergedBytes),
            updatedAt: compactedAt,
            snapshotRev: nextRev,
            updates: null,
          }
        },
        { applyLocally: false },
      )

      if (result.committed && committedBytes && !this.destroyed) {
        Y.applyUpdate(this.ydoc, committedBytes, "remote")
        this.localCompactedAt = committedAt
        this.currentSnapshotUpdatedAt = committedAt
        this.currentSnapshotRev = committedRev
        this.lastUpdateKey = null
        this.accumulatedUpdateBytes = 0
        this.cacheDirty = false
        void saveCachedDocSnapshot(
          this.opts.docPath,
          committedBytes,
          committedAt,
          committedRev,
          null,
        )
        for (const key of committedKeys) {
          this.knownUpdateKeys.delete(key)
        }
        this.reportStorageSize(true)
      }
    } catch {
      // Compaction is best-effort; incremental updates remain intact
    } finally {
      this.compacting = false
    }
  }

  public destroy(): void {
    if (this.destroyed) return
    if (this.cachePersistTimer !== null) {
      window.clearTimeout(this.cachePersistTimer)
      this.cachePersistTimer = null
    }
    this.persistCachedStateNow()
    this.persistDirtyNow()
    void this.flushPendingUpdates()
    if (this.storageDirty) {
      this.reportStorageSize(true)
    }
    this.flushTrafficStats(true)
    this.destroyed = true

    if (this.flushTimer !== null) {
      window.clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    if (this.dirtyPersistTimer !== null) {
      window.clearTimeout(this.dirtyPersistTimer)
      this.dirtyPersistTimer = null
    }
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    if (this.awarenessThrottleTimer !== null) {
      window.clearTimeout(this.awarenessThrottleTimer)
      this.awarenessThrottleTimer = null
    }
    this.pendingAwarenessB64 = null

    for (const unsub of this.unsubscribers) {
      try {
        unsub()
      } catch {
        // Ignore cleanup errors
      }
    }
    this.unsubscribers = []

    if (this.opts.enableAwareness !== false) {
      try {
        removeAwarenessStates(this.awareness, [this.ydoc.clientID], "local")
        void remove(this.localPresenceRef).catch(() => undefined)
      } catch {
        // Ignore
      }
    }

    this.awareness.destroy()
  }
}
