import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { toWebpPath } from "./index"

describe("image-optimize toWebpPath", () => {
  it("converts png, jpg, and jpeg case-insensitively while preserving query and hash", () => {
    assert.equal(toWebpPath("../cache/azimar-portrait.png"), "../cache/azimar-portrait.webp")
    assert.equal(toWebpPath("cain-portrait.JPG?v=2#center"), "cain-portrait.webp?v=2#center")
    assert.equal(toWebpPath("hero.JPEG"), "hero.webp")
  })

  it("leaves webp, svg, and non-raster paths unchanged", () => {
    assert.equal(toWebpPath("../cache/vostolas.webp"), "../cache/vostolas.webp")
    assert.equal(toWebpPath("./static/blood-splatter.svg?t=1"), "./static/blood-splatter.svg?t=1")
    assert.equal(toWebpPath("folder.png/file.webp"), "folder.png/file.webp")
  })
})
