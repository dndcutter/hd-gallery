import fs from "node:fs"
import path from "node:path"
import type { Element, Root, RootContent } from "hast"
import { QuartzEmitterPlugin, QuartzTransformerPlugin } from "../../quartz/plugins/types"
import { write } from "../../quartz/plugins/emitters/helpers"
import { FilePath, FullSlug, joinSegments, simplifySlug } from "../../quartz/util/path"

interface MentionRef {
  title: string
  slug: string
}

interface CharacterEntry {
  key: string
  id: string
  slug: string
  name: string
  role: string
  img: string
  isDead: boolean
  match: string
  mentions: MentionRef[]
}

const GENERIC_CATEGORY_NAMES = new Set([
  "духи",
  "привязанные",
  "ворон",
  "лабиринтники",
  "танцоры",
])

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function declineWord(word: string): string {
  if (word.length < 3) return escapeRegExp(word)

  if (word.endsWith("ия")) {
    return `${escapeRegExp(word.slice(0, -2))}(?:ия|ии|ию|ией|иёй)`
  }
  if (word.endsWith("а")) {
    const prev = word.slice(-2, -1)
    const endings = /[гкхжшчщ]/.test(prev) ? "а|и|е|у|ой|ою" : "а|ы|е|у|ой|ою"
    return `${escapeRegExp(word.slice(0, -1))}(?:${endings})`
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
    return `${escapeRegExp(word.slice(0, -2))}(?:ой|оя|ою|оем|ое|ого|ому|ым|ом)`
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
  if (/[оеиуюэы]$/.test(word)) {
    return escapeRegExp(word)
  }
  return `${escapeRegExp(word)}(?:а|у|ом|ём|е)?`
}

function declineToken(token: string): string {
  const hyphenParts = token.split("-").filter(Boolean)
  if (hyphenParts.length <= 1) return declineWord(token)
  let pattern = declineWord(hyphenParts[0])
  for (let i = hyphenParts.length - 1; i >= 1; i--) {
    const partPattern = declineWord(hyphenParts[i])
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

function buildPhrasePattern(phrase: string): string | null {
  const headPart = phrase.split(",")[0]?.trim() ?? ""
  const words = headPart
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/[^\p{L}\p{N}-]/gu, ""))
    .filter(Boolean)

  if (words.length === 0) return null
  if (words[0].length < 3 && words.length === 1) return null

  if (words[0].length < 3 && words.length >= 2) {
    return `${escapeRegExp(words[0])}\\s+${declineToken(words[1])}${buildOptionalChain(words.slice(2))}`
  }
  return `${declineToken(words[0])}${buildOptionalChain(words.slice(1))}`
}

function buildAliasPattern(rawAlias: string): string | null {
  const trimmed = rawAlias.trim()
  if (!trimmed) return null
  if (trimmed.endsWith("!")) {
    const exact = trimmed
      .slice(0, -1)
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "\\s+")
    return exact ? exact.split("\\s+").map(escapeRegExp).join("\\s+") : null
  }
  return buildPhrasePattern(trimmed)
}

function buildMatchPattern(rawName: string, aliases: string[] = []): string | null {
  const clean = rawName.replace(/~~/g, "").replace(/💀/g, "").trim()
  const lower = clean.toLowerCase()
  if (!lower || GENERIC_CATEGORY_NAMES.has(lower)) return null

  const patterns: string[] = []
  const primary = buildPhrasePattern(clean)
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

function extractAliasesFromMarkdown(rawMd: string, isPC: boolean): Map<string, string[]> {
  const map = new Map<string, string[]>()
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
      const aliasField = body.match(/aliases?\s*:\s*(.+)/i)
      if (!aliasField) continue

      const items = aliasField[1]
        .split(/[,;]/)
        .map((s) => s.trim())
        .filter(Boolean)
      if (items.length > 0) {
        const existing = map.get(currentKey) ?? []
        existing.push(...items)
        map.set(currentKey, existing)
      }
    }
  }

  return map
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
  if (skipMedia && (node.tagName === "img" || classes.includes("lightbox-wrapper") || classes.includes("internal-embed"))) {
    return ""
  }
  return node.children.map((c) => hastText(c, skipMedia)).join("")
}

function findFirstElement(node: RootContent | Root, pred: (el: Element) => boolean): Element | null {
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
    return findFirstElement(el, (c) => ["h1", "h2", "h3", "h4", "h5", "h6"].includes(c.tagName)) !== null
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

function extractCharactersFromGallery(
  tree: Root,
  pageSlug: string,
  isPC: boolean,
  aliasesByHeading: Map<string, string[]> = new Map(),
): CharacterEntry[] {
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
    const aliases = aliasesByHeading.get(normalizeHeadingKey(cleanName)) ?? []
    const match = buildMatchPattern(cleanName, aliases)

    let img = ""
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
        isDead,
        match,
        mentions: [],
      })
    }
  }

  return entries
}

export const CharacterGalleryEmitter: QuartzEmitterPlugin = () => {
  const buildAndEmit = async (ctx: Parameters<QuartzEmitterPlugin>[0] extends never ? never : any, content: any[]): Promise<FilePath[]> => {
    const characters: CharacterEntry[] = []

    for (const [tree, vfile] of content) {
      const fm = vfile.data?.frontmatter
      const rawCss = fm?.cssclasses
      const cssList: string[] = Array.isArray(rawCss)
        ? rawCss.map((c: unknown) => String(c))
        : typeof rawCss === "string"
          ? [rawCss]
          : []
      const isNpc = cssList.includes("npc-gallery")
      const isPc = cssList.includes("pc-gallery")
      if (!isNpc && !isPc) continue

      let aliasesByHeading = new Map<string, string[]>()
      const filePath = typeof vfile.data?.filePath === "string" ? vfile.data.filePath : ""
      if (filePath) {
        try {
          const rawMd = fs.readFileSync(filePath, "utf8")
          aliasesByHeading = extractAliasesFromMarkdown(rawMd, isPc)
        } catch {
          // Ignore unreadable paths; decline name from heading alone
        }
      }

      const slug = simplifySlug(vfile.data.slug as FullSlug)
      characters.push(...extractCharactersFromGallery(tree as Root, slug, isPc, aliasesByHeading))
    }

    const compiled = characters.map((char) => ({
      char,
      regex: new RegExp(`(?<![\\p{L}\\p{N}_])(?:${char.match})(?![\\p{L}\\p{N}_])`, "iu"),
    }))

    for (const [tree, vfile] of content) {
      const fm = vfile.data?.frontmatter
      if (vfile.data?.unlisted || fm?.password || fm?.draft) continue

      const rawCss = fm?.cssclasses
      const cssList: string[] = Array.isArray(rawCss)
        ? rawCss.map((c: unknown) => String(c))
        : typeof rawCss === "string"
          ? [rawCss]
          : []
      if (cssList.includes("npc-gallery") || cssList.includes("pc-gallery")) continue

      const rawSlug = String(vfile.data?.slug ?? "")
      const slug = simplifySlug(vfile.data.slug as FullSlug)
      if (!vfile.data?.filePath || slug === "index" || slug.endsWith("/") || rawSlug.endsWith("/index") || slug.startsWith("правила/") || slug.startsWith("tags/")) continue

      const title = String(fm?.title ?? vfile.data?.slug ?? slug)
      const plainText = typeof vfile.data?.text === "string" ? vfile.data.text : hastText(tree as Root)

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
  object-position: top center;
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

@keyframes npcTargetGlow {
  0%, 100% {
    border-color: var(--manor-gold);
    box-shadow: 0 0 0 2px rgba(212, 175, 55, 0.35), 0 0 22px rgba(212, 175, 55, 0.45);
  }
  50% {
    border-color: #f3d577;
    box-shadow: 0 0 0 3px rgba(243, 213, 119, 0.58), 0 0 32px rgba(243, 213, 119, 0.72);
  }
}

:root[saved-theme="dark"] article.npc-gallery .npc-card.is-target-highlight,
:root[saved-theme="dark"] article.pc-gallery .npc-card.is-target-highlight,
article.npc-gallery .npc-card.is-target-highlight,
article.pc-gallery .npc-card.is-target-highlight {
  border-color: #e6c15a !important;
  box-shadow: 0 0 0 2px rgba(212, 175, 55, 0.45), 0 0 24px rgba(212, 175, 55, 0.55) !important;
  animation: npcTargetGlow 1.6s ease-in-out infinite !important;
}

article.npc-gallery .npc-card.is-target-highlight .npc-portrait img,
article.npc-gallery .npc-card.is-target-highlight .npc-portrait-placeholder,
article.pc-gallery .npc-card.is-target-highlight .npc-portrait img,
article.pc-gallery .npc-card.is-target-highlight .npc-portrait-placeholder {
  border-color: #e6c15a !important;
}
`

const characterGalleryScript = `
function initCharacterGallery() {
  if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return;
  const articles = document.querySelectorAll("article.npc-gallery, article.pc-gallery");
  if (articles.length === 0) return;

  function isHeadingEl(el) {
    if (!el) return false;
    if (["H1", "H2", "H3", "H4", "H5", "H6"].includes(el.tagName)) return true;
    if (el.matches && (el.matches("[class*='el-h1'], [class*='el-h2'], [class*='el-h3'], [class*='el-h4'], [class*='el-h5'], [class*='el-h6']") || el.querySelector("h1, h2, h3, h4, h5, h6"))) {
      return true;
    }
    return false;
  }

  function getHeadingFromEl(el) {
    if (!el) return null;
    if (["H1", "H2", "H3", "H4", "H5", "H6"].includes(el.tagName)) return el;
    return el.querySelector ? el.querySelector("h1, h2, h3, h4, h5, h6") : null;
  }

  articles.forEach(article => {
    const isPC = article.classList.contains("pc-gallery");
    const headingSelector = isPC ? "h2, h3" : "h3";
    const headings = Array.from(article.querySelectorAll(headingSelector));
    if (headings.length === 0) return;

    headings.forEach(h => {
      if (h.closest(".npc-card")) return;

      // In Obsidian/Quartz-rendered HTML, headings might be wrapped in <div class="el-h3">
      let block = h;
      if (h.parentElement && h.parentElement !== article && (h.parentElement.matches("[class*='el-h']") || h.parentElement.children.length === 1)) {
        block = h.parentElement;
      }

      const items = [];
      const elementsToRemove = [];
      const descEls = [];

      let current = block.nextElementSibling;
      while (current && !isHeadingEl(current)) {
        if (current.classList.contains("npc-grid")) break;

        // Extract any description paragraphs inside current container (e.g. <div class="el-p"><p><em>Desc</em></p>...</div>)
        const paragraphs = Array.from(current.matches("p") ? [current] : current.querySelectorAll("p"));
        paragraphs.forEach(p => {
          if (!p.querySelector(".lightbox-wrapper, img")) {
            // HTML5 parser closes <p> on <div class="lightbox-wrapper">, leaving an empty <span class="internal-embed"> inside <p>
            p.querySelectorAll(".internal-embed").forEach(span => {
              if (!span.querySelector("img")) span.remove();
            });
            while (p.lastElementChild && p.lastElementChild.tagName === "BR") {
              p.lastElementChild.remove();
            }
            const txt = p.textContent.trim();
            if (txt.length > 0) {
              descEls.push(p);
            }
          }
        });

        let imgWrappers = [];
        if (current.matches(".lightbox-wrapper, img") || (current.matches(".internal-embed") && current.querySelector("img"))) {
          imgWrappers = [current];
        } else {
          // Query actual <img> elements so empty orphan <span class="internal-embed"> nodes
          // created by HTML5 <p>/<div> auto-closing are never counted as slides.
          const seen = new Set();
          Array.from(current.querySelectorAll("img")).forEach(img => {
            const wrapper = img.closest(".lightbox-wrapper") || img.closest(".internal-embed") || img;
            if (current.contains(wrapper) && !seen.has(wrapper)) {
              seen.add(wrapper);
              imgWrappers.push(wrapper);
            }
          });
        }

        if (imgWrappers.length > 0) {
          items.push(...imgWrappers);
          elementsToRemove.push(current);
        } else {
          const text = current.textContent.trim();
          if (paragraphs.length > 0) {
            // <p> nodes (descriptions or empty stripped-comment paragraphs) are either moved into card or empty; remove wrapper
            if (!descEls.includes(current)) {
              elementsToRemove.push(current);
            }
          } else if (text.length === 0 && !current.querySelector("img")) {
            elementsToRemove.push(current);
          } else if (text.length > 0) {
            descEls.push(current);
          }
        }

        current = current.nextElementSibling;
      }

      if (!(h.textContent || "").trim()) return;

      elementsToRemove.forEach(el => {
        if (el && el.parentNode) el.remove();
      });

      let prev = block.previousElementSibling;
      while (prev && !isHeadingEl(prev) && !prev.classList.contains("npc-grid") && prev.textContent.trim() === "" && !prev.querySelector("img")) {
        const empty = prev;
        prev = prev.previousElementSibling;
        empty.remove();
      }

      let grid = prev;
      if (!grid || !grid.classList.contains("npc-grid")) {
        grid = document.createElement("div");
        grid.className = "npc-grid";
        block.parentNode.insertBefore(grid, block);
      }

      const card = document.createElement("div");
      card.className = "npc-card";

      // Detect if in resting section (e.g. #адыхают) or companion section (e.g. #спутники)
      let isResting = false;
      let isCompanion = false;
      if (isPC) {
        let prev = grid.previousElementSibling;
        while (prev) {
          const hEl = getHeadingFromEl(prev);
          if (hEl && (hEl.tagName === "H1" || hEl.tagName === "H2")) {
            const id = (hEl.id || "").toLowerCase();
            const txt = (hEl.textContent || "").toLowerCase();
            if (id.includes("адыха") || id.includes("отдыха") || id.includes("запас") || txt.includes("адыха") || txt.includes("отдыха") || txt.includes("запас") || id.includes("reserve") || id.includes("rest")) {
              isResting = true;
            }
            if (id.includes("спутник") || txt.includes("спутник") || id.includes("companion") || id.includes("familiar") || txt.includes("фамильяр") || txt.includes("питомец")) {
              isCompanion = true;
            }
            break;
          }
          prev = prev.previousElementSibling;
        }
      }

      if (isCompanion) {
        grid.classList.add("companion-grid");
        card.classList.add("pc-companion");
      }

      if (isResting) {
        card.classList.add("pc-resting");
      }

      // Detect dead status (strike-through ~~name~~, <del>, <s>, or death keywords)
      let isDead = false;
      if (h.querySelector("del, s") || h.textContent.includes("~~") || h.textContent.includes("💀")) {
        isDead = true;
      } else if (descEls.some(el => el.querySelector("del, s") || el.textContent.includes("~~") || el.textContent.toLowerCase().includes("погиб") || el.textContent.toLowerCase().includes("мертв") || el.textContent.toLowerCase().includes("мёртв"))) {
        isDead = true;
      }

      if (isDead) {
        card.classList.add("is-dead");
        // Remove strikethrough tags so title remains clean and not crossed out
        h.querySelectorAll("del, s").forEach(del => {
          del.replaceWith(...del.childNodes);
        });
        if (h.innerHTML.includes("~~")) {
          h.innerHTML = h.innerHTML.replace(/~~(.*?)~~/g, "$1");
        }
      }

      if (items.length === 0) {
        const portraitBox = document.createElement("div");
        portraitBox.className = "npc-portrait npc-portrait-placeholder";
        const q = document.createElement("span");
        q.textContent = "?";
        portraitBox.appendChild(q);
        card.appendChild(portraitBox);
      } else if (items.length === 1) {
        const portraitBox = document.createElement("div");
        portraitBox.className = "npc-portrait";
        portraitBox.appendChild(items[0]);
        card.appendChild(portraitBox);
      } else {
        const carousel = document.createElement("div");
        carousel.className = "npc-carousel";

        items.forEach((item, idx) => {
          item.classList.add("carousel-slide");
          if (idx === 0) {
            item.classList.add("active");
          } else {
            item.classList.remove("active");
          }
          carousel.appendChild(item);
        });

        let currentIdx = 0;

        const controls = document.createElement("div");
        controls.className = "carousel-controls";

        const prevBtn = document.createElement("button");
        prevBtn.className = "carousel-arrow prev";
        prevBtn.innerHTML = "&#8249;";
        prevBtn.setAttribute("type", "button");
        prevBtn.setAttribute("aria-label", "Предыдущее");

        const badge = document.createElement("span");
        badge.className = "carousel-badge";
        badge.textContent = "1 / " + items.length;

        const nextBtn = document.createElement("button");
        nextBtn.className = "carousel-arrow next";
        nextBtn.innerHTML = "&#8250;";
        nextBtn.setAttribute("type", "button");
        nextBtn.setAttribute("aria-label", "Следующее");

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

        controls.appendChild(prevBtn);
        controls.appendChild(badge);
        controls.appendChild(nextBtn);

        carousel.appendChild(controls);
        card.appendChild(carousel);
      }

      const anchor = h.querySelector("a[role='anchor']");
      if (anchor) anchor.remove();
      h.querySelectorAll(".heading-collapse-indicator, .svg-icon, .right-triangle").forEach(el => el.remove());

      card.appendChild(h);

      descEls.forEach(el => {
        el.className = "npc-desc";
        card.appendChild(el);
      });

      if (block !== h && block.parentNode) {
        block.remove();
      }

      if (h.id) {
        card.dataset.charId = h.id;
      }

      grid.appendChild(card);
    });
  });

  function focusCharacterCardFromHash(explicitHash) {
    const rawHash = typeof explicitHash === "string" ? explicitHash : window.location.hash;
    if (!rawHash || rawHash === "#") return;

    let hashId = rawHash.replace(/^#/, "");
    try {
      hashId = decodeURIComponent(hashId);
    } catch {
      // Keep raw hashId if malformed encoding
    }
    const normalized = hashId.trim().toLowerCase();
    if (!normalized) return;

    const allCards = Array.from(document.querySelectorAll("article.npc-gallery .npc-card, article.pc-gallery .npc-card"));
    const targetCard = allCards.find(c => {
      const cid = (c.dataset.charId || "").toLowerCase();
      if (cid === normalized) return true;
      const heading = c.querySelector("h2[id], h3[id]");
      return Boolean(heading && heading.id.toLowerCase() === normalized);
    });
    if (!targetCard) return;

    clearTimeout(window.__hdCardHighlightTimer);
    allCards.forEach(c => c.classList.remove("is-target-highlight"));
    targetCard.classList.add("is-target-highlight");

    requestAnimationFrame(() => {
      targetCard.scrollIntoView({ behavior: "smooth", block: "center" });
    });

    window.__hdCardHighlightTimer = setTimeout(() => {
      targetCard.classList.remove("is-target-highlight");
    }, 5000);
  }

  if (!window.__hdGalleryHashBound) {
    window.__hdGalleryHashBound = true;
    window.addEventListener("hashchange", () => focusCharacterCardFromHash());
    document.addEventListener("click", (e) => {
      const a = e.target && e.target.closest ? e.target.closest("a[href*='#']") : null;
      if (!a) return;
      try {
        const url = new URL(a.href, window.location.href);
        if (url.pathname === window.location.pathname && url.hash) {
          setTimeout(() => focusCharacterCardFromHash(url.hash), 0);
        }
      } catch {
        // Ignore invalid URL
      }
    });
  }

  focusCharacterCardFromHash();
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

async function initCharacterMentionsAndRefs() {
  if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return;
  const data = await loadCharacterIndex();
  if (!data || !Array.isArray(data.characters) || data.characters.length === 0) return;

  const base = getBaseUrl();
  const characters = data.characters;

  // 1. Gallery pages: hover/tap a character card to see a floating list of mentioning documents
  const galleryArticles = document.querySelectorAll("article.npc-gallery, article.pc-gallery");
  if (galleryArticles.length > 0) {
    const byId = new Map();
    characters.forEach(c => {
      if (c.id) byId.set(c.id, c);
    });

    let pop = document.querySelector(".char-mentions-popover");
    if (!pop) {
      pop = document.createElement("div");
      pop.className = "char-mentions-popover";
      document.body.appendChild(pop);
    }

    let hideTimer = null;
    let activeCard = null;

    function closePop() {
      pop.classList.remove("is-open");
      activeCard = null;
    }

    function scheduleClose() {
      clearTimeout(hideTimer);
      hideTimer = setTimeout(closePop, 180);
    }

    function openPopFor(card, char) {
      clearTimeout(hideTimer);
      if (activeCard !== card) {
        activeCard = card;
        pop.innerHTML = "";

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
            closePop();
            navigateToUrl(href, e);
          });
          li.appendChild(a);
          ul.appendChild(li);
        });
        pop.appendChild(ul);
      }

      pop.classList.add("is-open");
      positionFloatingNear(pop, card.getBoundingClientRect(), "beside");
    }

    pop.addEventListener("mouseenter", () => clearTimeout(hideTimer));
    pop.addEventListener("mouseleave", scheduleClose);

    galleryArticles.forEach(article => {
      article.querySelectorAll(".npc-card").forEach(card => {
        const charId = card.dataset.charId || (card.querySelector("h2, h3") && card.querySelector("h2, h3").id) || "";
        const char = byId.get(charId);
        if (!char || !Array.isArray(char.mentions) || char.mentions.length === 0) return;

        if (card.dataset.mentionsBound === "true") return;
        card.dataset.mentionsBound = "true";
        card.addEventListener("mouseenter", () => openPopFor(card, char));
        card.addEventListener("mouseleave", scheduleClose);
        card.addEventListener("click", (e) => {
          if (e.target && e.target.closest && e.target.closest(".lightbox-wrapper, .carousel-controls, button, a")) return;
          if (activeCard === card && pop.classList.contains("is-open")) {
            closePop();
          } else {
            openPopFor(card, char);
          }
        });
      });
    });

    const onDocClick = (e) => {
      if (!pop.classList.contains("is-open")) return;
      if (pop.contains(e.target) || (activeCard && activeCard.contains(e.target))) return;
      closePop();
    };
    document.addEventListener("click", onDocClick);

    if (window.addCleanup) {
      window.addCleanup(() => {
        clearTimeout(hideTimer);
        document.removeEventListener("click", onDocClick);
        closePop();
      });
    }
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
    const compiled = characters.map(c => ({
      char: c,
      regex: new RegExp("(?<![\\\\p{L}\\\\p{N}_])(" + c.match + ")(?![\\\\p{L}\\\\p{N}_])", "iu"),
    }));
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

  let cardPop = document.querySelector(".char-floating-card");
  if (!cardPop) {
    cardPop = document.createElement("div");
    cardPop.className = "char-floating-card";
    document.body.appendChild(cardPop);
  }

  let cardHideTimer = null;

  function closeCardPop() {
    cardPop.classList.remove("is-open");
  }

  function scheduleCardClose() {
    clearTimeout(cardHideTimer);
    cardHideTimer = setTimeout(closeCardPop, 120);
  }

  function showCardFor(refEl, char) {
    clearTimeout(cardHideTimer);
    document.querySelectorAll(".popover.active-popover").forEach(p => p.classList.remove("active-popover"));
    cardPop.innerHTML = "";
    cardPop.classList.toggle("is-dead", Boolean(char.isDead));

    if (char.img) {
      const img = document.createElement("img");
      img.src = base + char.img;
      img.alt = char.name;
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

  cardPop.addEventListener("mouseenter", () => clearTimeout(cardHideTimer));
  cardPop.addEventListener("mouseleave", scheduleCardClose);

  charTargets.forEach(({ linkEl, char }) => {
    linkEl.dataset.charBound = "true";
    linkEl.addEventListener("mouseenter", () => showCardFor(linkEl, char));
    linkEl.addEventListener("focus", () => showCardFor(linkEl, char));
    linkEl.addEventListener("mouseleave", scheduleCardClose);
    linkEl.addEventListener("blur", scheduleCardClose);
    linkEl.addEventListener("click", (e) => {
      closeCardPop();
      if (linkEl.classList.contains("char-ref")) {
        navigateToUrl(linkEl.href, e);
      }
    });
  });

  if (window.addCleanup) {
    window.addCleanup(() => {
      clearTimeout(cardHideTimer);
      closeCardPop();
    });
  }
}

function runAllCharacterGallery() {
  initCharacterGallery();
  initCharacterMentionsAndRefs();
}

document.addEventListener("DOMContentLoaded", runAllCharacterGallery);
document.addEventListener("nav", runAllCharacterGallery);
if (document.readyState !== "loading") {
  runAllCharacterGallery();
}
`

export const CharacterGallery: QuartzTransformerPlugin = () => {
  return {
    name: "CharacterGallery",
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
