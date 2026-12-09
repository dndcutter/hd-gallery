import assert from "node:assert/strict"
import { describe, it } from "node:test"
import * as Y from "yjs"
import {
  decideCacheSyncPlan,
  LARGE_COMPACT_MIN_KEYS,
  LARGE_UPDATE_COMPACT_BYTES,
  mergeSnapshotAndUpdates,
  shouldTriggerCompaction,
} from "./firebase-yjs"

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64")
}

describe("mergeSnapshotAndUpdates", () => {
  it("merges snapshot and incremental updates into one Yjs state", () => {
    const docA = new Y.Doc()
    docA.getMap("meta").set("seed", "initial")
    const snapB64 = toBase64(Y.encodeStateAsUpdate(docA))

    const docB = new Y.Doc()
    Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA))
    docB.getMap("meta").set("next", "updated")
    const updateB64 = toBase64(Y.encodeStateAsUpdate(docB, Y.encodeStateVector(docA)))

    const merged = mergeSnapshotAndUpdates(snapB64, {
      "-u1": updateB64,
      "-bad": "not-valid-yjs-update!!!",
      "-empty": 123,
    })

    assert.ok(merged instanceof Uint8Array)
    const verifyDoc = new Y.Doc()
    Y.applyUpdate(verifyDoc, merged)
    assert.equal(verifyDoc.getMap("meta").get("seed"), "initial")
    assert.equal(verifyDoc.getMap("meta").get("next"), "updated")
  })

  it("returns empty/merged update cleanly when snapshot and updates are missing", () => {
    const merged = mergeSnapshotAndUpdates(null, {})
    assert.ok(merged === null || merged instanceof Uint8Array)
  })
})

describe("decideCacheSyncPlan", () => {
  const sampleBytes = new Uint8Array([1, 2, 3, 4])

  it("uses startAfter(lastUpdateKey) and skips snapshot fetch on uncompacted notes", () => {
    const plan = decideCacheSyncPlan(
      {
        snapshotBytes: sampleBytes,
        snapshotUpdatedAt: null,
        snapshotRev: null,
        lastUpdateKey: "-Nabc123",
      },
      null,
      null,
    )
    assert.deepEqual(plan, {
      applyCachedImmediately: true,
      canUseCachedBase: true,
      fetchSnapshot: false,
      updatesStartAfterKey: "-Nabc123",
    })
  })

  it("uses startAfter(lastUpdateKey) and skips snapshot fetch on matching compacted notes", () => {
    const plan = decideCacheSyncPlan(
      {
        snapshotBytes: sampleBytes,
        snapshotUpdatedAt: 1700000000,
        snapshotRev: "rev-a",
        lastUpdateKey: "-Nxyz999",
      },
      1700000000,
      "rev-a",
    )
    assert.deepEqual(plan, {
      applyCachedImmediately: true,
      canUseCachedBase: true,
      fetchSnapshot: false,
      updatesStartAfterKey: "-Nxyz999",
    })
  })

  it("supports legacy compacted cache without lastUpdateKey by skipping snapshot fetch", () => {
    const plan = decideCacheSyncPlan(
      {
        snapshotBytes: sampleBytes,
        snapshotUpdatedAt: 1700000000,
        snapshotRev: "rev-a",
        lastUpdateKey: null,
      },
      1700000000,
      "rev-a",
    )
    assert.deepEqual(plan, {
      applyCachedImmediately: true,
      canUseCachedBase: true,
      fetchSnapshot: false,
      updatesStartAfterKey: null,
    })
  })

  it("renders stale cache immediately while fetching updated server snapshot", () => {
    const plan = decideCacheSyncPlan(
      {
        snapshotBytes: sampleBytes,
        snapshotUpdatedAt: 1700000000,
        snapshotRev: "rev-a",
        lastUpdateKey: "-Nold",
      },
      1700005555,
      "rev-b",
    )
    assert.deepEqual(plan, {
      applyCachedImmediately: true,
      canUseCachedBase: false,
      fetchSnapshot: true,
      updatesStartAfterKey: null,
    })
  })

  it("skips snapshot fetch on brand new uncompacted note without cache", () => {
    const plan = decideCacheSyncPlan(null, null, null)
    assert.deepEqual(plan, {
      applyCachedImmediately: false,
      canUseCachedBase: false,
      fetchSnapshot: false,
      updatesStartAfterKey: null,
    })
  })

  it("fetches snapshot on cold compacted cache miss", () => {
    const plan = decideCacheSyncPlan(null, 1700000000, "rev-a")
    assert.deepEqual(plan, {
      applyCachedImmediately: false,
      canUseCachedBase: false,
      fetchSnapshot: true,
      updatesStartAfterKey: null,
    })
  })
})

describe("shouldTriggerCompaction", () => {
  it("does not compact on a single large pasted image update", () => {
    assert.equal(shouldTriggerCompaction(1, LARGE_UPDATE_COMPACT_BYTES * 2), false)
    assert.equal(
      shouldTriggerCompaction(LARGE_COMPACT_MIN_KEYS - 1, LARGE_UPDATE_COMPACT_BYTES + 1024),
      false,
    )
  })

  it("compacts when enough accumulated bytes & keys or 100 updates exist", () => {
    assert.equal(shouldTriggerCompaction(LARGE_COMPACT_MIN_KEYS, LARGE_UPDATE_COMPACT_BYTES), true)
    assert.equal(shouldTriggerCompaction(100, 1024), true)
  })
})
