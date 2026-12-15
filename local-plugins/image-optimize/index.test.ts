import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, it } from "node:test"
import sharp from "sharp"
import type { Element, Root } from "hast"
import { Assets } from "../../quartz/plugins/emitters/assets"
import type { StaticResources } from "../../quartz/util/resources"
import type { BuildCtx } from "../../quartz/util/ctx"
import type { FilePath } from "../../quartz/util/path"
import {
  ImageOptimize,
  ImageOptimizeEmitter,
  type ImageFullMode,
  toFullWebpPath,
  toWebpPath,
} from "./index"

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => fs.promises.rm(dir, { recursive: true, force: true })),
  )
})

async function createTempFixture(): Promise<{ contentDir: string; outputDir: string }> {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "quartz-img-opt-"))
  tempDirs.push(root)
  const contentDir = path.join(root, "content")
  const outputDir = path.join(root, "public")
  await fs.promises.mkdir(path.join(contentDir, "Cache"), { recursive: true })
  await fs.promises.mkdir(outputDir, { recursive: true })

  const pngBuf = await sharp({
    create: {
      width: 1600,
      height: 2000,
      channels: 4,
      background: { r: 120, g: 45, b: 30, alpha: 1 },
    },
  })
    .png()
    .toBuffer()
  await fs.promises.writeFile(path.join(contentDir, "Cache", "hero.png"), pngBuf)
  return { contentDir, outputDir }
}

function makeBuildCtx(directory: string, output: string): BuildCtx {
  return {
    argv: { directory, output },
    cfg: { configuration: { ignorePatterns: [] }, plugins: { pageTypes: [] } },
  } as unknown as BuildCtx
}

describe("image-optimize path helpers", () => {
  it("converts png, jpg, and jpeg case-insensitively to preview .webp while preserving query and hash", () => {
    assert.equal(toWebpPath("../cache/azimar-portrait.png"), "../cache/azimar-portrait.webp")
    assert.equal(toWebpPath("cain-portrait.JPG?v=2#center"), "cain-portrait.webp?v=2#center")
    assert.equal(toWebpPath("hero.JPEG"), "hero.webp")
  })

  it("converts png, jpg, and jpeg case-insensitively to .full.webp while preserving query and hash", () => {
    assert.equal(
      toFullWebpPath("../cache/azimar-portrait.png"),
      "../cache/azimar-portrait.full.webp",
    )
    assert.equal(
      toFullWebpPath("cain-portrait.JPG?v=2#center"),
      "cain-portrait.full.webp?v=2#center",
    )
    assert.equal(toFullWebpPath("hero.JPEG"), "hero.full.webp")
  })

  it("leaves webp, svg, and non-raster paths unchanged", () => {
    assert.equal(toWebpPath("../cache/vostolas.webp"), "../cache/vostolas.webp")
    assert.equal(toWebpPath("./static/blood-splatter.svg?t=1"), "./static/blood-splatter.svg?t=1")
    assert.equal(toWebpPath("folder.png/file.webp"), "folder.png/file.webp")

    assert.equal(toFullWebpPath("../cache/vostolas.webp"), "../cache/vostolas.webp")
    assert.equal(
      toFullWebpPath("./static/blood-splatter.svg?t=1"),
      "./static/blood-splatter.svg?t=1",
    )
    assert.equal(toFullWebpPath("folder.png/file.webp"), "folder.png/file.webp")
  })
})

describe("ImageOptimize transformer", () => {
  async function runHtmlTransform(fullMode: ImageFullMode) {
    const { contentDir, outputDir } = await createTempFixture()
    const ctx = makeBuildCtx(contentDir, outputDir)
    const plugin = ImageOptimize({ minBytes: 100, fullMode })
    const plugins = plugin.htmlPlugins!(ctx)
    const attacher = plugins[0] as () => (tree: Root) => Promise<void>
    const transform = attacher()

    const heroImg: Element = {
      type: "element",
      tagName: "img",
      properties: { src: "../cache/hero.png", dataSrc: "hero.png" },
      children: [],
    }
    const webpImg: Element = {
      type: "element",
      tagName: "img",
      properties: { src: "../cache/vostolas.webp" },
      children: [],
    }
    const extImg: Element = {
      type: "element",
      tagName: "img",
      properties: { src: "https://example.com/art.png" },
      children: [],
    }

    const tree: Root = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "div",
          properties: { className: ["lightbox-wrapper"] },
          children: [heroImg],
        },
        webpImg,
        extImg,
      ],
    }

    await transform(tree)
    return { heroImg, webpImg, extImg, plugin, ctx }
  }

  it("sets preview src and data-full-src to .full.webp in webp mode", async () => {
    const { heroImg, webpImg, extImg } = await runHtmlTransform("webp")
    assert.equal(heroImg.properties?.src, "../cache/hero.webp")
    assert.equal(heroImg.properties?.dataSrc, "hero.webp")
    assert.equal(heroImg.properties?.["data-full-src"], "../cache/hero.full.webp")
    assert.equal(webpImg.properties?.["data-full-src"], undefined)
    assert.equal(extImg.properties?.["data-full-src"], undefined)
  })

  it("sets preview src and preserves original raster path in data-full-src in original mode", async () => {
    const { heroImg } = await runHtmlTransform("original")
    assert.equal(heroImg.properties?.src, "../cache/hero.webp")
    assert.equal(heroImg.properties?.["data-full-src"], "../cache/hero.png")
  })

  it("emits valid lightbox upgrade JS in externalResources without loading badge", async () => {
    const { plugin, ctx } = await runHtmlTransform("webp")
    const resources = plugin.externalResources!(ctx)
    assert.ok(resources?.js?.length)
    const jsRes = resources.js[0]
    assert.equal(jsRes?.contentType, "inline")
    const script = jsRes.contentType === "inline" ? jsRes.script : ""
    assert.ok(script.includes("__hdLightboxFullBound"))
    assert.equal(script.includes("Загрузка HD"), false)
    assert.equal(script.includes("hd-lightbox-badge"), false)
    assert.doesNotThrow(() => new Function(script))
  })
})

async function readImageMeta(filePath: string) {
  const buf = await fs.promises.readFile(filePath)
  return sharp(buf).metadata()
}

describe("ImageOptimizeEmitter", () => {
  it("emits both 1200px preview and full-resolution .full.webp in webp mode", async () => {
    const { contentDir, outputDir } = await createTempFixture()
    const ctx = makeBuildCtx(contentDir, outputDir)
    const emitter = ImageOptimizeEmitter({
      minBytes: 100,
      fullMode: "webp",
      baseAssets: Assets(),
    })

    const emitted = await emitter.emit(ctx, [], {} as StaticResources)
    assert.ok(Array.isArray(emitted))

    const previewPath = path.join(outputDir, "cache", "hero.webp")
    const fullPath = path.join(outputDir, "cache", "hero.full.webp")
    const origPath = path.join(outputDir, "cache", "hero.png")

    assert.equal(fs.existsSync(previewPath), true)
    assert.equal(fs.existsSync(fullPath), true)
    assert.equal(fs.existsSync(origPath), false)

    const previewMeta = await readImageMeta(previewPath)
    const fullMeta = await readImageMeta(fullPath)
    assert.equal(previewMeta.format, "webp")
    assert.equal(previewMeta.width, 960)
    assert.equal(previewMeta.height, 1200)
    assert.equal(fullMeta.format, "webp")
    assert.equal(fullMeta.width, 1600)
    assert.equal(fullMeta.height, 2000)

    const normalized = emitted.map((p) => path.resolve(p))
    assert.ok(normalized.includes(path.resolve(previewPath)))
    assert.ok(normalized.includes(path.resolve(fullPath)))
    assert.ok(!normalized.includes(path.resolve(origPath)))
  })

  it("keeps original raster alongside preview and removes stale .full.webp in original mode", async () => {
    const { contentDir, outputDir } = await createTempFixture()
    const ctx = makeBuildCtx(contentDir, outputDir)
    const staleFull = path.join(outputDir, "cache", "hero.full.webp")
    await fs.promises.mkdir(path.dirname(staleFull), { recursive: true })
    await fs.promises.writeFile(staleFull, "stale")

    const emitter = ImageOptimizeEmitter({
      minBytes: 100,
      fullMode: "original",
      baseAssets: Assets(),
    })

    await emitter.emit(ctx, [], {} as StaticResources)

    const previewPath = path.join(outputDir, "cache", "hero.webp")
    const origPath = path.join(outputDir, "cache", "hero.png")
    assert.equal(fs.existsSync(previewPath), true)
    assert.equal(fs.existsSync(origPath), true)
    assert.equal(fs.existsSync(staleFull), false)

    const previewMeta = await readImageMeta(previewPath)
    const origMeta = await readImageMeta(origPath)
    assert.equal(previewMeta.width, 960)
    assert.equal(previewMeta.height, 1200)
    assert.equal(origMeta.width, 1600)
    assert.equal(origMeta.height, 2000)
  })

  it("removes both preview and .full.webp on partialEmit delete", async () => {
    const { contentDir, outputDir } = await createTempFixture()
    const ctx = makeBuildCtx(contentDir, outputDir)
    const emitter = ImageOptimizeEmitter({
      minBytes: 100,
      fullMode: "webp",
      baseAssets: Assets(),
    })

    await emitter.emit(ctx, [], {} as StaticResources)
    const previewPath = path.join(outputDir, "cache", "hero.webp")
    const fullPath = path.join(outputDir, "cache", "hero.full.webp")
    assert.equal(fs.existsSync(previewPath), true)
    assert.equal(fs.existsSync(fullPath), true)

    await fs.promises.rm(path.join(contentDir, "Cache", "hero.png"))
    await emitter.partialEmit!(ctx, [], {} as StaticResources, [
      { type: "delete", path: "Cache/hero.png" as FilePath },
    ])

    assert.equal(fs.existsSync(previewPath), false)
    assert.equal(fs.existsSync(fullPath), false)
  })
})
