import fs from "fs"
import path from "path"
import sharp from "sharp"
import type { Element, Root, RootContent } from "hast"
import type { PluggableList } from "unified"
import {
  QuartzEmitterPlugin,
  QuartzEmitterPluginInstance,
  QuartzTransformerPlugin,
} from "../../quartz/plugins/types"
import { glob } from "../../quartz/util/glob"
import { FilePath, joinSegments, slugifyFilePath } from "../../quartz/util/path"

export const DEFAULT_MIN_BYTES = 150 * 1024
export const DEFAULT_MAX_DIMENSION = 1200
export const DEFAULT_QUALITY = 82
export const DEFAULT_FULL_QUALITY = 95

export type ImageFullMode = "webp" | "original"
export const DEFAULT_FULL_MODE: ImageFullMode = "webp"

const RASTER_EXT_RE = /\.(png|jpe?g)$/i
const EXTERNAL_URL_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i

export interface ImageOptimizeOptions {
  minBytes?: number
  maxDimension?: number
  quality?: number
  fullQuality?: number
  fullMode?: ImageFullMode
}

export interface ImageOptimizeEmitterOptions extends ImageOptimizeOptions {
  baseAssets?: QuartzEmitterPluginInstance
}

interface RasterLookup {
  slugs: Set<string>
  rawPaths: Set<string>
  uniqueBasenames: Set<string>
}

function replaceRasterExtension(rawPath: string, nextExt: string): string {
  const match = rawPath.match(/^([^?#]+)([?#].*)?$/)
  if (!match) return rawPath
  const [, base, suffix = ""] = match
  return `${base.replace(RASTER_EXT_RE, nextExt)}${suffix}`
}

export function toWebpPath(rawPath: string): string {
  return replaceRasterExtension(rawPath, ".webp")
}

export function toFullWebpPath(rawPath: string): string {
  return replaceRasterExtension(rawPath, ".full.webp")
}

function getIgnoreList(rawPatterns: unknown): string[] {
  if (!Array.isArray(rawPatterns)) return []
  return rawPatterns.filter((p): p is string => typeof p === "string")
}

export async function findLargeRasterAssets(
  directory: string,
  ignorePatterns: string[],
  minBytes = DEFAULT_MIN_BYTES,
): Promise<FilePath[]> {
  const candidates = await glob("**", directory, ["**/*.md", ...ignorePatterns])
  const results: FilePath[] = []

  for (const fp of candidates) {
    if (!RASTER_EXT_RE.test(fp)) continue
    const srcFull = path.join(directory, fp)
    if (fs.existsSync(toWebpPath(srcFull))) continue
    try {
      const stat = await fs.promises.stat(srcFull)
      if (stat.isFile() && stat.size >= minBytes) {
        results.push(fp)
      }
    } catch {
      // Ignore vanished files during incremental watch
    }
  }

  return results.sort()
}

async function buildRasterLookup(
  directory: string,
  ignorePatterns: string[],
  minBytes: number,
): Promise<RasterLookup> {
  const largeRasters = await findLargeRasterAssets(directory, ignorePatterns, minBytes)
  const slugs = new Set<string>()
  const rawPaths = new Set<string>()
  const baseCounts = new Map<string, number>()

  for (const fp of largeRasters) {
    const rawPosix = fp.replace(/\\/g, "/").toLowerCase()
    const slugPosix = slugifyFilePath(fp).toLowerCase()
    rawPaths.add(rawPosix)
    slugs.add(slugPosix)

    const rawBase = path.posix.basename(rawPosix)
    const slugBase = path.posix.basename(slugPosix)
    baseCounts.set(rawBase, (baseCounts.get(rawBase) ?? 0) + 1)
    if (slugBase !== rawBase) {
      baseCounts.set(slugBase, (baseCounts.get(slugBase) ?? 0) + 1)
    }
  }

  const uniqueBasenames = new Set<string>()
  for (const [name, count] of baseCounts) {
    if (count === 1) uniqueBasenames.add(name)
  }

  return { slugs, rawPaths, uniqueBasenames }
}

function resolveRasterTarget(
  raw: string,
  lookup: RasterLookup,
  fullMode: ImageFullMode,
): { preview: string; full: string } | null {
  const trimmed = raw.trim()
  if (!trimmed || EXTERNAL_URL_RE.test(trimmed)) return null

  const parts = trimmed.match(/^([^?#]+)([?#].*)?$/)
  if (!parts) return null
  const urlPath = parts[1]
  if (!RASTER_EXT_RE.test(urlPath)) return null

  let decoded = urlPath
  try {
    decoded = decodeURIComponent(urlPath)
  } catch {
    // Keep undecoded path if percent-encoding is malformed
  }

  const normalized = decoded.replace(/\\/g, "/").toLowerCase()
  const cleanRel = normalized.replace(/^(?:\.\.?\/)+|^\/+/, "")
  if (!cleanRel) return null

  const matchesSlug =
    lookup.slugs.has(cleanRel) ||
    lookup.rawPaths.has(cleanRel) ||
    Array.from(lookup.slugs).some((slug) => cleanRel.endsWith(`/${slug}`)) ||
    Array.from(lookup.rawPaths).some((rawPath) => cleanRel.endsWith(`/${rawPath}`))

  const cleanBase = path.posix.basename(cleanRel)
  const matchesUniqueBase = !cleanRel.includes("/") && lookup.uniqueBasenames.has(cleanBase)

  if (!matchesSlug && !matchesUniqueBase) return null
  return {
    preview: toWebpPath(trimmed),
    full: fullMode === "original" ? trimmed : toFullWebpPath(trimmed),
  }
}

function walkElements(nodes: RootContent[], visitor: (el: Element) => void): void {
  for (const node of nodes) {
    if (node.type !== "element") continue
    visitor(node)
    if (Array.isArray(node.children)) {
      walkElements(node.children, visitor)
    }
  }
}

const lightboxFullScript = `
(function () {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (window.__hdLightboxFullBound) return;
  window.__hdLightboxFullBound = true;

  let activeSeq = 0;
  const loadedFullUrls = new Set();

  function cancelPending() {
    activeSeq += 1;
  }

  function resolveFullUrl(imgEl) {
    const raw = imgEl.getAttribute("data-full-src");
    if (!raw) return "";
    const trimmed = raw.trim();
    if (!trimmed) return "";

    try {
      if (
        trimmed.startsWith("/") ||
        trimmed.startsWith("//") ||
        /^[a-z][a-z0-9+.-]*:/i.test(trimmed)
      ) {
        return new URL(trimmed, window.location.href).href;
      }

      const parts = trimmed.match(/^([^?#]+)([?#].*)?$/);
      const rawPath = parts ? parts[1] : trimmed;
      const suffix = parts && parts[2] ? parts[2] : "";
      const normalized = rawPath.replace(/\\\\/g, "/");
      const slashIdx = normalized.lastIndexOf("/");
      const fileName = slashIdx >= 0 ? normalized.slice(slashIdx + 1) : normalized;
      if (!fileName) return "";

      const base = imgEl.currentSrc || imgEl.src || window.location.href;
      return new URL(fileName + suffix, base).href;
    } catch {
      return "";
    }
  }

  document.addEventListener("click", (e) => {
    const target = e.target;
    if (!target || typeof target.closest !== "function") return;

    const wrapper = target.closest(".lightbox-wrapper");
    if (wrapper) {
      cancelPending();

      const imgEl = wrapper.querySelector(".lightbox-image") || wrapper.querySelector("img");
      const modal = document.querySelector(".lightbox-modal");
      const modalImg = modal ? modal.querySelector("img") : null;
      if (!imgEl || !modal || !modalImg || !modal.classList.contains("active")) return;

      const fullUrl = resolveFullUrl(imgEl);
      if (!fullUrl || fullUrl === modalImg.src) return;

      if (loadedFullUrls.has(fullUrl)) {
        modalImg.src = fullUrl;
        return;
      }

      const seq = activeSeq;
      const loader = new Image();
      loader.decoding = "async";

      const applyLoaded = () => {
        if (seq !== activeSeq || !modal.isConnected || !modal.classList.contains("active")) return;
        loadedFullUrls.add(fullUrl);
        modalImg.src = fullUrl;
      };

      loader.onload = () => {
        if (typeof loader.decode === "function") {
          loader.decode().catch(() => {}).then(applyLoaded);
        } else {
          applyLoaded();
        }
      };

      loader.src = fullUrl;
      return;
    }

    if (
      target.closest(".lightbox-close") ||
      (target.classList && target.classList.contains("lightbox-modal"))
    ) {
      cancelPending();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") cancelPending();
  });

  document.addEventListener("prenav", cancelPending);
  document.addEventListener("nav", cancelPending);
})();
`

/** Rewrites large raster images to preview `.webp` with `data-full-src` and upgrades the lightbox on click. */
export const ImageOptimize: QuartzTransformerPlugin<ImageOptimizeOptions> = (opts) => {
  const minBytes = opts?.minBytes ?? DEFAULT_MIN_BYTES
  const fullMode = opts?.fullMode ?? DEFAULT_FULL_MODE
  let lookupCache: { key: string; at: number; promise: Promise<RasterLookup> } | null = null

  return {
    name: "ImageOptimize",
    htmlPlugins(ctx) {
      const ignorePatterns = getIgnoreList(ctx.cfg.configuration.ignorePatterns)
      const cacheKey = `${ctx.argv.directory}::${minBytes}::${ignorePatterns.join(",")}`

      const getLookup = (): Promise<RasterLookup> => {
        const now = Date.now()
        if (lookupCache && lookupCache.key === cacheKey && now - lookupCache.at < 5000) {
          return lookupCache.promise
        }
        const promise = buildRasterLookup(ctx.argv.directory, ignorePatterns, minBytes)
        lookupCache = { key: cacheKey, at: now, promise }
        return promise
      }

      const plugins: PluggableList = [
        () => async (tree: Root) => {
          const lookup = await getLookup()
          if (lookup.slugs.size === 0) return

          walkElements(tree.children, (el) => {
            if (el.tagName !== "img" || !el.properties) return
            let fullFromSrc = false
            for (const propName of ["src", "data-src", "dataSrc"] as const) {
              const val = el.properties[propName]
              if (typeof val !== "string") continue
              const resolved = resolveRasterTarget(val, lookup, fullMode)
              if (!resolved) continue
              el.properties[propName] = resolved.preview
              if (propName === "src") {
                el.properties["data-full-src"] = resolved.full
                fullFromSrc = true
              } else if (!fullFromSrc && !el.properties["data-full-src"]) {
                el.properties["data-full-src"] = resolved.full
              }
            }
          })
        },
      ]
      return plugins
    },
    externalResources() {
      return {
        js: [
          {
            loadTime: "afterDOMReady",
            contentType: "inline",
            script: lightboxFullScript,
          },
        ],
        additionalHead: [],
      }
    },
  }
}

async function collectEmitted(
  res: Promise<FilePath[]> | AsyncGenerator<FilePath> | null | undefined,
): Promise<FilePath[]> {
  if (!res) return []
  if (Symbol.asyncIterator in res) {
    const out: FilePath[] = []
    for await (const fp of res) {
      out.push(fp)
    }
    return out
  }
  return await res
}

interface EmittedRasterResult {
  emittedFiles: FilePath[]
  removedFiles: FilePath[]
}

function applyRasterResult(emitted: Set<FilePath>, result: EmittedRasterResult): void {
  for (const removed of result.removedFiles) {
    emitted.delete(removed)
  }
  for (const added of result.emittedFiles) {
    emitted.add(added)
  }
}

async function convertRasterToPublicAssets(
  directory: string,
  outputDir: string,
  fp: FilePath,
  options: {
    maxDimension: number
    quality: number
    fullQuality: number
    fullMode: ImageFullMode
  },
): Promise<EmittedRasterResult> {
  const srcFull = path.join(directory, fp)
  const origSlug = slugifyFilePath(fp)
  const previewDest = joinSegments(outputDir, toWebpPath(origSlug)) as FilePath
  const fullWebpDest = joinSegments(outputDir, toFullWebpPath(origSlug)) as FilePath
  const origDest = joinSegments(outputDir, origSlug) as FilePath

  const srcBuffer = await fs.promises.readFile(srcFull)
  await fs.promises.mkdir(path.dirname(previewDest), { recursive: true })

  const previewPromise = sharp(srcBuffer)
    .rotate()
    .resize({
      width: options.maxDimension,
      height: options.maxDimension,
      fit: "inside",
      withoutEnlargement: true,
    })
    .webp({ quality: options.quality })
    .toBuffer()

  if (options.fullMode === "webp") {
    const fullPromise = sharp(srcBuffer)
      .rotate()
      .webp({
        quality: options.fullQuality,
        alphaQuality: 100,
        smartSubsample: true,
      })
      .toBuffer()

    const [previewBuffer, fullBuffer] = await Promise.all([previewPromise, fullPromise])
    await Promise.all([
      fs.promises.writeFile(previewDest, previewBuffer),
      fs.promises.writeFile(fullWebpDest, fullBuffer),
      fs.promises.rm(origDest, { force: true }),
    ])
    return {
      emittedFiles: [previewDest, fullWebpDest],
      removedFiles: [origDest],
    }
  }

  const previewBuffer = await previewPromise
  const writes: Promise<unknown>[] = [
    fs.promises.writeFile(previewDest, previewBuffer),
    fs.promises.rm(fullWebpDest, { force: true }),
  ]
  if (!fs.existsSync(origDest)) {
    writes.push(fs.promises.writeFile(origDest, srcBuffer))
  }
  await Promise.all(writes)

  return {
    emittedFiles: [previewDest, origDest],
    removedFiles: [fullWebpDest],
  }
}

/** Emits preview `.webp` files alongside full-resolution assets (`webp` or `original`). */
export const ImageOptimizeEmitter: QuartzEmitterPlugin<ImageOptimizeEmitterOptions> = (opts) => {
  const minBytes = opts?.minBytes ?? DEFAULT_MIN_BYTES
  const maxDimension = opts?.maxDimension ?? DEFAULT_MAX_DIMENSION
  const quality = opts?.quality ?? DEFAULT_QUALITY
  const fullQuality = opts?.fullQuality ?? DEFAULT_FULL_QUALITY
  const fullMode = opts?.fullMode ?? DEFAULT_FULL_MODE
  const baseAssets = opts?.baseAssets
  const convertOpts = { maxDimension, quality, fullQuality, fullMode }

  return {
    name: "ImageOptimizeEmitter",
    async emit(ctx, content, resources) {
      const emitted = new Set<FilePath>()
      if (baseAssets) {
        for (const p of await collectEmitted(baseAssets.emit(ctx, content, resources))) {
          emitted.add(p)
        }
      }

      const ignorePatterns = getIgnoreList(ctx.cfg.configuration.ignorePatterns)
      const largeRasters = await findLargeRasterAssets(ctx.argv.directory, ignorePatterns, minBytes)

      for (const fp of largeRasters) {
        const result = await convertRasterToPublicAssets(
          ctx.argv.directory,
          ctx.argv.output,
          fp,
          convertOpts,
        )
        applyRasterResult(emitted, result)
      }

      return Array.from(emitted)
    },
    async partialEmit(ctx, content, resources, changeEvents) {
      const emitted = new Set<FilePath>()
      if (baseAssets?.partialEmit) {
        for (const p of await collectEmitted(
          baseAssets.partialEmit(ctx, content, resources, changeEvents),
        )) {
          emitted.add(p)
        }
      }

      const rasterChanges = changeEvents.filter((ev) => RASTER_EXT_RE.test(ev.path))
      if (rasterChanges.length === 0) return Array.from(emitted)

      const ignorePatterns = getIgnoreList(ctx.cfg.configuration.ignorePatterns)
      const largeRasterSet = new Set<string>(
        await findLargeRasterAssets(ctx.argv.directory, ignorePatterns, minBytes),
      )

      for (const ev of rasterChanges) {
        const origSlug = slugifyFilePath(ev.path)
        const previewDest = joinSegments(ctx.argv.output, toWebpPath(origSlug)) as FilePath
        const fullWebpDest = joinSegments(ctx.argv.output, toFullWebpPath(origSlug)) as FilePath

        if (ev.type === "delete" || !largeRasterSet.has(ev.path)) {
          await Promise.all([
            fs.promises.rm(previewDest, { force: true }),
            fs.promises.rm(fullWebpDest, { force: true }),
          ])
          emitted.delete(previewDest)
          emitted.delete(fullWebpDest)
          continue
        }

        const result = await convertRasterToPublicAssets(
          ctx.argv.directory,
          ctx.argv.output,
          ev.path,
          convertOpts,
        )
        applyRasterResult(emitted, result)
      }

      return Array.from(emitted)
    },
  }
}
