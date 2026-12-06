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
  child,
  get,
  increment,
  onChildAdded,
  onChildChanged,
  onChildRemoved,
  onDisconnect,
  onValue,
  push,
  ref,
  remove,
  serverTimestamp,
  set,
  update,
} from "firebase/database"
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

const FLUSH_DELAY_MS = 180
const COMPACT_THRESHOLD = 100
const STORAGE_REPORT_INTERVAL_MS = 15_000
const TRAFFIC_FLUSH_INTERVAL_MS = 30_000
const TRAFFIC_MIN_BATCH_BYTES = 2048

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

export class FirebaseYjsProvider {
  public readonly ydoc: Y.Doc
  public readonly awareness: Awareness
  private readonly docRef: DatabaseReference
  private readonly snapshotRef: DatabaseReference
  private readonly updatesRef: DatabaseReference
  private readonly presenceRootRef: DatabaseReference
  private readonly localPresenceRef: DatabaseReference
  private readonly storageStatRef: DatabaseReference
  private readonly opts: FirebaseYjsProviderOptions

  private unsubscribers: Array<() => void> = []
  private pendingUpdates: Uint8Array[] = []
  private flushTimer: number | null = null
  private compacting = false
  private knownUpdateKeys = new Set<string>()
  private destroyed = false
  private synced = false
  private lastEmittedStatus: SyncStatus | null = null
  private lastEmittedDetail: string | undefined
  private lastAwarenessB64 = ""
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
    this.updatesRef = child(this.docRef, "updates")
    this.presenceRootRef = child(this.docRef, "presence")
    this.localPresenceRef = child(this.presenceRootRef, String(this.ydoc.clientID))
    this.storageStatRef = ref(opts.db, `notes/storage/${docPathToStorageKey(opts.docPath)}`)

    this.bindListeners()
    void this.initSync()
  }

  private emitStatus(status: SyncStatus, detail?: string): void {
    if (this.destroyed) return
    if (this.lastEmittedStatus === status && this.lastEmittedDetail === detail) return
    this.lastEmittedStatus = status
    this.lastEmittedDetail = detail
    this.opts.onStatusChange?.(status, detail)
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

  private async initSync(): Promise<void> {
    this.emitStatus("connecting")
    try {
      const [snapResult, updatesResult] = await Promise.all([
        get(this.snapshotRef),
        get(this.updatesRef),
      ])
      if (this.destroyed) return

      const snapVal = snapResult.val()
      let initDownloaded = 0
      if (typeof snapVal === "string" && snapVal.length > 0) {
        initDownloaded += snapVal.length
        this.applyRemoteBase64(snapVal)
      }

      if (updatesResult.exists()) {
        updatesResult.forEach((childSnap) => {
          const key = childSnap.key
          const val = childSnap.val()
          if (key) this.knownUpdateKeys.add(key)
          if (typeof val === "string" && val.length > 0) {
            initDownloaded += val.length
            this.applyRemoteBase64(val)
          }
          return false
        })
      }

      if (initDownloaded > 0) {
        this.recordDownloadBytes(initDownloaded)
      }

      this.synced = true
      this.emitStatus("synced")
      this.opts.onSynced?.()
      this.reportStorageSize(true, true)
      this.flushTrafficStats(false)

      if (this.knownUpdateKeys.size >= COMPACT_THRESHOLD) {
        void this.compactUpdates()
      }
    } catch (err) {
      this.emitStatus("error", "Ошибка синхронизации")
      this.opts.onError?.(err)
    }
  }

  private bindListeners(): void {
    const unsubSnapshot = onValue(
      this.snapshotRef,
      (snap: DataSnapshot) => {
        if (this.destroyed) return
        const val = snap.val()
        if (typeof val === "string" && val.length > 0) {
          if (this.synced) {
            this.recordDownloadBytes(val.length)
          }
          this.applyRemoteBase64(val)
        }
      },
      (err) => {
        this.emitStatus("error", "Нет доступа к заметке")
        this.opts.onError?.(err)
      },
    )
    this.unsubscribers.push(unsubSnapshot)

    const unsubUpdates = onChildAdded(
      this.updatesRef,
      (snap: DataSnapshot) => {
        if (this.destroyed) return
        const key = snap.key
        const val = snap.val()
        if (key) {
          if (this.knownUpdateKeys.has(key)) return
          this.knownUpdateKeys.add(key)
        }
        if (typeof val === "string" && val.length > 0) {
          if (this.synced) {
            this.recordDownloadBytes(val.length)
          }
          this.applyRemoteBase64(val)
        }
        if (this.synced && this.knownUpdateKeys.size >= COMPACT_THRESHOLD) {
          void this.compactUpdates()
        }
      },
      (err) => {
        this.emitStatus("error", "Ошибка потока обновлений")
        this.opts.onError?.(err)
      },
    )
    this.unsubscribers.push(unsubUpdates)

    const unsubUpdatesRemoved = onChildRemoved(this.updatesRef, (snap: DataSnapshot) => {
      if (snap.key) this.knownUpdateKeys.delete(snap.key)
    })
    this.unsubscribers.push(unsubUpdatesRemoved)

    const onDocUpdate = (upd: Uint8Array, origin: unknown) => {
      if (this.destroyed || origin === "remote") return
      this.pendingUpdates.push(upd)
      this.emitStatus("saving")
      if (this.flushTimer !== null) {
        window.clearTimeout(this.flushTimer)
      }
      this.flushTimer = window.setTimeout(() => {
        this.flushTimer = null
        void this.flushPendingUpdates()
      }, FLUSH_DELAY_MS)
    }
    this.ydoc.on("update", onDocUpdate)
    this.unsubscribers.push(() => this.ydoc.off("update", onDocUpdate))

    if (this.opts.enableAwareness !== false) {
      this.bindAwareness()
    }

    const onPageHide = () => {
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

    const applyPresenceSnap = (snap: DataSnapshot) => {
      if (this.destroyed || this.superseded || !snap.key) return
      const val = snap.val() as { data?: string; uid?: string; startedAt?: number } | null

      if (snap.key === String(this.ydoc.clientID)) {
        if (val && typeof val.startedAt === "number") {
          this.localServerStartedAt = val.startedAt
          for (const [otherKey, otherStarted] of Array.from(this.remoteSameUidStartedAt.entries())) {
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

      if (val && typeof val.data === "string" && val.data.length > 0) {
        this.recordDownloadBytes(val.data.length + 32)
        try {
          applyAwarenessUpdate(this.awareness, base64ToUint8(val.data), "remote")
        } catch {
          // Ignore malformed awareness payload
        }
      }
    }

    const unsubPresenceAdded = onChildAdded(this.presenceRootRef, applyPresenceSnap)
    const unsubPresenceChanged = onChildChanged(this.presenceRootRef, applyPresenceSnap)
    const unsubPresenceRemoved = onChildRemoved(this.presenceRootRef, (snap: DataSnapshot) => {
      if (this.destroyed || !snap.key) return
      this.remoteSameUidStartedAt.delete(snap.key)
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
          this.lastAwarenessB64 = ""
          void remove(this.localPresenceRef).catch(() => undefined)
        } else {
          const encoded = encodeAwarenessUpdate(this.awareness, [localId])
          const b64 = uint8ToBase64(encoded)
          if (b64 !== this.lastAwarenessB64) {
            this.lastAwarenessB64 = b64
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
        }
      } else if (changes.removed.includes(localId)) {
        this.lastAwarenessB64 = ""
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
    const trafficRef = ref(this.opts.db, `notes/traffic/${getCurrentTrafficMonthKey()}/downloadBytes`)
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
    if (!force && this.lastReportedBytes >= 0 && Math.abs(approxBytes - this.lastReportedBytes) < 512) {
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

    try {
      const newRef = push(this.updatesRef)
      if (newRef.key) {
        this.knownUpdateKeys.add(newRef.key)
      }
      await set(newRef, b64)
      this.storageDirty = true
      this.reportStorageSize(false)
      if (!this.destroyed && this.pendingUpdates.length === 0) {
        this.emitStatus("synced")
      }
    } catch (err) {
      // Re-queue on transient failure so edits are not lost
      this.pendingUpdates.unshift(merged)
      this.emitStatus("error", "Не удалось сохранить")
      this.opts.onError?.(err)
    }
  }

  private async compactUpdates(): Promise<void> {
    if (this.compacting || this.destroyed) return
    this.compacting = true
    try {
      const updatesSnap = await get(this.updatesRef)
      if (!updatesSnap.exists() || this.destroyed) return

      const keysToRemove: string[] = []
      updatesSnap.forEach((childSnap) => {
        if (childSnap.key) {
          keysToRemove.push(childSnap.key)
          const val = childSnap.val()
          if (typeof val === "string" && val.length > 0 && !this.knownUpdateKeys.has(childSnap.key)) {
            this.knownUpdateKeys.add(childSnap.key)
            this.applyRemoteBase64(val)
          }
        }
        return false
      })

      if (keysToRemove.length < COMPACT_THRESHOLD) return

      const fullState = Y.encodeStateAsUpdate(this.ydoc)
      const patch: Record<string, unknown> = {
        snapshot: uint8ToBase64(fullState),
        updatedAt: Date.now(),
      }
      for (const key of keysToRemove) {
        patch[`updates/${key}`] = null
      }
      await update(this.docRef, patch)
      for (const key of keysToRemove) {
        this.knownUpdateKeys.delete(key)
      }
      this.reportStorageSize(true)
    } catch {
      // Compaction is best-effort; incremental updates remain intact
    } finally {
      this.compacting = false
    }
  }

  public destroy(): void {
    if (this.destroyed) return
    void this.flushPendingUpdates()
    if (this.storageDirty) {
      this.reportStorageSize(true)
    }
    this.flushTrafficStats(true)
    this.destroyed = true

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
