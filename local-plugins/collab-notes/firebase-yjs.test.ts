import assert from "node:assert/strict"
import { describe, it } from "node:test"
import * as Y from "yjs"
import { mergeSnapshotAndUpdates } from "./firebase-yjs"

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
