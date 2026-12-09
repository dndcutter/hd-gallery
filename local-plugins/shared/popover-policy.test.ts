import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  POPOVER_SCROLL_COOLDOWN_MS,
  isHoverSuppressedByScroll,
  shouldClosePinnedPopoverOnScroll,
} from "./popover-policy"

describe("popover-policy", () => {
  it("suppresses hover popovers within scroll cooldown window", () => {
    const t0 = 10_000
    assert.equal(isHoverSuppressedByScroll(0, t0), false)
    assert.equal(isHoverSuppressedByScroll(t0 - 10, t0), true)
    assert.equal(isHoverSuppressedByScroll(t0 - (POPOVER_SCROLL_COOLDOWN_MS - 1), t0), true)
    assert.equal(isHoverSuppressedByScroll(t0 - POPOVER_SCROLL_COOLDOWN_MS, t0), false)
    assert.equal(isHoverSuppressedByScroll(t0 - 1000, t0), false)
  })

  it("keeps pinned popover open on small scrolls inside viewport", () => {
    const shouldClose = shouldClosePinnedPopoverOnScroll({
      anchorRect: { top: 260, bottom: 440, left: 100, right: 300, width: 200, height: 180 },
      startTop: 200,
      startLeft: 100,
      viewportWidth: 1280,
      viewportHeight: 800,
    })
    assert.equal(shouldClose, false)
  })

  it("closes pinned popover when scrolled past drift threshold", () => {
    // viewportHeight = 800 => maxDrift = min(180, max(110, 176)) = 176
    const shouldClose = shouldClosePinnedPopoverOnScroll({
      anchorRect: { top: 380, bottom: 560, left: 100, right: 300, width: 200, height: 180 },
      startTop: 200,
      startLeft: 100,
      viewportWidth: 1280,
      viewportHeight: 800,
    })
    assert.equal(shouldClose, true)
  })

  it("closes pinned popover when anchor moves above top bar or below bottom", () => {
    assert.equal(
      shouldClosePinnedPopoverOnScroll({
        anchorRect: { top: -120, bottom: 60, left: 100, right: 300, width: 200, height: 180 },
        startTop: 10,
        startLeft: 100,
        viewportWidth: 1280,
        viewportHeight: 800,
      }),
      true,
    )
    assert.equal(
      shouldClosePinnedPopoverOnScroll({
        anchorRect: { top: 760, bottom: 940, left: 100, right: 300, width: 200, height: 180 },
        startTop: 700,
        startLeft: 100,
        viewportWidth: 1280,
        viewportHeight: 800,
      }),
      true,
    )
  })

  it("closes pinned popover when less than 35% of anchor height remains visible", () => {
    assert.equal(
      shouldClosePinnedPopoverOnScroll({
        anchorRect: { top: 710, bottom: 1010, left: 100, right: 300, width: 200, height: 300 },
        startTop: 650,
        startLeft: 100,
        viewportWidth: 1280,
        viewportHeight: 800,
      }),
      true,
    )
  })
})
