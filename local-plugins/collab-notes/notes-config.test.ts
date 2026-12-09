import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  docPathToStorageKey,
  emailToRtdbKey,
  getCurrentTrafficMonthKey,
  rtdbKeyToEmail,
} from "./notes-config"

describe("collab-notes config helpers", () => {
  it("converts emails to RTDB keys and back cleanly", () => {
    const key = emailToRtdbKey("  Master.Player@Example.COM ")
    assert.equal(key, "master,player@example,com")
    assert.equal(rtdbKeyToEmail(key), "master.player@example.com")
    assert.equal(emailToRtdbKey(null), "")
  })

  it("normalizes document paths to safe RTDB storage stat keys", () => {
    assert.equal(docPathToStorageKey("notes/shared/session-journal"), "shared__session-journal")
    assert.equal(
      docPathToStorageKey("notes/personal/uid123/docs/my-note"),
      "personal__uid123__docs__my-note",
    )
  })

  it("formats UTC traffic month key as YYYY-MM", () => {
    const d = new Date(Date.UTC(2026, 2, 5))
    assert.equal(getCurrentTrafficMonthKey(d), "2026-03")
  })
})
