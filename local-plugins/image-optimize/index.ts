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

const RASTER_EXT_RE = /\.(png|jpe?g)$/i
const EXTERNAL_URL_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i

export interface ImageOptimizeOptions {
  minBytes?: number
  maxDimension?: number
  quality?: number
}

export interface ImageOptimizeEmitterOptions extends ImageOptimizeOptions {
  baseAssets?: QuartzEmitterPluginInstance
}

interface RasterLookup {
  slugs: Set<string>
  rawPaths: Set<string>
  uniqueBasenames: Set<string>
}

export function toWebpPath(rawPath: string): string {
  const match = rawPath.match(/^([^?#]+)([?#].*)?$/)
  if (!match) return rawPath
  const [, base, suffix = ""] = match
  return `${base.replace(RASTER_EXT_RE, ".webp")}${suffix}`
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

function rewriteImageUrl(raw: string, lookup: RasterLookup): string {
  const trimmed = raw.trim()
  if (!trimmed || EXTERNAL_URL_RE.test(trimmed)) return raw

  const parts = trimmed.match(/^([^?#]+)([?#].*)?$/)
  if (!parts) return raw
  const urlPath = parts[1]
  if (!RASTER_EXT_RE.test(urlPath)) return raw

  let decoded = urlPath
  try {
    decoded = decodeURIComponent(urlPath)
  } catch {
    // Keep undecoded path if percent-encoding is malformed
  }

  const normalized = decoded.replace(/\\/g, "/").toLowerCase()
  const cleanRel = normalized.replace(/^(?:\.\.?\/)+|^\/+/, "")
  if (!cleanRel) return raw

  const matchesSlug =
    lookup.slugs.has(cleanRel) ||
    lookup.rawPaths.has(cleanRel) ||
    Array.from(lookup.slugs).some((slug) => cleanRel.endsWith(`/${slug}`)) ||
    Array.from(lookup.rawPaths).some((rawPath) => cleanRel.endsWith(`/${rawPath}`))

  const cleanBase = path.posix.basename(cleanRel)
  const matchesUniqueBase = !cleanRel.includes("/") && lookup.uniqueBasenames.has(cleanBase)

  if (!matchesSlug && !matchesUniqueBase) return raw
  return toWebpPath(trimmed)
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

export const ImageOptimize: QuartzTransformerPlugin<ImageOptimizeOptions> = (opts) => {
  const minBytes = opts?.minBytes ?? DEFAULT_MIN_BYTES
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
            for (const propName of ["src", "data-src", "dataSrc"] as const) {
              const val = el.properties[propName]
              if (typeof val === "string") {
                const updated = rewriteImageUrl(val, lookup)
                if (updated !== val) {
                  el.properties[propName] = updated
                }
              }
            }
          })
        },
      ]
      return plugins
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

async function convertRasterToPublicWebp(
  directory: string,
  outputDir: string,
  fp: FilePath,
  maxDimension: number,
  quality: number,
): Promise<{ origDest: FilePath; webpDest: FilePath }> {
  const srcFull = path.join(directory, fp)
  const origSlug = slugifyFilePath(fp)
  const webpSlug = toWebpPath(origSlug)
  const origDest = joinSegments(outputDir, origSlug) as FilePath
  const webpDest = joinSegments(outputDir, webpSlug) as FilePath

  const webpBuffer = await sharp(srcFull)
    .rotate()
    .resize({
      width: maxDimension,
      height: maxDimension,
      fit: "inside",
      withoutEnlargement: true,
    })
    .webp({ quality })
    .toBuffer()

  await fs.promises.mkdir(path.dirname(webpDest), { recursive: true })
  await fs.promises.writeFile(webpDest, webpBuffer)
  await fs.promises.rm(origDest, { force: true })

  return { origDest, webpDest }
}

export const ImageOptimizeEmitter: QuartzEmitterPlugin<ImageOptimizeEmitterOptions> = (opts) => {
  const minBytes = opts?.minBytes ?? DEFAULT_MIN_BYTES
  const maxDimension = opts?.maxDimension ?? DEFAULT_MAX_DIMENSION
  const quality = opts?.quality ?? DEFAULT_QUALITY
  const baseAssets = opts?.baseAssets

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
        const { origDest, webpDest } = await convertRasterToPublicWebp(
          ctx.argv.directory,
          ctx.argv.output,
          fp,
          maxDimension,
          quality,
        )
        emitted.delete(origDest)
        emitted.add(webpDest)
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
        const webpDest = joinSegments(ctx.argv.output, toWebpPath(origSlug)) as FilePath

        if (ev.type === "delete" || !largeRasterSet.has(ev.path)) {
          await fs.promises.rm(webpDest, { force: true })
          emitted.delete(webpDest)
          continue
        }

        const { origDest, webpDest: written } = await convertRasterToPublicWebp(
          ctx.argv.directory,
          ctx.argv.output,
          ev.path,
          maxDimension,
          quality,
        )
        emitted.delete(origDest)
        emitted.add(written)
      }

      return Array.from(emitted)
    },
  }
}
