import fs from "node:fs"
import path from "node:path"
import type { Element, ElementContent, Root, RootContent } from "hast"
import type { PluggableList } from "unified"
import { QuartzEmitterPlugin, QuartzTransformerPlugin } from "../../quartz/plugins/types"
import { write } from "../../quartz/plugins/emitters/helpers"
import { FilePath, FullSlug, joinSegments, simplifySlug } from "../../quartz/util/path"
import { POPOVER_SCROLL_COOLDOWN_MS } from "../shared/popover-policy"

export interface MentionRef {
  title: string
  slug: string
}

export interface CharacterEntry {
  key: string
  id: string
  slug: string
  name: string
  role: string
  img: string
  imgPos?: string
  isDead: boolean
  match: string
  mentions: MentionRef[]
}

export interface PortraitPositionParseResult {
  objectPosition: string
  cleanAlt: string
}

type AxisToken = {
  axis: "x" | "y" | "pct"
  pct: number
}

const IMAGE_FILE_EXT_RE = /\.(?:png|jpe?g|webp|gif|bmp|svg|avif|jxl)$/i

function formatPct(n: number): string {
  const clamped = Math.min(100, Math.max(0, n))
  return `${Number(clamped.toFixed(2))}%`
}

function parseSingleAxisToken(rawToken: string): AxisToken | null {
  const tok = rawToken.trim().toLowerCase()
  if (!tok) return null

  const pctMatch = tok.match(/^(\d+(?:\.\d+)?)%$/)
  if (pctMatch) {
    const val = Number(pctMatch[1])
    if (Number.isFinite(val) && val >= 0 && val <= 100) {
      return { axis: "pct", pct: val }
    }
    return null
  }

  const stepHMatch = tok.match(/^(\d+(?:\.\d+)?)h$/)
  if (stepHMatch) {
    const step = Number(stepHMatch[1])
    if (Number.isFinite(step) && step >= 0 && step <= 10) {
      return { axis: "y", pct: step * 10 }
    }
    return null
  }

  const stepWMatch = tok.match(/^(\d+(?:\.\d+)?)w$/)
  if (stepWMatch) {
    const step = Number(stepWMatch[1])
    if (Number.isFinite(step) && step >= 0 && step <= 10) {
      return { axis: "x", pct: step * 10 }
    }
    return null
  }

  return null
}

function parsePositionSpec(rawSpec: string): string | null {
  const trimmed = rawSpec.trim()
  if (!trimmed || IMAGE_FILE_EXT_RE.test(trimmed)) return null

  const parts = trimmed
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean)

  if (parts.length === 1) {
    const t = parseSingleAxisToken(parts[0])
    if (!t) return null
    if (t.axis === "x") {
      return `${formatPct(t.pct)} 0%`
    }
    return `50% ${formatPct(t.pct)}`
  }

  if (parts.length === 2) {
    const t1 = parseSingleAxisToken(parts[0])
    const t2 = parseSingleAxisToken(parts[1])
    if (!t1 || !t2) return null

    if (t1.axis === "x" && t2.axis === "x") return null
    if (t1.axis === "y" && t2.axis === "y") return null

    if (t1.axis === "x") {
      return `${formatPct(t1.pct)} ${formatPct(t2.pct)}`
    }
    if (t2.axis === "x") {
      return `${formatPct(t2.pct)} ${formatPct(t1.pct)}`
    }
    if (t1.axis === "y") {
      return `${formatPct(t2.pct)} ${formatPct(t1.pct)}`
    }
    if (t2.axis === "y") {
      return `${formatPct(t1.pct)} ${formatPct(t2.pct)}`
    }
    return `${formatPct(t1.pct)} ${formatPct(t2.pct)}`
  }

  return null
}

/**
 * Parses numeric portrait crop focal position from image alt/parameter text
 * (e.g. `85%`, `8h`, `30% 85%`, `Портрет|90%`).
 */
export function parsePortraitPosition(rawAlt: string): PortraitPositionParseResult | null {
  const trimmed = rawAlt.trim()
  if (!trimmed) return null

  const direct = parsePositionSpec(trimmed)
  if (direct) {
    return { objectPosition: direct, cleanAlt: "" }
  }

  const pipeParts = trimmed.split(/\\?\|/)
  if (pipeParts.length >= 2) {
    const lastPart = pipeParts[pipeParts.length - 1] ?? ""
    const trailingPos = parsePositionSpec(lastPart)
    if (trailingPos) {
      const cleanAlt = pipeParts.slice(0, -1).join("|").trim()
      return { objectPosition: trailingPos, cleanAlt }
    }
  }

  return null
}

const GENERIC_CATEGORY_NAMES = new Set(["духи", "привязанные", "ворон", "лабиринтники", "танцоры"])

export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

export function declineWord(word: string, includePlural = false): string {
  if (word.length < 3) return escapeRegExp(word)

  if (word.endsWith("ия")) {
    return `${escapeRegExp(word.slice(0, -2))}(?:ия|ии|ию|ией|иёй)`
  }
  if (word.endsWith("а")) {
    const prev = word.slice(-2, -1)
    const endings = /[гкхжшчщ]/.test(prev) ? "а|и|е|у|ой|ою" : "а|ы|е|у|ой|ою"
    return `${escapeRegExp(word.slice(0, -1))}(?:${endings})`
  }
  if (includePlural && word.endsWith("ая") && word.length >= 4) {
    return `${escapeRegExp(word.slice(0, -2))}(?:ая|ой|ую|ою|ые|ых|ым|ыми|ие|их|им|ими)`
  }
  if (word.endsWith("я")) {
    return `${escapeRegExp(word.slice(0, -1))}(?:я|и|е|ю|ей|ёй)`
  }
  if (word.endsWith("ий")) {
    return `${escapeRegExp(word.slice(0, -2))}(?:ий|ия|ию|ием|ии)`
  }
  if (word.endsWith("ей")) {
    return `${escapeRegExp(word.slice(0, -2))}(?:ей|ея|ею|еем|ее)`
  }
  if (word.endsWith("ой")) {
    const endings = includePlural
      ? "ой|оя|ою|оем|ое|ого|ому|ым|ом|ые|ых|ыми"
      : "ой|оя|ою|оем|ое|ого|ому|ым|ом"
    return `${escapeRegExp(word.slice(0, -2))}(?:${endings})`
  }
  if (word.endsWith("й")) {
    return `${escapeRegExp(word.slice(0, -1))}(?:й|я|ю|ем|ём|е)`
  }
  if (word.endsWith("ь")) {
    return `${escapeRegExp(word.slice(0, -1))}(?:ь|я|ю|ем|ём|е|и|ью)`
  }
  if (word.endsWith("ец") && word.length >= 4) {
    return `${escapeRegExp(word.slice(0, -2))}(?:ец|еца|ецу|ецом|еце|ца|цу|цом|це)`
  }
  if (includePlural && word.endsWith("ые") && word.length >= 4) {
    return `${escapeRegExp(word.slice(0, -2))}(?:ые|ых|ым|ыми|ый|ого|ому|ом|ая|ой|ую|ое)`
  }
  if (includePlural && word.endsWith("ы") && word.length >= 4) {
    return `${escapeRegExp(word.slice(0, -1))}(?:ы|ов|ам|ами|ах|а|у|ом|е)?`
  }
  if (/[оеиуюэы]$/.test(word)) {
    return escapeRegExp(word)
  }
  return includePlural
    ? `${escapeRegExp(word)}(?:а|у|ом|ём|е|ы|и|ов|ев|ам|ами|ах)?`
    : `${escapeRegExp(word)}(?:а|у|ом|ём|е)?`
}

export function declineToken(token: string, includePlural = false): string {
  const hyphenParts = token.split("-").filter(Boolean)
  if (hyphenParts.length <= 1) return declineWord(token, includePlural)
  let pattern = declineWord(hyphenParts[0], includePlural)
  for (let i = hyphenParts.length - 1; i >= 1; i--) {
    const partPattern = declineWord(hyphenParts[i], includePlural)
    if (i === hyphenParts.length - 1) {
      pattern = `${pattern}(?:-${partPattern})?`
    } else {
      pattern = `${pattern}-${partPattern}`
    }
  }
  return pattern
}

function buildOptionalChain(tokens: string[]): string {
  if (tokens.length === 0) return ""
  const [head, ...tail] = tokens
  return `(?:\\s+${declineToken(head)}${buildOptionalChain(tail)})?`
}

export function buildPhrasePattern(phrase: string, requireAllWords = false): string | null {
  const headPart = phrase.split(",")[0]?.trim() ?? ""
  const words = headPart
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/[^\p{L}\p{N}-]/gu, ""))
    .filter(Boolean)

  if (words.length === 0) return null
  if (words[0].length < 3 && words.length === 1) return null

  if (requireAllWords && words.length >= 2) {
    return words.map((w) => (w.length < 3 ? escapeRegExp(w) : declineToken(w, true))).join("\\s+")
  }

  if (words[0].length < 3 && words.length >= 2) {
    return `${escapeRegExp(words[0])}\\s+${declineToken(words[1])}${buildOptionalChain(words.slice(2))}`
  }
  return `${declineToken(words[0])}${buildOptionalChain(words.slice(1))}`
}

export function buildAliasPattern(rawAlias: string): string | null {
  const trimmed = rawAlias.trim()
  if (!trimmed) return null
  if (trimmed.endsWith("!")) {
    const exact = trimmed.slice(0, -1).trim().toLowerCase().replace(/\s+/g, "\\s+")
    return exact ? exact.split("\\s+").map(escapeRegExp).join("\\s+") : null
  }
  return buildPhrasePattern(trimmed)
}

export function buildMatchPattern(
  rawName: string,
  aliases: string[] = [],
  options: { requireAllWords?: boolean } = {},
): string | null {
  const clean = rawName.replace(/~~/g, "").replace(/💀/g, "").trim()
  const lower = clean.toLowerCase()
  if (!lower || GENERIC_CATEGORY_NAMES.has(lower)) return null

  const requireAllWords = Boolean(options.requireAllWords)
  const patterns: string[] = []
  const primary = buildPhrasePattern(clean, requireAllWords)
  if (primary) patterns.push(primary)

  for (const alias of aliases) {
    const p = buildAliasPattern(alias)
    if (p) patterns.push(p)
  }

  const unique = Array.from(new Set(patterns))
  if (unique.length === 0) return null
  unique.sort((a, b) => b.length - a.length)
  return unique.join("|")
}

function normalizeHeadingKey(raw: string): string {
  return raw
    .replace(/\[\[[^|\]]*\|([^\]]+)\]\]/g, "$1")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/~~|[*_`💀]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
}

export type CharacterMatchMode = "full" | "off"

export interface CharacterMatchDirectives {
  aliases: string[]
  matchMode?: CharacterMatchMode
}

export function extractMatchDirectivesFromMarkdown(
  rawMd: string,
  isPC: boolean,
): Map<string, CharacterMatchDirectives> {
  const map = new Map<string, CharacterMatchDirectives>()
  const lines = rawMd.split(/\r?\n/)
  let inCodeBlock = false
  let currentKey = ""

  for (const line of lines) {
    if (/^(```|~~~)/.test(line.trim())) {
      inCodeBlock = !inCodeBlock
      continue
    }
    if (inCodeBlock) continue

    const headingMatch = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (headingMatch) {
      const level = headingMatch[1].length
      if ((isPC && (level === 2 || level === 3)) || (!isPC && level === 3)) {
        currentKey = normalizeHeadingKey(headingMatch[2])
      } else {
        currentKey = ""
      }
      continue
    }

    if (!currentKey) continue

    for (const commentMatch of line.matchAll(/%%([\s\S]*?)%%/g)) {
      const body = commentMatch[1]
      const trimmed = body.trim()
      const existing = map.get(currentKey) ?? { aliases: [] }
      let changed = false

      const matchField = body.match(/match\s*:\s*(full|off|none)\b/i)
      if (matchField) {
        existing.matchMode = matchField[1].toLowerCase() === "full" ? "full" : "off"
        changed = true
      } else if (/^full-match$/i.test(trimmed)) {
        existing.matchMode = "full"
        changed = true
      } else if (/^no-match$/i.test(trimmed)) {
        existing.matchMode = "off"
        changed = true
      }

      const aliasField = body.match(/aliases?\s*:\s*(.+)/i)
      if (aliasField) {
        const items = aliasField[1]
          .split(/[,;]/)
          .map((s) => s.trim())
          .filter(Boolean)
        if (items.length > 0) {
          existing.aliases.push(...items)
          changed = true
        }
      }

      if (changed) {
        map.set(currentKey, existing)
      }
    }
  }

  return map
}

export function extractAliasesFromMarkdown(rawMd: string, isPC: boolean): Map<string, string[]> {
  const aliasesMap = new Map<string, string[]>()
  for (const [key, directive] of extractMatchDirectivesFromMarkdown(rawMd, isPC)) {
    if (directive.aliases.length > 0) {
      aliasesMap.set(key, directive.aliases)
    }
  }
  return aliasesMap
}

function isElement(node: RootContent | Root): node is Element {
  return node.type === "element"
}

function getClasses(el: Element): string[] {
  const cls = el.properties?.className
  if (Array.isArray(cls)) return cls.filter((c): c is string => typeof c === "string")
  if (typeof cls === "string") return (cls as string).split(/\s+/).filter(Boolean)
  return []
}

function hastText(node: RootContent | Root, skipMedia = false): string {
  if (node.type === "text") return node.value
  if (!isElement(node)) return ""
  const classes = getClasses(node)
  if (
    classes.includes("heading-collapse-indicator") ||
    classes.includes("svg-icon") ||
    classes.includes("right-triangle")
  ) {
    return ""
  }
  if (node.tagName === "a" && node.properties?.role === "anchor") return ""
  if (
    skipMedia &&
    (node.tagName === "img" ||
      classes.includes("lightbox-wrapper") ||
      classes.includes("internal-embed"))
  ) {
    return ""
  }
  return node.children.map((c) => hastText(c, skipMedia)).join("")
}

function findFirstElement(
  node: RootContent | Root,
  pred: (el: Element) => boolean,
): Element | null {
  if (isElement(node)) {
    if (pred(node)) return node
    for (const child of node.children) {
      const found = findFirstElement(child, pred)
      if (found) return found
    }
  } else if (node.type === "root") {
    for (const child of node.children) {
      const found = findFirstElement(child, pred)
      if (found) return found
    }
  }
  return null
}

function unwrapHeadingBlock(el: Element, isPC: boolean): Element | null {
  const tags = isPC ? ["h2", "h3"] : ["h3"]
  if (tags.includes(el.tagName)) return el
  if (el.tagName === "div") {
    const classes = getClasses(el)
    if (classes.some((c) => c.startsWith("el-h"))) {
      return findFirstElement(el, (c) => tags.includes(c.tagName))
    }
  }
  return null
}

function isAnyHeadingBlock(el: Element): boolean {
  if (["h1", "h2", "h3", "h4", "h5", "h6"].includes(el.tagName)) return true
  if (el.tagName === "div") {
    const classes = getClasses(el)
    if (classes.some((c) => c.startsWith("el-h"))) return true
    return (
      findFirstElement(el, (c) => ["h1", "h2", "h3", "h4", "h5", "h6"].includes(c.tagName)) !== null
    )
  }
  return false
}

function normalizeRootAssetUrl(pageSlug: string, rawSrc: string): string {
  if (/^(https?:)?\/\//i.test(rawSrc) || rawSrc.startsWith("data:")) return rawSrc
  if (rawSrc.startsWith("/")) return rawSrc.slice(1)
  const dir = path.posix.dirname(pageSlug)
  const joined = dir === "." ? rawSrc : path.posix.join(dir, rawSrc)
  return path.posix.normalize(joined).replace(/^(\.\.\/)+/, "")
}

function walkGalleryElements(
  nodes: Array<RootContent | ElementContent>,
  visitor: (el: Element) => void,
): void {
  for (const node of nodes) {
    if (node.type !== "element") continue
    visitor(node)
    if (Array.isArray(node.children) && node.children.length > 0) {
      walkGalleryElements(node.children, visitor)
    }
  }
}

/** Applies `--portrait-pos` and `data-portrait-pos` to gallery `<img>` nodes with position parameters. */
export function applyGalleryPortraitPositions(tree: Root): void {
  walkGalleryElements(tree.children, (el) => {
    if (!el.properties) return

    if (el.tagName === "span" && getClasses(el).includes("internal-embed")) {
      const spanAlt = typeof el.properties.alt === "string" ? el.properties.alt : ""
      const spanSrc = typeof el.properties.src === "string" ? el.properties.src : ""
      if (spanAlt && spanAlt !== spanSrc) {
        const parsed = parsePortraitPosition(spanAlt)
        if (parsed) {
          el.properties.alt = parsed.cleanAlt
        }
      }
      return
    }

    if (el.tagName !== "img") return
    if (typeof el.properties["data-portrait-pos"] === "string") return

    const rawAlt =
      typeof el.properties.alt === "string"
        ? el.properties.alt
        : typeof el.properties["data-alt"] === "string"
          ? el.properties["data-alt"]
          : ""
    if (!rawAlt) return

    const parsed = parsePortraitPosition(rawAlt)
    if (!parsed) return

    const existingStyle = typeof el.properties.style === "string" ? el.properties.style.trim() : ""
    const posRule = `--portrait-pos: ${parsed.objectPosition};`
    el.properties.style = existingStyle
      ? `${existingStyle.replace(/;?\s*$/, ";")} ${posRule}`
      : posRule
    el.properties["data-portrait-pos"] = parsed.objectPosition
    el.properties.alt = parsed.cleanAlt
    if ("data-alt" in el.properties) {
      el.properties["data-alt"] = parsed.cleanAlt
    }
  })
}

export function extractCharactersFromGallery(
  tree: Root,
  pageSlug: string,
  isPC: boolean,
  directivesByHeading: Map<string, CharacterMatchDirectives | string[]> = new Map(),
): CharacterEntry[] {
  applyGalleryPortraitPositions(tree)
  const entries: CharacterEntry[] = []
  const topElements = tree.children.filter(isElement)

  for (let i = 0; i < topElements.length; i++) {
    const h = unwrapHeadingBlock(topElements[i], isPC)
    if (!h) continue

    const id = typeof h.properties?.id === "string" ? h.properties.id : ""
    if (!id) continue

    const rawName = hastText(h).trim()
    const cleanName = rawName.replace(/~~/g, "").trim()
    if (!cleanName) continue
    const rawDirective = directivesByHeading.get(normalizeHeadingKey(cleanName))
    const aliases = Array.isArray(rawDirective) ? rawDirective : (rawDirective?.aliases ?? [])
    const matchMode = Array.isArray(rawDirective) ? undefined : rawDirective?.matchMode
    const match =
      matchMode === "off"
        ? null
        : buildMatchPattern(cleanName, aliases, { requireAllWords: matchMode === "full" })

    let img = ""
    let imgPos = ""
    const roleParts: string[] = []
    let hasStrikeInBody = false

    let j = i + 1
    while (j < topElements.length && !isAnyHeadingBlock(topElements[j])) {
      const block = topElements[j]
      if (!img) {
        const imgEl = findFirstElement(block, (el) => el.tagName === "img")
        const src = typeof imgEl?.properties?.src === "string" ? imgEl.properties.src : ""
        if (src) {
          img = normalizeRootAssetUrl(pageSlug, src)
          imgPos =
            typeof imgEl?.properties?.["data-portrait-pos"] === "string"
              ? imgEl.properties["data-portrait-pos"]
              : ""
        }
      }
      const text = hastText(block, true).trim()
      if (text) roleParts.push(text)
      if (findFirstElement(block, (el) => el.tagName === "del" || el.tagName === "s")) {
        hasStrikeInBody = true
      }
      j++
    }

    const role = roleParts.join(" · ")
    const roleLower = role.toLowerCase()
    const isDead =
      hasStrikeInBody ||
      findFirstElement(h, (el) => el.tagName === "del" || el.tagName === "s") !== null ||
      rawName.includes("~~") ||
      rawName.includes("💀") ||
      roleLower.includes("погиб") ||
      roleLower.includes("мертв") ||
      roleLower.includes("мёртв")

    if (match) {
      entries.push({
        key: `${pageSlug}#${id}`,
        id,
        slug: pageSlug,
        name: cleanName,
        role,
        img,
        ...(imgPos ? { imgPos } : {}),
        isDead,
        match,
        mentions: [],
      })
    }
  }

  return entries
}

function addClasses(el: Element, ...toAdd: string[]): void {
  const merged = Array.from(new Set([...getClasses(el), ...toAdd]))
  el.properties = { ...(el.properties || {}), className: merged }
}

function trimEdgeBreaksAndSpace(el: Element): void {
  while (el.children.length > 0) {
    const first = el.children[0]
    if (first.type === "text" && first.value.trim() === "") {
      el.children.shift()
      continue
    }
    if (first.type === "element" && first.tagName === "br") {
      el.children.shift()
      continue
    }
    break
  }
  while (el.children.length > 0) {
    const last = el.children[el.children.length - 1]
    if (last.type === "text" && last.value.trim() === "") {
      el.children.pop()
      continue
    }
    if (last.type === "element" && last.tagName === "br") {
      el.children.pop()
      continue
    }
    break
  }
}

function extractImagesAndClean(node: ElementContent, outImages: Element[]): ElementContent | null {
  if (node.type !== "element") return node
  const classes = getClasses(node)
  if (classes.includes("lightbox-wrapper") || node.tagName === "img") {
    outImages.push(node)
    return null
  }

  const nextChildren: ElementContent[] = []
  for (const child of node.children) {
    const cleaned = extractImagesAndClean(child, outImages)
    if (cleaned !== null) {
      nextChildren.push(cleaned)
    }
  }
  node.children = nextChildren

  if (node.tagName === "span" && classes.includes("internal-embed")) {
    const hasImg = findFirstElement(node, (c) => c.tagName === "img") !== null
    if (!hasImg && hastText(node, true).trim() === "") {
      return null
    }
  }

  if (node.tagName === "p") {
    trimEdgeBreaksAndSpace(node)
  }

  return node
}

function collectParagraphs(node: Element): Element[] {
  if (node.tagName === "p") return [node]
  const out: Element[] = []
  for (const child of node.children) {
    if (isElement(child)) {
      if (getClasses(child).includes("lightbox-wrapper")) continue
      out.push(...collectParagraphs(child))
    }
  }
  return out
}

function cleanHeadingChildren(children: ElementContent[], removeStrike: boolean): ElementContent[] {
  const out: ElementContent[] = []
  for (const child of children) {
    if (child.type === "text") {
      const value = removeStrike ? child.value.replace(/~~/g, "") : child.value
      if (value) out.push({ type: "text", value })
      continue
    }
    if (!isElement(child)) {
      out.push(child)
      continue
    }
    const classes = getClasses(child)
    if (
      (child.tagName === "a" && child.properties?.role === "anchor") ||
      classes.includes("heading-collapse-indicator") ||
      classes.includes("svg-icon") ||
      classes.includes("right-triangle")
    ) {
      continue
    }
    const cleanedChildren = cleanHeadingChildren(child.children, removeStrike)
    if (removeStrike && (child.tagName === "del" || child.tagName === "s")) {
      out.push(...cleanedChildren)
      continue
    }
    child.children = cleanedChildren
    out.push(child)
  }
  return out
}

function getCssClassList(fm: Record<string, unknown> | undefined): string[] {
  const rawCss = fm?.cssclasses
  if (Array.isArray(rawCss)) return rawCss.map((c: unknown) => String(c))
  if (typeof rawCss === "string") return [rawCss]
  return []
}

/** Transforms gallery headings and portraits in HAST into `.npc-grid` / `.npc-card` layout. */
export function transformCharacterGalleryTree(tree: Root, isPC: boolean): void {
  applyGalleryPortraitPositions(tree)
  const topElements = tree.children.filter(isElement)
  const newChildren: RootContent[] = []
  let currentGrid: Element | null = null
  let isResting = false
  let isCompanion = false

  for (let i = 0; i < topElements.length; i++) {
    const block = topElements[i]
    const h = unwrapHeadingBlock(block, isPC)

    if (!h) {
      if (isAnyHeadingBlock(block)) {
        currentGrid = null
        newChildren.push(block)
        if (isPC) {
          const hEl = ["h1", "h2"].includes(block.tagName)
            ? block
            : findFirstElement(block, (c) => c.tagName === "h1" || c.tagName === "h2")
          if (hEl) {
            const hid = String(hEl.properties?.id || "").toLowerCase()
            const htxt = hastText(hEl).toLowerCase()
            isResting =
              hid.includes("адыха") ||
              hid.includes("отдыха") ||
              hid.includes("запас") ||
              htxt.includes("адыха") ||
              htxt.includes("отдыха") ||
              htxt.includes("запас") ||
              hid.includes("reserve") ||
              hid.includes("rest")
            isCompanion =
              hid.includes("спутник") ||
              htxt.includes("спутник") ||
              hid.includes("companion") ||
              hid.includes("familiar") ||
              htxt.includes("фамильяр") ||
              htxt.includes("питомец")
          }
        }
      } else if (
        hastText(block, true).trim().length > 0 ||
        findFirstElement(block, (c) => c.tagName === "img") !== null
      ) {
        currentGrid = null
        newChildren.push(block)
      }
      continue
    }

    const items: Element[] = []
    const descEls: Element[] = []

    let j = i + 1
    while (j < topElements.length && !isAnyHeadingBlock(topElements[j])) {
      const sibling = topElements[j]
      extractImagesAndClean(sibling, items)

      const paragraphs = collectParagraphs(sibling)
      if (paragraphs.length > 0) {
        for (const p of paragraphs) {
          trimEdgeBreaksAndSpace(p)
          if (hastText(p, true).trim().length > 0) {
            p.properties = { ...(p.properties || {}), className: ["npc-desc"] }
            descEls.push(p)
          }
        }
      } else {
        const text = hastText(sibling, true).trim()
        if (text.length > 0) {
          sibling.properties = { ...(sibling.properties || {}), className: ["npc-desc"] }
          descEls.push(sibling)
        }
      }
      j++
    }
    i = j - 1

    const rawName = hastText(h).trim()
    if (!rawName) continue

    const isDead =
      findFirstElement(h, (el) => el.tagName === "del" || el.tagName === "s") !== null ||
      rawName.includes("~~") ||
      rawName.includes("💀") ||
      descEls.some(
        (el) =>
          findFirstElement(el, (c) => c.tagName === "del" || c.tagName === "s") !== null ||
          hastText(el, true).includes("~~") ||
          /погиб|мертв|мёртв/i.test(hastText(el, true)),
      )

    h.children = cleanHeadingChildren(h.children, isDead)

    let portraitEl: Element
    if (items.length === 0) {
      portraitEl = {
        type: "element",
        tagName: "div",
        properties: { className: ["npc-portrait", "npc-portrait-placeholder"] },
        children: [
          {
            type: "element",
            tagName: "span",
            properties: {},
            children: [{ type: "text", value: "?" }],
          },
        ],
      }
    } else if (items.length === 1) {
      portraitEl = {
        type: "element",
        tagName: "div",
        properties: { className: ["npc-portrait"] },
        children: [items[0]],
      }
    } else {
      items.forEach((item, idx) => {
        if (idx === 0) addClasses(item, "carousel-slide", "active")
        else addClasses(item, "carousel-slide")
      })

      const controls: Element = {
        type: "element",
        tagName: "div",
        properties: { className: ["carousel-controls"] },
        children: [
          {
            type: "element",
            tagName: "button",
            properties: {
              type: "button",
              className: ["carousel-arrow", "prev"],
              "aria-label": "Предыдущее",
            },
            children: [{ type: "text", value: "\u2039" }],
          },
          {
            type: "element",
            tagName: "span",
            properties: { className: ["carousel-badge"] },
            children: [{ type: "text", value: `1 / ${items.length}` }],
          },
          {
            type: "element",
            tagName: "button",
            properties: {
              type: "button",
              className: ["carousel-arrow", "next"],
              "aria-label": "Следующее",
            },
            children: [{ type: "text", value: "\u203a" }],
          },
        ],
      }

      portraitEl = {
        type: "element",
        tagName: "div",
        properties: { className: ["npc-carousel"] },
        children: [...items, controls],
      }
    }

    const cardClasses = ["npc-card"]
    if (isCompanion) cardClasses.push("pc-companion")
    if (isResting) cardClasses.push("pc-resting")
    if (isDead) cardClasses.push("is-dead")

    const id = typeof h.properties?.id === "string" ? h.properties.id : ""
    const card: Element = {
      type: "element",
      tagName: "div",
      properties: {
        className: cardClasses,
        "data-target-card": "true",
        ...(id ? { "data-char-id": id, "data-anchor-id": id } : {}),
      },
      children: [portraitEl, h, ...descEls],
    }

    if (!currentGrid) {
      currentGrid = {
        type: "element",
        tagName: "div",
        properties: {
          className: isCompanion ? ["npc-grid", "companion-grid"] : ["npc-grid"],
        },
        children: [],
      }
      newChildren.push(currentGrid)
    }

    currentGrid.children.push(card)
  }

  tree.children = newChildren
}

export const CharacterGalleryEmitter: QuartzEmitterPlugin = () => {
  const buildAndEmit = async (
    ctx: Parameters<QuartzEmitterPlugin>[0] extends never ? never : any,
    content: any[],
  ): Promise<FilePath[]> => {
    const characters: CharacterEntry[] = []

    for (const [tree, vfile] of content) {
      const fm = vfile.data?.frontmatter
      const cssList = getCssClassList(fm)
      const isNpc = cssList.includes("npc-gallery")
      const isPc = cssList.includes("pc-gallery")
      if (!isNpc && !isPc) continue

      const preExtracted = (vfile.data as Record<string, unknown> | undefined)?.hdCharacters
      if (Array.isArray(preExtracted)) {
        for (const entry of preExtracted as CharacterEntry[]) {
          characters.push({ ...entry, mentions: [] })
        }
        continue
      }

      let directivesByHeading = new Map<string, CharacterMatchDirectives>()
      const filePath = typeof vfile.data?.filePath === "string" ? vfile.data.filePath : ""
      if (filePath) {
        try {
          const rawMd = fs.readFileSync(filePath, "utf8")
          directivesByHeading = extractMatchDirectivesFromMarkdown(rawMd, isPc)
        } catch {
          // Ignore unreadable paths; decline name from heading alone
        }
      }

      const slug = simplifySlug(vfile.data.slug as FullSlug)
      characters.push(
        ...extractCharactersFromGallery(tree as Root, slug, isPc, directivesByHeading),
      )
    }

    const compiled = characters.map((char) => ({
      char,
      regex: new RegExp(`(?<![\\p{L}\\p{N}_])(?:${char.match})(?![\\p{L}\\p{N}_])`, "iu"),
    }))

    for (const [tree, vfile] of content) {
      const fm = vfile.data?.frontmatter
      if (vfile.data?.unlisted || fm?.password || fm?.draft) continue

      const cssList = getCssClassList(fm)
      if (cssList.includes("npc-gallery") || cssList.includes("pc-gallery")) continue

      const rawSlug = String(vfile.data?.slug ?? "")
      const slug = simplifySlug(vfile.data.slug as FullSlug)
      if (
        !vfile.data?.filePath ||
        slug === "index" ||
        slug.endsWith("/") ||
        rawSlug.endsWith("/index") ||
        slug.startsWith("правила/") ||
        slug.startsWith("tags/")
      )
        continue

      const title = String(fm?.title ?? vfile.data?.slug ?? slug)
      const plainText =
        typeof vfile.data?.text === "string" ? vfile.data.text : hastText(tree as Root)

      for (const { char, regex } of compiled) {
        if (regex.test(plainText)) {
          char.mentions.push({ title, slug })
        } else if (regex.test(title)) {
          char.mentions.push({ title, slug })
        }
      }
    }

    for (const char of characters) {
      char.mentions.sort((a, b) => a.title.localeCompare(b.title, "ru"))
    }

    const payload = JSON.stringify({ characters })
    const out = await write({
      ctx,
      slug: joinSegments("static", "character-index") as FullSlug,
      ext: ".json",
      content: payload,
    })
    return [out]
  }

  return {
    name: "CharacterGalleryEmitter",
    emit: (ctx, content) => buildAndEmit(ctx, content),
    partialEmit: (ctx, content) => buildAndEmit(ctx, content),
  }
}

const characterGalleryCSS = `
.char-ref {
  color: inherit !important;
  font-style: inherit !important;
  text-decoration: none !important;
  border-bottom: 1px dotted var(--manor-gold) !important;
  padding: 0 1px !important;
  cursor: pointer;
  transition: color 0.15s ease, border-color 0.15s ease, background-color 0.15s ease;
}

.char-ref:hover,
.char-ref:focus-visible {
  color: var(--manor-red) !important;
  border-bottom-style: solid !important;
  background-color: var(--highlight) !important;
  outline: none;
}

.char-floating-card,
.char-mentions-popover {
  position: fixed;
  z-index: 10050;
  background: var(--light);
  border: 1px solid var(--manor-gold-soft);
  border-radius: 10px;
  box-shadow: 0 14px 36px rgba(18, 8, 4, 0.35);
  color: var(--darkgray);
  opacity: 0;
  pointer-events: none;
  transform: translateY(4px);
  transition: opacity 0.16s ease, transform 0.16s ease;
  box-sizing: border-box;
}

.char-floating-card.is-open,
.char-mentions-popover.is-open {
  opacity: 1;
  pointer-events: auto;
  transform: translateY(0);
}

.char-floating-card {
  width: 240px;
  padding: 0.65rem;
  text-align: center;
}

.char-floating-card img {
  width: 100%;
  max-height: 200px;
  object-fit: cover;
  object-position: var(--portrait-pos, top center);
  border-radius: 6px;
  border: 1px solid var(--manor-gold-soft);
  display: block;
  margin: 0 0 0.5rem 0;
}

.char-floating-placeholder {
  width: 100%;
  height: 140px;
  border-radius: 6px;
  border: 1px dashed var(--manor-gold-soft);
  background: rgba(176, 142, 74, 0.08);
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: var(--headerFont);
  font-size: 2.8rem;
  font-weight: 700;
  color: var(--manor-gold);
  margin: 0 0 0.5rem 0;
  user-select: none;
  box-sizing: border-box;
}

.npc-portrait-placeholder {
  width: 100%;
  height: 260px;
  border-radius: 90px 90px 6px 6px;
  border: 1.5px dashed var(--manor-gold-soft);
  background: rgba(176, 142, 74, 0.08);
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: var(--headerFont);
  font-size: 3.8rem;
  font-weight: 700;
  color: var(--manor-gold);
  margin-bottom: 0.7rem;
  user-select: none;
  box-sizing: border-box;
  transition: border-color 0.25s ease, color 0.25s ease, background 0.25s ease;
}

.npc-card:hover .npc-portrait-placeholder {
  border-color: var(--manor-gold);
  background: rgba(176, 142, 74, 0.13);
}

.npc-card.is-dead .npc-portrait-placeholder {
  color: rgba(160, 120, 120, 0.75);
  border-color: rgba(130, 20, 25, 0.65);
}

.char-floating-card.is-dead img,
.char-floating-card.is-dead .char-floating-placeholder {
  filter: grayscale(88%) contrast(1.08) brightness(0.76);
  border-color: rgba(130, 20, 25, 0.65);
}

.char-floating-name {
  font-family: var(--headerFont);
  font-size: 0.95rem;
  font-weight: 700;
  color: var(--manor-red);
  line-height: 1.25;
}

.char-floating-role {
  margin-top: 0.2rem;
  font-style: italic;
  font-size: 0.8rem;
  color: var(--manor-green);
  line-height: 1.3;
}

.char-floating-dead {
  display: inline-block;
  margin-top: 0.35rem;
  padding: 1px 8px;
  font-size: 0.68rem;
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--manor-red);
  border: 1px solid var(--manor-red-soft);
  border-radius: 999px;
}

.char-mentions-popover {
  width: 250px;
  max-width: calc(100vw - 24px);
  padding: 0.65rem 0.75rem;
  text-align: left;
  overscroll-behavior: contain;
}

.char-mentions-popover.is-pinned {
  border-color: var(--manor-gold);
  box-shadow: 0 18px 44px rgba(18, 8, 4, 0.45);
}

.char-mentions-close {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 22px;
  height: 22px;
  padding: 0;
  display: none;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--darkgray);
  opacity: 0.7;
  font-size: 1rem;
  line-height: 1;
  cursor: pointer;
}

.char-mentions-popover.is-pinned .char-mentions-close {
  display: inline-flex;
}

.char-mentions-close:hover {
  opacity: 1;
  color: var(--manor-red);
  background: rgba(160, 47, 57, 0.14);
}

.char-mentions-popover.is-pinned .char-mentions-title {
  padding-right: 22px;
}

.char-mentions-title {
  font-family: var(--headerFont);
  font-size: 0.78rem;
  letter-spacing: 0.06em;
  color: var(--manor-red);
  padding-bottom: 0.35rem;
  margin-bottom: 0.4rem;
  border-bottom: 1px solid var(--manor-gold-soft);
}

.char-mentions-list {
  list-style: none !important;
  margin: 0 !important;
  padding: 0 !important;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  max-height: 220px;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.char-mentions-list li {
  margin: 0 !important;
  padding: 0 !important;
}

.char-mentions-list a {
  display: block;
  padding: 0.25rem 0.4rem;
  border-radius: 5px;
  font-size: 0.82rem;
  line-height: 1.3;
  color: var(--darkgray);
  text-decoration: none;
  border-bottom: none !important;
  font-style: normal !important;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.char-mentions-list a:hover {
  background: var(--highlight);
  color: var(--manor-red);
}

@media (hover: none) {
  .char-mentions-popover {
    max-width: 280px;
  }
}

article.npc-gallery .npc-card h2,
article.npc-gallery .npc-card h3,
article.pc-gallery .npc-card h2,
article.pc-gallery .npc-card h3 {
  scroll-margin-top: 320px;
}

article.npc-gallery .npc-card.is-target-highlight .npc-portrait img,
article.npc-gallery .npc-card.is-target-highlight .npc-portrait-placeholder,
article.pc-gallery .npc-card.is-target-highlight .npc-portrait img,
article.pc-gallery .npc-card.is-target-highlight .npc-portrait-placeholder {
  border-color: #e6c15a !important;
}
`

const characterGalleryScript = `
function initCharacterCarousels() {
  if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return;
  const carousels = document.querySelectorAll("article.npc-gallery .npc-carousel, article.pc-gallery .npc-carousel");
  if (carousels.length === 0) return;

  carousels.forEach(carousel => {
    if (carousel.dataset.carouselBound === "true") return;
    carousel.dataset.carouselBound = "true";

    const items = Array.from(carousel.querySelectorAll(".carousel-slide"));
    const prevBtn = carousel.querySelector(".carousel-arrow.prev");
    const nextBtn = carousel.querySelector(".carousel-arrow.next");
    const badge = carousel.querySelector(".carousel-badge");
    if (items.length <= 1 || !prevBtn || !nextBtn || !badge) return;

    let currentIdx = Math.max(0, items.findIndex(el => el.classList.contains("active")));

    function updateSlide(newIdx) {
      items[currentIdx].classList.remove("active");
      currentIdx = (newIdx + items.length) % items.length;
      items[currentIdx].classList.add("active");
      badge.textContent = (currentIdx + 1) + " / " + items.length;
    }

    prevBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      updateSlide(currentIdx - 1);
    });

    nextBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      updateSlide(currentIdx + 1);
    });
  });

  if (typeof window.__hdFocusTarget === "function") {
    window.__hdFocusTarget();
  }
}

function getBaseUrl() {
  if (typeof window !== "undefined" && window.quartzStaticUrl) {
    return String(window.quartzStaticUrl).replace(/static\\/?$/, "");
  }
  return "/";
}

function loadCharacterIndex() {
  if (typeof window === "undefined" || typeof fetch !== "function") return Promise.resolve(null);
  if (window.__hdCharIndexPromise) return window.__hdCharIndexPromise;
  const staticUrl = window.quartzStaticUrl || "/static/";
  const url = staticUrl.replace(/\\/?$/, "/") + "character-index.json";
  window.__hdCharIndexPromise = fetch(url)
    .then(r => (r.ok ? r.json() : null))
    .catch(() => null);
  return window.__hdCharIndexPromise;
}

function getCompiledCharacters(characters) {
  if (Array.isArray(window.__hdCharCompiled) && window.__hdCharCompiledSource === characters) {
    return window.__hdCharCompiled;
  }
  const compiled = characters.map(c => ({
    char: c,
    regex: new RegExp("(?<![\\\\p{L}\\\\p{N}_])(" + c.match + ")(?![\\\\p{L}\\\\p{N}_])", "iu"),
  }));
  window.__hdCharCompiledSource = characters;
  window.__hdCharCompiled = compiled;
  return compiled;
}

function navigateToUrl(href, e) {
  if (typeof window !== "undefined" && typeof window.spaNavigate === "function" && e && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
    e.preventDefault();
    try {
      window.spaNavigate(new URL(href, window.location.href));
    } catch {
      window.location.assign(href);
    }
  }
}

function positionFloatingNear(el, anchorRect, preferSide) {
  const pad = 10;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const elRect = el.getBoundingClientRect();
  let left;
  let top;

  if (preferSide === "beside") {
    const rightSpace = vw - anchorRect.right - pad;
    const leftSpace = anchorRect.left - pad;
    if (rightSpace >= elRect.width + 8) {
      left = anchorRect.right + 8;
    } else if (leftSpace >= elRect.width + 8) {
      left = anchorRect.left - elRect.width - 8;
    } else {
      left = Math.max(pad, Math.min(vw - elRect.width - pad, anchorRect.left));
    }
    top = Math.max(pad, Math.min(vh - elRect.height - pad, anchorRect.top + 8));
  } else {
    left = Math.max(pad, Math.min(vw - elRect.width - pad, anchorRect.left));
    const belowSpace = vh - anchorRect.bottom - pad;
    if (belowSpace >= elRect.height + 8) {
      top = anchorRect.bottom + 8;
    } else {
      top = Math.max(pad, anchorRect.top - elRect.height - 8);
    }
  }

  el.style.left = Math.round(left) + "px";
  el.style.top = Math.round(top) + "px";
}

function normalizePageSlug(raw) {
  return String(raw || "")
    .replace(/^\\/+|\\/+$/g, "")
    .replace(/\\/index$/i, "")
    .replace(/\\.html$/i, "")
    .toLowerCase();
}

function getTargetElement(target) {
  if (!target) return null;
  if (target.nodeType === 1) return target;
  return target.parentElement || null;
}

function isHoverSuppressedByScroll() {
  const last = window.__hdLastPageScrollAt || 0;
  return last > 0 && Date.now() - last < ${POPOVER_SCROLL_COOLDOWN_MS};
}

function shouldClosePinnedOnScroll(anchorRect, startTop, startLeft) {
  const vh = window.innerHeight;
  const vw = window.innerWidth;
  const maxDrift = Math.min(180, Math.max(110, vh * 0.22));
  if (Math.hypot(anchorRect.top - startTop, anchorRect.left - startLeft) > maxDrift) return true;
  if (anchorRect.bottom < 64 || anchorRect.top > vh - 48) return true;
  if (anchorRect.right < 24 || anchorRect.left > vw - 24) return true;
  if (anchorRect.height > 0) {
    const visibleTop = Math.max(0, anchorRect.top);
    const visibleBottom = Math.min(vh, anchorRect.bottom);
    if (Math.max(0, visibleBottom - visibleTop) / anchorRect.height < 0.35) return true;
  }
  return false;
}

function closeOtherPopovers(source) {
  document.querySelectorAll(".popover.active-popover").forEach(p => p.classList.remove("active-popover"));
  document.dispatchEvent(new CustomEvent("hd:close-popovers", { detail: { source } }));
}

function getSharedMentionsPop() {
  let pop = document.querySelector(".char-mentions-popover");
  if (!pop) {
    pop = document.createElement("div");
    pop.className = "char-mentions-popover";
    document.body.appendChild(pop);
  }
  if (!window.__hdCharMentionsState) {
    const state = {
      el: pop,
      hideTimer: null,
      repositionRaf: null,
      activeCard: null,
      isPinned: false,
      startTop: 0,
      startLeft: 0,
      closePop: () => {
        clearTimeout(state.hideTimer);
        state.hideTimer = null;
        if (state.repositionRaf !== null) {
          cancelAnimationFrame(state.repositionRaf);
          state.repositionRaf = null;
        }
        if (state.el) {
          state.el.classList.remove("is-open", "is-pinned");
        }
        document.querySelectorAll(".char-mentions-popover.is-open").forEach((el) => {
          el.classList.remove("is-open", "is-pinned");
        });
        state.activeCard = null;
        state.isPinned = false;
      },
      scheduleClose: () => {
        if (state.isPinned) return;
        clearTimeout(state.hideTimer);
        state.hideTimer = setTimeout(() => {
          state.closePop();
        }, 160);
      },
    };
    window.__hdCharMentionsState = state;
  } else {
    window.__hdCharMentionsState.el = pop;
  }
  if (pop.dataset.hdPopBound !== "true") {
    pop.dataset.hdPopBound = "true";
    pop.addEventListener("mouseenter", () => clearTimeout(window.__hdCharMentionsState.hideTimer));
    pop.addEventListener("mouseleave", () => window.__hdCharMentionsState.scheduleClose());
  }
  return { pop, state: window.__hdCharMentionsState };
}

function getSharedCardPop() {
  let cardPop = document.querySelector(".char-floating-card");
  if (!cardPop) {
    cardPop = document.createElement("div");
    cardPop.className = "char-floating-card";
    document.body.appendChild(cardPop);
  }
  if (!window.__hdCharCardState) {
    const state = {
      el: cardPop,
      hideTimer: null,
      activeAnchor: null,
      closePop: () => {
        clearTimeout(state.hideTimer);
        state.hideTimer = null;
        if (state.el) {
          state.el.classList.remove("is-open");
        }
        document.querySelectorAll(".char-floating-card.is-open").forEach((el) => {
          el.classList.remove("is-open");
        });
        state.activeAnchor = null;
      },
      scheduleClose: () => {
        clearTimeout(state.hideTimer);
        state.hideTimer = setTimeout(() => {
          state.closePop();
        }, 120);
      },
    };
    window.__hdCharCardState = state;
  } else {
    window.__hdCharCardState.el = cardPop;
  }
  if (cardPop.dataset.hdPopBound !== "true") {
    cardPop.dataset.hdPopBound = "true";
    cardPop.addEventListener("mouseenter", () => clearTimeout(window.__hdCharCardState.hideTimer));
    cardPop.addEventListener("mouseleave", () => window.__hdCharCardState.scheduleClose());
  }
  return { cardPop, state: window.__hdCharCardState };
}

async function initCharacterMentionsAndRefs() {
  if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return;
  const runSeq = (window.__hdCharRunSeq = (window.__hdCharRunSeq || 0) + 1);
  const data = await loadCharacterIndex();
  if (runSeq !== window.__hdCharRunSeq) return;
  if (!data || !Array.isArray(data.characters) || data.characters.length === 0) return;

  const base = getBaseUrl();
  const characters = data.characters;
  const hasHover =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(hover: hover) and (pointer: fine)").matches;

  // 1. Gallery pages: hover/tap a character card to see a floating list of mentioning documents
  const galleryArticles = document.querySelectorAll("article.npc-gallery, article.pc-gallery");
  if (galleryArticles.length > 0) {
    const byKeyLower = new Map();
    const byIdLower = new Map();
    characters.forEach(c => {
      if (c.key) byKeyLower.set(String(c.key).toLowerCase(), c);
      if (c.id) byIdLower.set(String(c.id).toLowerCase(), c);
    });

    const pageSlug = normalizePageSlug(document.body && document.body.dataset ? document.body.dataset.slug : "");
    const { pop, state } = getSharedMentionsPop();

    function openPopFor(card, char, pinned) {
      clearTimeout(state.hideTimer);
      state.hideTimer = null;
      if (state.repositionRaf !== null) {
        cancelAnimationFrame(state.repositionRaf);
        state.repositionRaf = null;
      }
      closeOtherPopovers("mentions");

      if (state.activeCard !== card) {
        state.activeCard = card;
        pop.innerHTML = "";

        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "char-mentions-close";
        closeBtn.title = "Закрыть";
        closeBtn.setAttribute("aria-label", "Закрыть");
        closeBtn.textContent = "×";
        closeBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          state.closePop();
        });
        pop.appendChild(closeBtn);

        const titleEl = document.createElement("div");
        titleEl.className = "char-mentions-title";
        titleEl.textContent = "Упоминается в:";
        pop.appendChild(titleEl);

        const ul = document.createElement("ul");
        ul.className = "char-mentions-list";
        char.mentions.forEach(m => {
          const li = document.createElement("li");
          const a = document.createElement("a");
          const href = base + m.slug;
          a.href = href;
          a.textContent = m.title;
          a.addEventListener("click", (e) => {
            state.closePop();
            navigateToUrl(href, e);
          });
          li.appendChild(a);
          ul.appendChild(li);
        });
        pop.appendChild(ul);
      }

      state.isPinned = Boolean(pinned);
      pop.classList.toggle("is-pinned", state.isPinned);
      const rect = card.getBoundingClientRect();
      state.startTop = rect.top;
      state.startLeft = rect.left;
      pop.classList.add("is-open");
      positionFloatingNear(pop, rect, "beside");
    }

    galleryArticles.forEach(article => {
      article.querySelectorAll(".npc-card").forEach(card => {
        const charId = card.dataset.charId || (card.querySelector("h2, h3") && card.querySelector("h2, h3").id) || "";
        const idLower = String(charId).toLowerCase();
        const char = (pageSlug && idLower ? byKeyLower.get(pageSlug + "#" + idLower) : null) || byIdLower.get(idLower);
        if (!char || !Array.isArray(char.mentions) || char.mentions.length === 0) return;

        if (card.dataset.mentionsBound === "true") return;
        card.dataset.mentionsBound = "true";
        if (hasHover) {
          card.addEventListener("mouseenter", () => {
            if (state.isPinned || isHoverSuppressedByScroll()) return;
            openPopFor(card, char, false);
          });
          card.addEventListener("mouseleave", () => state.scheduleClose());
        }
        card.addEventListener("click", (e) => {
          if (e.target && e.target.closest && e.target.closest(".lightbox-wrapper, .carousel-controls, button, a")) return;
          if (state.activeCard === card && pop.classList.contains("is-open")) {
            if (!state.isPinned) {
              state.isPinned = true;
              pop.classList.add("is-pinned");
              const rect = card.getBoundingClientRect();
              state.startTop = rect.top;
              state.startLeft = rect.left;
              positionFloatingNear(pop, rect, "beside");
            } else {
              state.closePop();
            }
          } else {
            openPopFor(card, char, true);
          }
        });
      });
    });
    return;
  }

  // 2. Document pages & family tree: show compact character cards on internal links and auto-detected first mentions
  const slug = (document.body && document.body.dataset && document.body.dataset.slug) || "";
  if (!slug || slug === "index" || slug === "404" || slug.endsWith("/") || slug.endsWith("/index") || slug.startsWith("правила/") || slug.startsWith("tags/") || document.querySelector("[data-quartz-component='FolderPage']")) return;

  const nonGalleryArticles = document.querySelectorAll("article:not(.npc-gallery):not(.pc-gallery)");
  if (nonGalleryArticles.length === 0) return;

  const byKey = new Map();
  const byKeyLower = new Map();
  characters.forEach(c => {
    byKey.set(c.key, c);
    byKeyLower.set(String(c.key).toLowerCase(), c);
  });

  // 2a. Text auto-linking for document pages (excluding family tree where nodes are explicit)
  const docArticles = document.querySelectorAll("article:not(.npc-gallery):not(.pc-gallery):not(.family-tree-page)");
  if (docArticles.length > 0) {
    const compiled = getCompiledCharacters(characters);
    const matchedKeys = new Set();

    function collectTextNodes(rootEl, skipSelector) {
      const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT);
      const nodes = [];
      let node;
      while ((node = walker.nextNode())) {
        if (!node.nodeValue || !node.nodeValue.trim()) continue;
        const parent = node.parentElement;
        if (!parent || parent.closest(skipSelector)) continue;
        nodes.push(node);
      }
      return nodes;
    }

    function annotateTextNodes(nodes) {
      nodes.forEach(tNode => {
        if (matchedKeys.size >= compiled.length) return;
        let currentNode = tNode;
        let keepScanning = true;

        while (keepScanning && currentNode && currentNode.nodeValue) {
          keepScanning = false;
          let best = null;

          for (const item of compiled) {
            if (matchedKeys.has(item.char.key)) continue;
            const m = item.regex.exec(currentNode.nodeValue);
            if (m && (!best || m.index < best.index || (m.index === best.index && m[0].length > best.text.length))) {
              best = { item, index: m.index, text: m[0] };
            }
          }

          if (!best) break;
          matchedKeys.add(best.item.char.key);

          const full = currentNode.nodeValue;
          const before = full.slice(0, best.index);
          const after = full.slice(best.index + best.text.length);
          const parent = currentNode.parentNode;
          if (!parent) break;

          if (before) {
            parent.insertBefore(document.createTextNode(before), currentNode);
          }

          const link = document.createElement("a");
          link.className = "char-ref";
          link.textContent = best.text;
          link.href = base + best.item.char.slug + "#" + encodeURIComponent(best.item.char.id);
          link.dataset.charKey = best.item.char.key;
          link.dataset.noPopover = "true";
          parent.insertBefore(link, currentNode);

          if (after) {
            const afterNode = document.createTextNode(after);
            parent.insertBefore(afterNode, currentNode);
            parent.removeChild(currentNode);
            currentNode = afterNode;
            keepScanning = true;
          } else {
            parent.removeChild(currentNode);
          }
        }
      });
    }

    const bodyNodes = [];
    const headingNodes = [];

    docArticles.forEach(article => {
      const view = article.querySelector(".markdown-preview-view") || article;
      if (view.dataset.charRefsDone === "true") return;
      view.dataset.charRefsDone = "true";

      bodyNodes.push(...collectTextNodes(view, "a, code, pre, script, style, h1, h2, h3, h4, h5, h6, .char-ref"));
      view.querySelectorAll("h1, h2, h3, h4, h5, h6").forEach(h => {
        headingNodes.push(...collectTextNodes(h, "a, code, pre, script, style, .char-ref"));
      });
    });

    // Pass 1: body text first
    annotateTextNodes(bodyNodes);

    // Pass 2 (fallback): markdown headings, then page title for characters not found in body text
    if (matchedKeys.size < compiled.length) {
      annotateTextNodes(headingNodes);

      const titleNodes = [];
      document.querySelectorAll("h1.article-title").forEach(titleEl => {
        if (titleEl.dataset.charRefsDone === "true") return;
        titleEl.dataset.charRefsDone = "true";
        titleNodes.push(...collectTextNodes(titleEl, "a, code, pre, script, style, .char-ref"));
      });
      annotateTextNodes(titleNodes);
    }
  }

  function resolveCharForLink(linkEl) {
    if (!linkEl || !linkEl.href) return null;
    if (linkEl.dataset && linkEl.dataset.charKey) {
      return byKey.get(linkEl.dataset.charKey) || byKeyLower.get(String(linkEl.dataset.charKey).toLowerCase()) || null;
    }
    let hash = "";
    let targetSlug = "";
    try {
      const url = new URL(linkEl.href, window.location.href);
      if (!url.hash || url.hash === "#") return null;
      hash = decodeURIComponent(url.hash.slice(1)).trim().toLowerCase();
      if (!hash) return null;

      if (linkEl.dataset && linkEl.dataset.slug) {
        targetSlug = String(linkEl.dataset.slug).replace(/^\\/+|\\/+$/g, "").toLowerCase();
      } else {
        const basePath = new URL(base, window.location.href).pathname.replace(/\\/+$/g, "");
        let pathname = decodeURIComponent(url.pathname);
        if (basePath && pathname.startsWith(basePath)) {
          pathname = pathname.slice(basePath.length);
        }
        targetSlug = pathname.replace(/^\\/+|\\/+$/g, "").replace(/\\.html$/i, "").toLowerCase();
      }
    } catch {
      return null;
    }
    if (!targetSlug || !hash) return null;
    return byKeyLower.get(targetSlug + "#" + hash) || null;
  }

  // 2b. Collect both auto-created .char-ref links and existing internal character links (e.g. family tree / wikilinks)
  const charTargets = [];
  const targetContainers = [
    ...Array.from(nonGalleryArticles),
    ...Array.from(document.querySelectorAll("h1.article-title")),
  ];
  targetContainers.forEach(container => {
    container.querySelectorAll("a.char-ref, a.internal, a.internal-link").forEach(linkEl => {
      if (linkEl.getAttribute("role") === "anchor") return;
      if (linkEl.dataset.charBound === "true") return;
      const char = resolveCharForLink(linkEl);
      if (!char) return;
      linkEl.dataset.noPopover = "true";
      linkEl.dataset.charKey = char.key;
      charTargets.push({ linkEl, char });
    });
  });

  if (charTargets.length === 0) return;

  const { cardPop, state: cardState } = getSharedCardPop();

  function showCardFor(refEl, char, viaFocus) {
    if (!viaFocus && isHoverSuppressedByScroll()) return;
    clearTimeout(cardState.hideTimer);
    cardState.hideTimer = null;
    closeOtherPopovers("char-card");
    cardState.activeAnchor = refEl;
    cardPop.innerHTML = "";
    cardPop.classList.toggle("is-dead", Boolean(char.isDead));

    if (char.img) {
      const img = document.createElement("img");
      img.src = base + char.img;
      img.alt = char.name;
      if (char.imgPos) {
        img.style.setProperty("--portrait-pos", char.imgPos);
      }
      img.addEventListener("load", () => {
        if (cardState.activeAnchor === refEl && cardPop.classList.contains("is-open") && refEl.isConnected) {
          positionFloatingNear(cardPop, refEl.getBoundingClientRect(), "above-below");
        }
      });
      cardPop.appendChild(img);
    } else {
      const placeholder = document.createElement("div");
      placeholder.className = "char-floating-placeholder";
      placeholder.textContent = "?";
      cardPop.appendChild(placeholder);
    }

    const nameEl = document.createElement("div");
    nameEl.className = "char-floating-name";
    nameEl.textContent = char.name;
    cardPop.appendChild(nameEl);

    if (char.role) {
      const roleEl = document.createElement("div");
      roleEl.className = "char-floating-role";
      roleEl.textContent = char.role;
      cardPop.appendChild(roleEl);
    }

    if (char.isDead) {
      const deadEl = document.createElement("span");
      deadEl.className = "char-floating-dead";
      deadEl.textContent = "Погиб";
      cardPop.appendChild(deadEl);
    }

    cardPop.classList.add("is-open");
    positionFloatingNear(cardPop, refEl.getBoundingClientRect(), "above-below");
  }

  charTargets.forEach(({ linkEl, char }) => {
    linkEl.dataset.charBound = "true";
    linkEl.addEventListener("mouseenter", () => showCardFor(linkEl, char, false));
    linkEl.addEventListener("focus", () => showCardFor(linkEl, char, true));
    linkEl.addEventListener("mouseleave", () => cardState.scheduleClose());
    linkEl.addEventListener("blur", () => cardState.scheduleClose());
    linkEl.addEventListener("click", (e) => {
      cardState.closePop();
      if (linkEl.classList.contains("char-ref")) {
        navigateToUrl(linkEl.href, e);
      }
    });
  });
}

function getLiveMentionsPop() {
  const mState = window.__hdCharMentionsState;
  if (mState && mState.el && mState.el.isConnected) return mState.el;
  return document.querySelector(".char-mentions-popover");
}

function getLiveCardPop() {
  const cState = window.__hdCharCardState;
  if (cState && cState.el && cState.el.isConnected) return cState.el;
  return document.querySelector(".char-floating-card");
}

function closeAllCharPopovers() {
  if (window.__hdCharMentionsState && typeof window.__hdCharMentionsState.closePop === "function") {
    window.__hdCharMentionsState.closePop();
  }
  if (window.__hdCharCardState && typeof window.__hdCharCardState.closePop === "function") {
    window.__hdCharCardState.closePop();
  }
  document
    .querySelectorAll(".char-mentions-popover.is-open, .char-floating-card.is-open")
    .forEach((el) => el.classList.remove("is-open", "is-pinned"));
}

function runAllCharacterGallery() {
  initCharacterCarousels();
  initCharacterMentionsAndRefs();
}

if (typeof window !== "undefined" && !window.__hdCharGalleryBound) {
  window.__hdCharGalleryBound = true;

  const handleGlobalScroll = (e) => {
    const targetEl = getTargetElement(e && e.target);
    const mState = window.__hdCharMentionsState;
    const cState = window.__hdCharCardState;
    const mPop = getLiveMentionsPop();
    const cPop = getLiveCardPop();

    const scrollingInsideMentions = Boolean(targetEl && mPop && mPop.contains(targetEl));
    const scrollingInsideScrollablePop = Boolean(
      targetEl &&
        typeof targetEl.closest === "function" &&
        targetEl.closest(".char-mentions-popover, .divination-popover, .popover"),
    );

    if (!scrollingInsideScrollablePop) {
      window.__hdLastPageScrollAt = Date.now();
      document.querySelectorAll(".popover.active-popover").forEach((p) => p.classList.remove("active-popover"));
      if (cPop && cPop.classList.contains("is-open")) {
        if (cState) {
          cState.closePop();
        } else {
          cPop.classList.remove("is-open");
        }
      }
    }

    if (!scrollingInsideMentions && mState && mPop && mPop.classList.contains("is-open")) {
      if (!mState.isPinned) {
        mState.closePop();
      } else if (mState.repositionRaf === null) {
        mState.repositionRaf = requestAnimationFrame(() => {
          mState.repositionRaf = null;
          const livePop = getLiveMentionsPop();
          if (
            !mState.activeCard ||
            !mState.activeCard.isConnected ||
            !livePop ||
            !livePop.classList.contains("is-open")
          ) {
            mState.closePop();
            return;
          }
          const rect = mState.activeCard.getBoundingClientRect();
          if (shouldClosePinnedOnScroll(rect, mState.startTop, mState.startLeft)) {
            mState.closePop();
            return;
          }
          positionFloatingNear(livePop, rect, "beside");
        });
      }
    }
  };

  document.addEventListener("scroll", handleGlobalScroll, { passive: true, capture: true });
  window.addEventListener("scroll", handleGlobalScroll, { passive: true });
  document.addEventListener("click", (e) => {
    const mState = window.__hdCharMentionsState;
    const mPop = getLiveMentionsPop();
    if (mPop && mPop.classList.contains("is-open")) {
      if (!mPop.contains(e.target) && !(mState && mState.activeCard && mState.activeCard.contains(e.target))) {
        if (mState) mState.closePop();
        else mPop.classList.remove("is-open", "is-pinned");
      }
    }

    const cState = window.__hdCharCardState;
    const cPop = getLiveCardPop();
    if (cPop && cPop.classList.contains("is-open")) {
      if (!cPop.contains(e.target) && !(cState && cState.activeAnchor && cState.activeAnchor.contains(e.target))) {
        if (cState) cState.closePop();
        else cPop.classList.remove("is-open");
      }
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeAllCharPopovers();
  });
  window.addEventListener("resize", closeAllCharPopovers);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) closeAllCharPopovers();
  });
  document.addEventListener("hd:close-popovers", (e) => {
    const src = e && e.detail ? e.detail.source : undefined;
    if (src !== "mentions" && window.__hdCharMentionsState) {
      window.__hdCharMentionsState.closePop();
    }
    if (src !== "char-card" && window.__hdCharCardState) {
      window.__hdCharCardState.closePop();
    }
  });
  document.addEventListener("prenav", closeAllCharPopovers);
  document.addEventListener("DOMContentLoaded", runAllCharacterGallery);
  document.addEventListener("nav", () => {
    closeAllCharPopovers();
    runAllCharacterGallery();
  });
}
if (document.readyState !== "loading") {
  runAllCharacterGallery();
}
`

export const CharacterGallery: QuartzTransformerPlugin = () => {
  return {
    name: "CharacterGallery",
    htmlPlugins(): PluggableList {
      return [
        () => (tree: Root, file) => {
          const fm = file.data?.frontmatter as Record<string, unknown> | undefined
          const cssList = getCssClassList(fm)
          const isNpc = cssList.includes("npc-gallery")
          const isPc = cssList.includes("pc-gallery")
          if (!isNpc && !isPc) return

          let directivesByHeading = new Map<string, CharacterMatchDirectives>()
          const filePath = typeof file.data?.filePath === "string" ? file.data.filePath : ""
          if (filePath) {
            try {
              const rawMd = fs.readFileSync(filePath, "utf8")
              directivesByHeading = extractMatchDirectivesFromMarkdown(rawMd, isPc)
            } catch {
              // Ignore unreadable paths; decline name from heading alone
            }
          }

          const rawSlug = file.data?.slug
          const slug = rawSlug ? simplifySlug(rawSlug as FullSlug) : ""
          ;(file.data as Record<string, unknown>).hdCharacters = extractCharactersFromGallery(
            tree,
            slug,
            isPc,
            directivesByHeading,
          )
          transformCharacterGalleryTree(tree, isPc)
        },
      ]
    },
    externalResources() {
      return {
        css: [
          {
            inline: true,
            content: characterGalleryCSS,
          },
        ],
        js: [
          {
            script: characterGalleryScript,
            loadTime: "afterDOMReady",
            contentType: "inline",
          },
        ],
      }
    },
  }
}
