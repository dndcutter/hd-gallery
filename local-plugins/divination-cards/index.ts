import type { Element, Root, RootContent } from "hast"
import { QuartzEmitterPlugin, QuartzTransformerPlugin } from "../../quartz/plugins/types"
import { write } from "../../quartz/plugins/emitters/helpers"
import { FilePath, FullSlug, joinSegments, simplifySlug } from "../../quartz/util/path"

interface EmblemEntry {
  id: string
  name: string
  color: string
  meaning: string
}

interface DivinationIndex {
  deckSlug: string
  major: EmblemEntry[]
  minor: EmblemEntry[]
}

function isElement(node: RootContent | undefined): node is Element {
  return Boolean(node && node.type === "element")
}

function hastText(node: Root | RootContent): string {
  if (node.type === "text") return node.value
  if (node.type === "element" && Array.isArray(node.children)) {
    return node.children.map(hastText).join("")
  }
  if (node.type === "root" && Array.isArray(node.children)) {
    return node.children.map(hastText).join("")
  }
  return ""
}

function unwrapHeadingElement(el: Element): Element | null {
  if (/^h[1-6]$/.test(el.tagName)) return el
  if (el.tagName === "div" && Array.isArray(el.children)) {
    for (const c of el.children) {
      if (isElement(c) && /^h[1-6]$/.test(c.tagName)) return c
    }
  }
  return null
}

function unwrapListElement(el: Element): Element | null {
  if (el.tagName === "ul" || el.tagName === "ol") return el
  if (el.tagName === "div" && Array.isArray(el.children)) {
    for (const c of el.children) {
      if (isElement(c) && (c.tagName === "ul" || c.tagName === "ol")) return c
    }
  }
  return null
}

function parseEmblemDescription(raw: string): { color: string; meaning: string } {
  const cleaned = raw.trim()
  const m = cleaned.match(/^(?:\(([^)]+)\)\s*[—–-]\s*)?(.+)$/)
  if (!m) return { color: "", meaning: cleaned }
  return {
    color: (m[1] || "").trim(),
    meaning: m[2].trim(),
  }
}

function parseEmblemBullet(raw: string): Omit<EmblemEntry, "id"> | null {
  const m = raw.trim().match(/^(.+?)(?:\s*\(([^)]+)\))?\s*[—–-]\s*(.+)$/)
  if (!m) return null
  return {
    name: m[1].trim(),
    color: (m[2] || "").trim(),
    meaning: m[3].trim(),
  }
}

function extractDeckFromTree(tree: Root): { major: EmblemEntry[]; minor: EmblemEntry[] } {
  const major: EmblemEntry[] = []
  const minor: EmblemEntry[] = []
  const topElements = tree.children.filter(isElement)
  let section: "major" | "minor" | "" = ""

  for (let i = 0; i < topElements.length; i++) {
    const el = topElements[i]
    const h = unwrapHeadingElement(el)
    if (h) {
      if (h.tagName === "h1") {
        section = ""
        continue
      }
      if (h.tagName === "h2") {
        const title = hastText(h).trim().toLowerCase()
        if (title.includes("старш")) section = "major"
        else if (title.includes("младш")) section = "minor"
        else section = ""
        continue
      }
      if (h.tagName === "h3" && section) {
        const name = hastText(h).trim()
        const id = typeof h.properties?.id === "string" ? h.properties.id : ""
        const bodyParts: string[] = []
        let j = i + 1
        while (j < topElements.length && !unwrapHeadingElement(topElements[j])) {
          const text = hastText(topElements[j]).trim()
          if (text) bodyParts.push(text)
          j++
        }
        i = j - 1
        const parsed = parseEmblemDescription(bodyParts.join(" "))
        const entry: EmblemEntry = {
          id,
          name,
          color: parsed.color,
          meaning: parsed.meaning,
        }
        if (section === "major") major.push(entry)
        else minor.push(entry)
        continue
      }
    }

    const list = unwrapListElement(el)
    if (list && section) {
      for (const child of list.children) {
        if (!isElement(child) || child.tagName !== "li") continue
        const parsed = parseEmblemBullet(hastText(child))
        if (!parsed) continue
        const entry: EmblemEntry = { id: "", ...parsed }
        if (section === "major") major.push(entry)
        else minor.push(entry)
      }
    }
  }

  return { major, minor }
}

export const DivinationEmitter: QuartzEmitterPlugin = () => {
  const buildAndEmit = async (
    ctx: Parameters<QuartzEmitterPlugin>[0] extends never ? never : any,
    content: any[],
  ): Promise<FilePath[]> => {
    const index: DivinationIndex = {
      deckSlug: "",
      major: [],
      minor: [],
    }

    for (const [tree, vfile] of content) {
      const fm = vfile.data?.frontmatter
      const rawCss = fm?.cssclasses
      const cssList: string[] = Array.isArray(rawCss)
        ? rawCss.map((c: unknown) => String(c))
        : typeof rawCss === "string"
          ? [rawCss]
          : []
      if (!cssList.includes("divination-page")) continue

      const deck = extractDeckFromTree(tree as Root)
      if (deck.major.length > 0 || deck.minor.length > 0) {
        index.deckSlug = simplifySlug(vfile.data.slug as FullSlug)
        index.major.push(...deck.major)
        index.minor.push(...deck.minor)
      }
    }

    const out = await write({
      ctx,
      slug: joinSegments("static", "divination-index") as FullSlug,
      ext: ".json",
      content: JSON.stringify(index),
    })
    return [out]
  }

  return {
    name: "DivinationEmitter",
    emit: (ctx, content) => buildAndEmit(ctx, content),
    partialEmit: (ctx, content) => buildAndEmit(ctx, content),
  }
}

const divinationCSS = `
.divination-readings-list {
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
  margin: 1rem 0 1.75rem 0;
}

.divination-reading-card {
  position: relative;
  border: 1.5px solid var(--manor-gold-soft);
  border-radius: 12px;
  padding: 1rem 1.15rem 1.25rem 1.15rem;
  background: rgba(175, 128, 39, 0.05);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.07);
}

:root[saved-theme="dark"] .divination-reading-card {
  background: rgba(23, 13, 8, 0.72);
  box-shadow: 0 6px 22px rgba(0, 0, 0, 0.4);
}

.divination-reading-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.6rem 1rem;
  padding-bottom: 0.65rem;
  margin-bottom: 1rem;
  border-bottom: 1px solid var(--manor-gold-soft);
}

.divination-reading-head h3 {
  margin: 0 !important;
  padding: 0 !important;
  border: none !important;
  font-size: 1.06rem !important;
  line-height: 1.35 !important;
  color: var(--manor-red) !important;
  flex: 1 1 260px;
  min-width: 0;
  overflow-wrap: break-word;
}

.divination-accuracy-badge {
  display: inline-flex;
  align-items: center;
  flex: 0 1 auto;
  max-width: 100%;
  box-sizing: border-box;
  gap: 0.35rem;
  padding: 0.24rem 0.65rem;
  border-radius: 12px;
  font-size: 0.76rem;
  font-weight: 600;
  line-height: 1.3;
  letter-spacing: 0.03em;
  border: 1px solid var(--manor-gold-soft);
  background: rgba(175, 128, 39, 0.12);
  color: var(--darkgray);
  white-space: normal;
  overflow-wrap: break-word;
}

.divination-accuracy-badge.is-known {
  border-color: var(--manor-gold);
  background: rgba(175, 128, 39, 0.22);
  color: var(--dark);
}

.divination-reading-actions {
  display: flex;
  justify-content: flex-end;
  margin-top: 0.45rem;
  margin-bottom: -0.45rem;
}

.divination-copy-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--darkgray);
  opacity: 0.52;
  cursor: pointer;
  user-select: none;
  transition: opacity 0.15s ease, border-color 0.15s ease, color 0.15s ease, background-color 0.15s ease;
}

.divination-reading-card:hover .divination-copy-btn,
.divination-copy-btn:focus-visible {
  opacity: 0.88;
}

.divination-copy-btn svg {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}

.divination-copy-btn:hover {
  opacity: 1;
  border-color: var(--manor-gold-soft);
  color: var(--manor-red);
  background: rgba(175, 128, 39, 0.12);
}

.divination-copy-btn.is-copied {
  opacity: 1;
  border-color: var(--manor-gold);
  color: var(--manor-green);
  background: rgba(175, 128, 39, 0.16);
}

.tarot-sigil,
.tarot-card-ornament {
  user-select: none;
}

.divination-spread {
  container-type: inline-size;
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 0.85rem;
}

.tarot-emblem-card {
  --emblem-accent: #8a6a00;
  --emblem-tint: rgba(175, 128, 39, 0.1);
  --emblem-border: rgba(175, 128, 39, 0.48);
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-between;
  aspect-ratio: 5 / 8;
  flex: 0 0 142px;
  width: 142px;
  padding: 0.95rem 0.6rem 0.85rem 0.6rem;
  border-radius: 10px;
  border: 1.5px solid var(--emblem-border);
  background:
    radial-gradient(circle at 50% 32%, var(--emblem-tint) 0%, transparent 74%),
    var(--light);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1), inset 0 0 0 1px rgba(255, 255, 255, 0.04);
  text-align: center;
  cursor: pointer;
  transition: transform 0.2s ease, box-shadow 0.2s ease, border-color 0.2s ease;
  box-sizing: border-box;
}

:root[saved-theme="dark"] .tarot-emblem-card {
  background:
    radial-gradient(circle at 50% 32%, var(--emblem-tint) 0%, transparent 74%),
    rgba(20, 12, 8, 0.94);
  box-shadow: 0 5px 16px rgba(0, 0, 0, 0.5);
}

.tarot-emblem-card::before {
  content: "";
  position: absolute;
  inset: 6px;
  border-radius: 6px;
  border: 1px solid var(--emblem-border);
  opacity: 0.45;
  pointer-events: none;
}

.tarot-emblem-card:hover,
.tarot-emblem-card:focus-visible {
  transform: translateY(-4px);
  border-color: var(--emblem-accent);
  box-shadow: 0 10px 22px rgba(0, 0, 0, 0.2), 0 0 16px var(--emblem-tint);
  outline: none;
}

.tarot-card-top {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  width: 100%;
  gap: 0.38rem;
}

.tarot-sigil {
  width: 78px;
  height: 78px;
  margin: 0 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--emblem-accent);
}

.tarot-sigil svg {
  width: 72px;
  height: 72px;
  display: block;
}

@container (max-width: 615px) {
  .tarot-emblem-card {
    flex: 0 0 124px;
    width: 124px;
    padding: 0.8rem 0.5rem 0.75rem 0.5rem;
  }
  .tarot-sigil {
    width: 60px;
    height: 60px;
  }
  .tarot-sigil svg {
    width: 56px;
    height: 56px;
  }
}

@container (max-width: 539px) {
  .tarot-emblem-card {
    flex: 0 0 min(168px, calc(50% - 0.45rem));
    width: min(168px, calc(50% - 0.45rem));
    padding: 0.9rem 0.6rem 0.85rem 0.6rem;
  }
  .tarot-sigil {
    width: 68px;
    height: 68px;
  }
  .tarot-sigil svg {
    width: 64px;
    height: 64px;
  }
}

.tarot-major-label {
  font-size: 0.72rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.09em;
  color: var(--emblem-accent);
  line-height: 1.2;
}

.tarot-card-bottom {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  width: 100%;
  min-height: 2.5rem;
}

.tarot-minor-label {
  font-family: var(--headerFont);
  font-size: 0.96rem;
  font-weight: 700;
  color: var(--dark);
  line-height: 1.2;
}

.tarot-card-ornament {
  font-size: 0.68rem;
  color: var(--emblem-accent);
  opacity: 0.65;
  margin-top: 0.35rem;
  letter-spacing: 0.2em;
}

.tarot-emblem-card.is-mystery,
:root[saved-theme="dark"] .tarot-emblem-card.is-mystery {
  --emblem-accent: #7f7a8a;
  --emblem-tint: transparent;
  --emblem-border: rgba(74, 70, 84, 0.5);
  justify-content: center;
  border-color: var(--emblem-border);
  background: #060508;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.55);
}

.tarot-emblem-card.is-mystery::before {
  opacity: 0.28;
}

.tarot-emblem-card.is-mystery .tarot-minor-label {
  color: #a49eb0;
  font-size: 0.84rem;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.tarot-emblem-card.is-mystery:hover,
.tarot-emblem-card.is-mystery:focus-visible {
  border-color: #9e98ac;
  box-shadow: 0 10px 22px rgba(0, 0, 0, 0.65), 0 0 12px rgba(130, 125, 145, 0.2);
}

.tarot-emblem-card.is-pinned {
  border-color: var(--emblem-accent);
  box-shadow: 0 0 0 2px var(--emblem-tint), 0 8px 20px rgba(0, 0, 0, 0.22);
  transform: translateY(-2px);
}

.tarot-emblem-card.is-pinned::after {
  content: "";
  position: absolute;
  top: 9px;
  right: 9px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--emblem-accent);
  box-shadow: 0 0 6px var(--emblem-accent);
}

.tarot-emblem-card.is-mystery.is-pinned {
  border-color: #b8b2c7;
  box-shadow: 0 0 0 2px rgba(184, 178, 199, 0.28), 0 8px 20px rgba(0, 0, 0, 0.6);
}

.divination-rules-box {
  border-left: 3px solid var(--manor-red);
  background: rgba(108, 20, 23, 0.05);
  border-radius: 0 10px 10px 0;
  padding: 0.85rem 1.1rem;
  margin: 0.75rem 0 1.5rem 0;
}

:root[saved-theme="dark"] .divination-rules-box {
  background: rgba(160, 47, 57, 0.1);
}

.divination-rules-box p:first-child {
  margin-top: 0;
}
.divination-rules-box p:last-child {
  margin-bottom: 0;
}

.divination-rules-box h4 {
  margin: 0.9rem 0 0.35rem 0 !important;
  font-size: 0.96rem !important;
  color: var(--manor-red) !important;
}

.divination-rules-box blockquote {
  margin: 0.4rem 0 0.7rem 0 !important;
  padding: 0.25rem 0 0.25rem 0.75rem !important;
  border-left: 2px solid var(--manor-gold-soft) !important;
  font-style: italic;
  opacity: 0.88;
}

.divination-rules-box hr {
  border: none !important;
  border-top: 1px solid var(--manor-gold-soft) !important;
  margin: 0.85rem 0 !important;
}

.major-emblems-grid {
  container-type: inline-size;
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 0.85rem;
  margin: 0.85rem 0 1.75rem 0;
}

.major-emblem-pill {
  --emblem-accent: #8a6a00;
  --emblem-tint: rgba(175, 128, 39, 0.1);
  --emblem-border: rgba(175, 128, 39, 0.48);
  position: relative;
  flex: 0 0 148px;
  width: 148px;
  aspect-ratio: 5 / 8;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-between;
  text-align: center;
  padding: 0.95rem 0.65rem 0.9rem 0.65rem;
  border-radius: 10px;
  border: 1.5px solid var(--emblem-border);
  background:
    radial-gradient(circle at 50% 30%, var(--emblem-tint) 0%, transparent 74%),
    var(--light);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.08);
  box-sizing: border-box;
  transition: transform 0.2s ease, box-shadow 0.2s ease, border-color 0.2s ease;
}

:root[saved-theme="dark"] .major-emblem-pill {
  background:
    radial-gradient(circle at 50% 30%, var(--emblem-tint) 0%, transparent 74%),
    rgba(20, 12, 8, 0.92);
  box-shadow: 0 5px 16px rgba(0, 0, 0, 0.45);
}

.major-emblem-pill::before {
  content: "";
  position: absolute;
  inset: 6px;
  border-radius: 6px;
  border: 1px solid var(--emblem-border);
  opacity: 0.42;
  pointer-events: none;
}

.major-emblem-pill:hover {
  transform: translateY(-3px);
  border-color: var(--emblem-accent);
  box-shadow: 0 8px 20px rgba(0, 0, 0, 0.14), 0 0 14px var(--emblem-tint);
}

:is(.tarot-emblem-card, .major-emblem-pill)[data-major="blood"] {
  --emblem-accent: #9e1b22;
  --emblem-tint: rgba(158, 27, 34, 0.16);
  --emblem-border: rgba(158, 27, 34, 0.62);
}
:root[saved-theme="dark"] :is(.tarot-emblem-card, .major-emblem-pill)[data-major="blood"] {
  --emblem-accent: #d95259;
  --emblem-tint: rgba(217, 82, 89, 0.2);
  --emblem-border: rgba(217, 82, 89, 0.62);
}

:is(.tarot-emblem-card, .major-emblem-pill)[data-major="moon"] {
  --emblem-accent: #1b181f;
  --emblem-tint: rgba(20, 17, 24, 0.22);
  --emblem-border: rgba(27, 24, 31, 0.72);
  background:
    radial-gradient(circle at 50% 24%, rgba(20, 17, 24, 0.2) 0%, rgba(20, 17, 24, 0.08) 100%),
    #e4d8c0;
}
:root[saved-theme="dark"] :is(.tarot-emblem-card, .major-emblem-pill)[data-major="moon"] {
  --emblem-accent: #e6e3ec;
  --emblem-tint: rgba(45, 43, 52, 0.42);
  --emblem-border: rgba(190, 186, 200, 0.45);
  background:
    radial-gradient(circle at 50% 24%, rgba(55, 52, 65, 0.28) 0%, transparent 72%),
    #0b0a0d;
}

:is(.tarot-emblem-card, .major-emblem-pill)[data-major="sky"] {
  --emblem-accent: #275fa8;
  --emblem-tint: rgba(39, 95, 168, 0.16);
  --emblem-border: rgba(39, 95, 168, 0.6);
}
:root[saved-theme="dark"] :is(.tarot-emblem-card, .major-emblem-pill)[data-major="sky"] {
  --emblem-accent: #68a3e8;
  --emblem-tint: rgba(104, 163, 232, 0.2);
  --emblem-border: rgba(104, 163, 232, 0.62);
}

:is(.tarot-emblem-card, .major-emblem-pill)[data-major="ash"] {
  --emblem-accent: #5e5e5b;
  --emblem-tint: rgba(94, 94, 91, 0.18);
  --emblem-border: rgba(94, 94, 91, 0.56);
}
:root[saved-theme="dark"] :is(.tarot-emblem-card, .major-emblem-pill)[data-major="ash"] {
  --emblem-accent: #a6a6a1;
  --emblem-tint: rgba(166, 166, 161, 0.18);
  --emblem-border: rgba(166, 166, 161, 0.52);
}

:is(.tarot-emblem-card, .major-emblem-pill)[data-major="void"] {
  --emblem-accent: #767168;
  --emblem-tint: transparent;
  --emblem-border: rgba(120, 115, 106, 0.46);
  border-style: dashed;
  background: transparent;
  box-shadow: none;
}
:root[saved-theme="dark"] :is(.tarot-emblem-card, .major-emblem-pill)[data-major="void"] {
  --emblem-accent: #a8a298;
  --emblem-tint: transparent;
  --emblem-border: rgba(168, 162, 152, 0.42);
  border-style: dashed;
  background: transparent;
  box-shadow: none;
}

:is(.tarot-emblem-card, .major-emblem-pill)[data-major="sun"] {
  --emblem-accent: #4d4942;
  --emblem-tint: rgba(255, 255, 255, 0.92);
  --emblem-border: rgba(190, 184, 172, 0.85);
  background: radial-gradient(circle at 50% 24%, #ffffff 0%, #f7f4ec 100%);
  box-shadow: 0 4px 14px rgba(255, 255, 255, 0.55), 0 4px 12px rgba(0, 0, 0, 0.08);
}
:root[saved-theme="dark"] :is(.tarot-emblem-card, .major-emblem-pill)[data-major="sun"] {
  --emblem-accent: #f4f1ea;
  --emblem-tint: rgba(255, 255, 255, 0.2);
  --emblem-border: rgba(244, 241, 234, 0.72);
  background:
    radial-gradient(circle at 50% 24%, rgba(255, 255, 255, 0.22) 0%, transparent 72%),
    rgba(42, 39, 36, 0.94);
}

:is(.tarot-emblem-card, .major-emblem-pill)[data-major="earth"] {
  --emblem-accent: #2c6e3b;
  --emblem-tint: rgba(44, 110, 59, 0.16);
  --emblem-border: rgba(44, 110, 59, 0.58);
}
:root[saved-theme="dark"] :is(.tarot-emblem-card, .major-emblem-pill)[data-major="earth"] {
  --emblem-accent: #68b578;
  --emblem-tint: rgba(104, 181, 120, 0.2);
  --emblem-border: rgba(104, 181, 120, 0.58);
}

.major-emblem-icon {
  flex-shrink: 0;
  width: 74px;
  height: 74px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--emblem-accent);
  margin: 0.15rem auto 0 auto;
}

.major-emblem-icon svg {
  width: 68px;
  height: 68px;
  display: block;
}

@container (max-width: 635px) {
  .major-emblem-pill {
    flex: 0 0 124px;
    width: 124px;
    padding: 0.8rem 0.5rem 0.75rem 0.5rem;
  }
  .major-emblem-icon {
    width: 58px;
    height: 58px;
  }
  .major-emblem-icon svg {
    width: 54px;
    height: 54px;
  }
}

@container (max-width: 539px) {
  .major-emblem-pill {
    flex: 0 0 min(168px, calc(50% - 0.45rem));
    width: min(168px, calc(50% - 0.45rem));
    padding: 0.9rem 0.6rem 0.85rem 0.6rem;
  }
  .major-emblem-icon {
    width: 64px;
    height: 64px;
  }
  .major-emblem-icon svg {
    width: 60px;
    height: 60px;
  }
}

.major-emblem-pill > div:last-child {
  width: 100%;
}

.major-emblem-name-row {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.12rem;
}

.major-emblem-pill h3,
.minor-emblem-item h3,
.divination-reading-head h3 {
  scroll-margin-top: 120px;
}

.major-emblem-pill h3,
.minor-emblem-item h3 {
  margin: 0 !important;
  padding: 0 !important;
  border: none !important;
}

.major-emblem-pill h3 {
  font-family: var(--headerFont) !important;
  font-weight: 700 !important;
  font-size: 0.96rem !important;
  color: var(--emblem-accent) !important;
  line-height: 1.25 !important;
}

.major-emblem-color {
  font-size: 0.72rem;
  opacity: 0.74;
  font-family: var(--bodyFont);
  font-weight: 400;
}

.major-emblem-desc {
  margin-top: 0.38rem;
  font-size: 0.76rem;
  line-height: 1.32;
  color: var(--darkgray);
}

.minor-emblems-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.65rem;
  margin: 0.75rem 0 1.25rem 0;
}

@media all and (max-width: 800px) {
  .minor-emblems-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media all and (max-width: 520px) {
  .minor-emblems-grid {
    grid-template-columns: 1fr;
  }
}

.minor-emblem-item {
  border: 1px solid var(--manor-gold-soft);
  border-radius: 8px;
  padding: 0.6rem 0.75rem;
  background: rgba(175, 128, 39, 0.04);
  transition: border-color 0.2s ease, box-shadow 0.2s ease;
}

:root[saved-theme="dark"] .minor-emblem-item {
  background: rgba(23, 13, 8, 0.6);
}

.minor-emblem-item h3 {
  font-family: var(--headerFont) !important;
  font-weight: 700 !important;
  font-size: 0.9rem !important;
  color: var(--manor-red) !important;
  margin-bottom: 0.18rem !important;
  line-height: 1.25 !important;
}

.minor-emblem-desc {
  font-size: 0.8rem;
  line-height: 1.35;
  color: var(--darkgray);
}

@keyframes divinationTargetGlow {
  0%, 100% {
    border-color: var(--manor-gold);
    box-shadow: 0 0 0 2px rgba(212, 175, 55, 0.35), 0 0 20px rgba(212, 175, 55, 0.45);
  }
  50% {
    border-color: #f3d577;
    box-shadow: 0 0 0 3px rgba(243, 213, 119, 0.6), 0 0 30px rgba(243, 213, 119, 0.75);
  }
}

.divination-page .is-target-highlight {
  border-color: #e6c15a !important;
  border-style: solid !important;
  animation: divinationTargetGlow 1.6s ease-in-out infinite !important;
}

.divination-popover {
  position: fixed;
  z-index: 10060;
  width: 270px;
  max-width: calc(100vw - 24px);
  padding: 0.7rem 0.85rem;
  border-radius: 10px;
  background: var(--light);
  border: 1.5px solid var(--manor-gold);
  box-shadow: 0 14px 36px rgba(18, 8, 4, 0.35);
  color: var(--darkgray);
  opacity: 0;
  pointer-events: none;
  transform: translateY(4px);
  transition: opacity 0.16s ease, transform 0.16s ease;
  box-sizing: border-box;
  text-align: left;
}

.divination-popover.is-open {
  opacity: 1;
  pointer-events: auto;
  transform: translateY(0);
}

.divination-popover.is-pinned {
  box-shadow: 0 18px 44px rgba(18, 8, 4, 0.45);
}

.divination-pop-close {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 24px;
  height: 24px;
  padding: 0;
  display: none;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--darkgray);
  opacity: 0.7;
  font-size: 1.05rem;
  line-height: 1;
  cursor: pointer;
}

.divination-popover.is-pinned .divination-pop-close {
  display: inline-flex;
}

.divination-popover.is-pinned .divination-pop-block:first-of-type .divination-pop-title {
  padding-right: 24px;
}

.divination-pop-close:hover {
  opacity: 1;
  color: var(--manor-red);
  background: rgba(160, 47, 57, 0.14);
}

.divination-pop-block + .divination-pop-block {
  margin-top: 0.5rem;
  padding-top: 0.5rem;
  border-top: 1px solid var(--manor-gold-soft);
}

.divination-pop-title {
  font-family: var(--headerFont);
  font-size: 0.86rem;
  font-weight: 700;
  color: var(--manor-red);
}

.divination-pop-sub {
  font-size: 0.74rem;
  opacity: 0.75;
  margin-left: 0.35rem;
  font-family: var(--bodyFont);
  font-weight: 400;
}

.divination-pop-meaning {
  margin-top: 0.18rem;
  font-size: 0.82rem;
  line-height: 1.35;
}
`

const divinationScript = `
function loadDivinationIndex() {
  if (typeof window === "undefined" || typeof fetch !== "function") return Promise.resolve(null);
  if (window.__hdDivinationIndexPromise) return window.__hdDivinationIndexPromise;
  const staticUrl = window.quartzStaticUrl || "/static/";
  const url = staticUrl.replace(/\\/?$/, "/") + "divination-index.json";
  window.__hdDivinationIndexPromise = fetch(url)
    .then(r => (r.ok ? r.json() : null))
    .catch(() => null);
  return window.__hdDivinationIndexPromise;
}

async function initDivinationPage() {
  if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return;
  const articles = document.querySelectorAll("article.divination-page");
  if (articles.length === 0) return;
  const pendingArticles = Array.from(articles).filter(a => {
    const v = a.querySelector(".markdown-preview-view") || a;
    return v.dataset.divinationDone !== "true";
  });
  if (pendingArticles.length === 0) return;

  const MAJOR_KEYS = [
    { match: "кров", key: "blood", svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><path fill="currentColor" d="M263.844 40.344C234.1 213.202 145.594 248.03 145.594 369.22c0 60.804 60.106 105.5 118.25 105.5c59.45 0 115.937-41.803 115.937-99.533c0-116.332-85.2-162.312-115.936-334.843zm-58.28 217.094c-27.963 75.53-5.105 154.567 54.25 179.375c15.185 6.348 31.724 7.714 47.905 6.28c-116.134 49.787-185.836-79.816-102.158-185.656z"/></svg>' },
    { match: "лун", key: "moon", svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><path fill="currentColor" d="M253.125 18.563c-131.53 0-238.375 106.813-238.375 238.343S121.596 495.25 253.125 495.25c131.53 0 238.344-106.815 238.344-238.344c0-131.528-106.816-238.344-238.345-238.344zm-23.938 52.093c40.517 0 77.988 12.904 108.532 34.813a154 154 0 0 0-17.064-.97c-84.157 0-152.375 68.25-152.375 152.406S236.5 409.28 320.656 409.28c5.762 0 11.467-.313 17.063-.936c-30.545 21.91-68.016 34.812-108.533 34.812c-102.98 0-186.28-83.272-186.28-186.25s83.3-186.25 186.28-186.25z"/></svg>' },
    { match: "небес", key: "sky", svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><path fill="currentColor" d="M225.438 18.156c-15.105.14-32.56 2.526-52.407 7.844c-35.26 9.45-65.035 28.973-88.374 54.844c-17.668 13.755-36.98 46.39-51.437 85.97c-16.415 55.046-16.447 120.304-2.157 188.155C34.84 372.91 44.14 385.08 57.5 392.093c13.36 7.01 31.353 8.776 52.688 3.062c13.473-3.608 23.028-12.44 28.812-22.75s7.226-22.05 5.313-29.187c-4.335-16.17-19.078-25.202-32.313-21.658c-9.02 2.417-13.433 10.27-13.5 16.97c-.034 3.35.976 6.065 2.75 7.968s4.493 3.497 10 3.594l-.344 18.687c-9.57-.168-17.87-3.693-23.312-9.53s-7.856-13.482-7.78-20.906c.148-14.85 10.064-30.185 27.342-34.813c24.03-6.434 48.515 9.84 55.22 34.845c3.605 13.45.802 29.11-7.095 43.188c-7.896 14.077-21.48 26.63-40.25 31.656a123 123 0 0 1-12.343 2.624c98.875 90.13 248.893 110.83 349.344 9.72c18.164-18.283 31.29-40.735 38.595-65.127c.02-.063.044-.124.063-.187c9.94-40.298 4.91-84.342-17.5-123.156c-44.153-76.474-142.198-106.276-193.094-78.28c-57.27 23.11-71.688 56.892-76.625 81.874c-21.635 61.008 4.65 135.55 67.686 156.375c43.724 14.443 97.45-5.348 111.656-51.25c9.364-30.262-4.29-66.992-35.437-75.532c-9.543-2.616-20.58-1.58-29.438 2.658s-15.41 11.2-17.78 21.093c-1.297 5.42-.55 11.935 1.906 16.814c2.455 4.88 5.99 8.01 11.25 8.97c1.883.342 4.31-.074 6.28-.845a10.3 10.3 0 0 1-4.343-2.345c-1.39-1.288-3.168-3.693-3.656-6.563c-.78-4.998 2.214-9.82 5.03-11.906c2.818-2.086 5.51-2.925 8.845-2.906c6.21.034 11.453 3.97 14.03 8.125s3.51 8.625 2.97 13.28v.033c-.982 8.283-6.386 14.75-12.533 18.187a29.77 29.77 0 0 1-19.968 3.313c-11.435-2.087-20.017-9.842-24.595-18.938s-5.78-19.644-3.406-29.563c3.774-15.756 14.824-27.336 27.905-33.593c13.08-6.257 28.324-7.683 42.438-3.813c42.675 11.702 60.497 59.787 48.343 99.064c-17.637 56.99-82.493 80.936-135.375 63.47c-68.184-22.526-99.163-97.1-84.28-163.44c-18.918-16.436-34.28-39.526-40.47-62.624c-14.74-55.014 32.67-114.382 82.19-130.563c42.26-13.775 79.575 5.404 60.124 39.094c33.446-28.243 15.37-79.8-57.406-79.124z"/></svg>' },
    { match: "пеп", key: "ash", svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><path fill="currentColor" d="M260.28 71.406c-12.493.18-23.276 7.03-35.31 16.313C160.78 137.22 81.93 205.86 59.874 254c-8.294-11.01-37.188-8.578-37.188 6.656c0 13.07 20.105 16.687 31.594 11.094c-.615 4.334-.52 8.38.345 12.125c-6.367 1.883-11.28 5.995-11.28 12.28c0 13.762 22.29 17.075 33.343 10.158a203 203 0 0 0 15.812 7.812c-.82 1.512-1.25 3.237-1.25 5.156c0 11.616 15.868 15.766 27.47 12.626c-.146.71-.22 1.472-.22 2.25c0 18.294 39.406 18.13 39.406 0c0-.147-.026-.293-.03-.437c14.275 2.734 29.115 4.778 44.28 6.155c3.003 14.32 32.657 14.91 38.25 2.063c15.032.29 30.163 0 45.156-.875c-.136.693-.25 1.43-.25 2.187c0 14.17 23.653 17.252 34.313 9.5c11.71 17.38 56 14.1 56-9.375c0-2.304-.407-4.408-1.188-6.313c9.565 4.504 22.57 5.225 33.25 2.157c2.438 16.508 39.282 15.748 39.282-1.783c0-9.43-10.643-13.827-20.876-13.406c.577-1.795.906-3.732.906-5.81c0-1.85-.26-3.57-.72-5.19c5.083-1.994 9.978-4.1 14.658-6.28c12.24-5.705 17.59-14.928 17.687-26.563c11.533 5.37 31.313 1.566 31.313-11.28c0-14.457-25.064-17.168-35.22-8.657c-18.55-51.64-99.242-128.954-160.78-175.188c-13.177-9.9-23.94-13.796-33.657-13.656M479.314 302.5c-9.854.043-19.72 4.577-19.72 13.47c0 18.293 39.407 18.13 39.407 0c0-9.066-9.834-13.513-19.688-13.47zM34.97 314.063c-9.854.043-19.72 4.576-19.72 13.468c0 18.296 39.406 18.13 39.406 0c0-9.064-9.834-13.51-19.687-13.467zM80.374 342.5c-10.71.047-21.43 4.817-22.156 14.156c-10.41-.53-21.5 3.978-21.5 13.406c0 17.342 35.404 18.098 39.093 2.688c12.385 1.59 26.75-3.445 26.75-15.063c0-10.204-11.096-15.236-22.188-15.187zm89.22 10.406c-6.657.03-13.32 2.1-16.94 6.188c-13.492-2.84-30.874 2.275-30.874 15.094c0 19.417 37.687 21.175 45.157 5.718c10.654.872 22.344-3.65 22.344-13.53c0-9.066-9.833-13.513-19.686-13.47zm89.186 1.625c-9.852.044-19.717 4.578-19.717 13.47c0 18.294 39.437 18.13 39.437 0c0-9.065-9.866-13.512-19.72-13.47m210.626 6.064c-12.95.056-25.906 6.03-25.906 17.72c0 24.043 51.78 23.826 51.78-.002c0-11.913-12.923-17.775-25.874-17.718m-75.187 7.125c-9.854.042-19.72 4.575-19.72 13.467c0 18.295 39.438 18.13 39.438 0c0-9.064-9.866-13.51-19.72-13.468zm-181.283 13.75c-11.298.048-22.593 5.24-22.593 15.436c0 12.487 16.006 17.455 28.97 15.063c6.844 18.704 50.905 16.82 50.905-5.158c0-15.218-21.107-20.517-36.376-16.28c-3.558-6.105-12.228-9.1-20.906-9.063zm121.844 6.936c-6.21.027-12.443 1.842-16.186 5.406c-11.597-4.94-30.78-1.042-30.78 11.375c-.002 14.898 26.137 17.537 35.842 8.22c11.597 5.024 30.813 1.126 30.813-11.532c0-9.065-9.836-13.512-19.69-13.47zM94.44 390.97c-11.3.048-22.626 5.24-22.626 15.436c0 20.978 45.22 20.79 45.22 0c0-10.394-11.296-15.487-22.594-15.437zm335.06 13.84c-11.092.05-22.188 5.146-22.188 15.157c0 20.594 44.375 20.41 44.375 0c0-10.206-11.095-15.206-22.187-15.158zm-270.656 1.844c-11.3.05-22.594 5.24-22.594 15.438c0 20.978 45.188 20.79 45.188 0c0-10.395-11.296-15.487-22.594-15.438"/></svg>' },
    { match: "пуст", key: "void", svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><path fill="currentColor" d="M19.188 17.5v152.063C66.86 258.63 151.98 320.656 248.28 341.092a76.4 76.4 0 0 0 23.064 3.563c6.747 0 13.288-.884 19.53-2.53c-47.547 33.525-105.556 53.155-168.187 53.155c-36.77 0-71.258-7.8-103.5-20.342v35.625c39.863 9.25 78.667 13.034 114.188 10.812c22.572-1.413 43.213-4.7 63.063-10.53c-45.634 33.337-107.435 50.03-177.25 49.686v29.44c6.82.457 13.417.874 20.343.874c132.277 0 245.515-77.08 300.283-188.28c.174-.357.357-.708.53-1.064c.236-.48.463-.953.688-1.438c-.046.417-.076.835-.124 1.25c-7.255 62.57-34.964 122.59-82.937 170.563c-7.697 7.696-15.647 14.944-23.94 21.594h104.595c28.33-57.514 37.687-120.485 29.125-180.72c-3.284-23.093-8.64-45.25-16.938-67.188c53.172 71.838 78.54 160.38 71.47 247.907h73.374C492.68 363.235 416.173 252.043 305.406 199c-.273-.13-.538-.276-.812-.406a74 74 0 0 0-3.375-1.53c-.6-.278-1.183-.573-1.783-.845c.102.086.21.16.313.25a76 76 0 0 0-13.5-4c61.317-7.77 125.604 3.935 183.25 37.218c8.896 5.135 17.562 10.86 25.656 16.78v-94.655c-22.682-5.175-45.22-7.668-68.125-7.97c-66.77-.874-133.078 18.29-189.186 54.876c-9.19 4.476-17.36 10.758-24.063 18.343c24.015-56.973 66.21-107.004 123.69-140.188c49.576-28.623 104.276-41.016 157.686-39V17.5h-118.78c-41.383 17.778-79.457 43.683-111.282 75.656c16.34-27.53 36.19-52.736 58.594-75.656h-42.032c-60.804 67.31-91.872 156.46-87 245.656a77 77 0 0 0-.156 4.656c0 14.815 4.25 28.65 11.563 40.407c-47.44-37.913-83.766-90.83-100.625-153.75c-12.45-46.46-12.248-92.975-2.657-136.97H19.188zm252.156 192.188c32.223 0 58.156 25.902 58.156 58.125s-25.933 58.156-58.156 58.156c-11.938 0-23.007-3.57-32.22-9.69a45.4 45.4 0 0 0 20.72 4.97c25.67 0 46.438-20.802 46.437-46.47c.003-23.096-16.51-42.202-38.592-45.81c10.03 6.777 17 18.396 17 31.405c0 20.813-17.123 37.313-37.938 37.313c-13.864 0-25.89-7.378-32.438-18.532a59 59 0 0 1-1.125-11.344c0-32.223 25.934-58.125 58.157-58.125z"/></svg>' },
    { match: "солн", key: "sun", svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><path fill="currentColor" d="M320.063 19.72c-72.258 14.575-19.248 71.693-74.344 108.81c4.846-.49 9.746-.702 14.655-.624c16.288.26 32.785 3.72 48.594 10.72a126 126 0 0 1 14.25 7.405c12.107-47.476-37.103-96.38-3.158-126.31zM136.75 44.47c-40.76 61.357 36.984 64.33 24.406 129.405c17.407-21.255 41.17-35.9 67.156-42.313c-25.006-42.138-94.4-41.924-91.562-87.093zm297.313 75.405c-32.547.872-45.475 46.314-96.594 36.22c21.35 17.42 36.034 41.25 42.467 67.31c42.306-24.92 42.053-94.466 87.282-91.624c-13.43-8.92-24.06-12.15-33.158-11.905zm-177.97 26.656c-23.656.46-46.53 8.82-64.906 23.626l18.657 36.156L170 193.156a107.6 107.6 0 0 0-9.406 16.938c-8.726 19.708-11.002 40.59-7.78 60.344l44.78 2.125l-34 30.312c10.798 20.622 28.414 37.852 51.406 48.03a108 108 0 0 0 9.313 3.626l24.53-38.25l9.095 43.814c27.3.075 53.737-10.387 73.593-29.188l-19.186-37.125l38.406 12.658a109 109 0 0 0 5.03-9.938c9.746-22.01 11.457-45.498 6.44-67.22l-37.626-1.75l27.687-24.718c-10.83-20.194-28.236-37.07-50.874-47.093a107 107 0 0 0-4.125-1.72l-25.874 40.313l-9.906-47.75c-.5-.016-1-.023-1.5-.032c-1.3-.02-2.61-.024-3.906 0zM133.407 186.5c-41.652.725-82.483 34.847-108.72 5.094c14.573 72.234 71.664 19.3 108.783 74.312c-2.154-20.972.934-42.758 10.06-63.375a126 126 0 0 1 7.345-14.093c-5.822-1.47-11.642-2.038-17.47-1.937zm249.5 53.97a124.65 124.65 0 0 1-10.03 63.624l-.188.375a126 126 0 0 1-7.22 13.78c47.524 12.244 96.507-37.137 126.47-3.156c-14.603-72.388-71.92-19.04-109.032-74.625zM136.53 283.405c-42.123 25.014-41.928 94.37-87.093 91.53c61.422 40.803 64.322-37.123 129.594-24.342c-21.344-17.385-36.03-41.167-42.5-67.188zm219.064 48.906c-17.406 21.46-41.236 36.24-67.344 42.72c24.944 42.263 94.497 42.004 91.656 87.218c40.867-61.52-37.402-64.358-24.312-129.938M193.406 360.72c-12.047 47.456 37.087 96.33 3.156 126.25c72.305-14.587 19.195-71.79 74.47-108.908c-21.04 2.204-42.898-.9-63.594-10.062a126 126 0 0 1-14.032-7.28"/></svg>' },
    { match: "тверд", key: "earth", svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><path fill="currentColor" d="m253.8 15.56l-79.9 84.11l2.3 58.83l50.6 36.2l31.9 182l10.8-26.9l11.8-235.4l18.7 1l-9.1 181l28.3-70.8l8.2-108l.9-17.93zm139 50.57l-46.6 50.77l-3.9 51.1l10.6-26.2l30.4-13.7c3.2-20.6 6.3-41.3 9.5-61.97m60.3 51.17l-85.7 38.4l-102.6 255.9l14.6 83.3h7.8l147.6-293.1l16.7 8.4l-143.4 284.7h24.4l146.6-291.8zm-340.2 18.9l-54.11 99.1l69.11 259.6h93.6l-51.1-274.8l18.3-3.4l51.8 278.2h19.9l-50.7-289.4zm358.3 260.4l-65.8-5.2l-49.8 99.2l69.8-36.7zm-435.96-28l42.47 126.7h30.99L80.6 389.9z"/></svg>' },
  ];

  function detectMajorMeta(name) {
    const low = (name || "").toLowerCase();
    return MAJOR_KEYS.find(k => low.startsWith(k.match)) || {
      key: "default",
      svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="7"/></svg>'
    };
  }

  function unwrapHeading(el) {
    if (!el) return null;
    if (/^H[1-6]$/.test(el.tagName)) return el;
    if (el.matches && el.matches("[class*='el-h']")) {
      return el.querySelector("h1, h2, h3, h4, h5, h6");
    }
    return null;
  }

  function unwrapList(el) {
    if (!el) return null;
    if (el.tagName === "UL" || el.tagName === "OL") return el;
    if (el.matches && el.matches("[class*='el-ul'], [class*='el-ol']")) {
      return el.querySelector("ul, ol");
    }
    return null;
  }

  function cleanHeadingText(h) {
    const clone = h.cloneNode(true);
    clone.querySelectorAll("a[role='anchor'], .heading-collapse-indicator, .svg-icon, .right-triangle").forEach(n => n.remove());
    return clone.textContent.trim();
  }

  function stripHeadingControls(h) {
    h.querySelectorAll("a[role='anchor'], .heading-collapse-indicator, .svg-icon, .right-triangle").forEach(n => n.remove());
  }

  function parseEmblemDesc(raw) {
    const m = (raw || "").trim().match(/^(?:\\(([^)]+)\\)\\s*[—–-]\\s*)?(.+)$/);
    if (!m) return { color: "", meaning: (raw || "").trim() };
    return { color: (m[1] || "").trim(), meaning: m[2].trim() };
  }

  function parseEmblemBullet(raw) {
    const m = (raw || "").trim().match(/^(.+?)(?:\\s*\\(([^)]+)\\))?\\s*[—–-]\\s*(.+)$/);
    if (!m) return null;
    return { name: m[1].trim(), color: (m[2] || "").trim(), meaning: m[3].trim() };
  }

  const indexData = await loadDivinationIndex();
  const majorMap = new Map();
  const minorMap = new Map();

  if (indexData) {
    (indexData.major || []).forEach(e => {
      majorMap.set(e.name.toLowerCase(), { ...e, meta: detectMajorMeta(e.name) });
    });
    (indexData.minor || []).forEach(e => {
      minorMap.set(e.name.toLowerCase(), e);
    });
  }

  const hasHover = typeof window.matchMedia === "function" && window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  let pop = document.querySelector(".divination-popover");
  if (!pop) {
    pop = document.createElement("div");
    pop.className = "divination-popover";
    document.body.appendChild(pop);
  }
  let popHideTimer = null;
  let pinnedCardEl = null;
  let pinnedStartRectTop = 0;

  function closePop() {
    clearTimeout(popHideTimer);
    pop.classList.remove("is-open", "is-pinned");
    if (pinnedCardEl) {
      pinnedCardEl.classList.remove("is-pinned");
      pinnedCardEl.setAttribute("aria-pressed", "false");
      pinnedCardEl = null;
    }
  }
  function scheduleClosePop() {
    if (pinnedCardEl) return;
    clearTimeout(popHideTimer);
    popHideTimer = setTimeout(closePop, 120);
  }
  function positionPop(anchorRect) {
    const pad = 10;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const r = pop.getBoundingClientRect();
    const left = Math.max(pad, Math.min(vw - r.width - pad, anchorRect.left));
    const below = vh - anchorRect.bottom - pad;
    const rawTop = below >= r.height + 8 ? anchorRect.bottom + 8 : anchorRect.top - r.height - 8;
    const top = Math.max(pad, Math.min(vh - r.height - pad, rawTop));
    pop.style.left = Math.round(left) + "px";
    pop.style.top = Math.round(top) + "px";
  }

  function renderPopContent(entry) {
    pop.innerHTML = "";
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "divination-pop-close";
    closeBtn.title = "Закрыть";
    closeBtn.setAttribute("aria-label", "Закрыть");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      closePop();
    });
    pop.appendChild(closeBtn);

    if (entry.isMystery) {
      const block = document.createElement("div");
      block.className = "divination-pop-block";
      const title = document.createElement("div");
      title.className = "divination-pop-title";
      title.textContent = "Карта тайны";
      const sub = document.createElement("span");
      sub.className = "divination-pop-sub";
      sub.textContent = "(чёрная карта)";
      title.appendChild(sub);
      const desc = document.createElement("div");
      desc.className = "divination-pop-meaning";
      desc.textContent = "Полностью чёрная карта из колоды без эмблемы — скрытая часть расклада (недостающая до 4 карт).";
      block.appendChild(title);
      block.appendChild(desc);
      pop.appendChild(block);
      return;
    }

    const { majorInfo, minorInfo, majorRaw, minorRaw } = entry;
    const majorBlock = document.createElement("div");
    majorBlock.className = "divination-pop-block";
    const mTitle = document.createElement("div");
    mTitle.className = "divination-pop-title";
    mTitle.textContent = majorInfo ? majorInfo.name : majorRaw;
    if (majorInfo && majorInfo.color) {
      const sub = document.createElement("span");
      sub.className = "divination-pop-sub";
      sub.textContent = "(" + majorInfo.color + ")";
      mTitle.appendChild(sub);
    }
    const mDesc = document.createElement("div");
    mDesc.className = "divination-pop-meaning";
    mDesc.textContent = majorInfo ? majorInfo.meaning : "Старшая эмблема";
    majorBlock.appendChild(mTitle);
    majorBlock.appendChild(mDesc);
    pop.appendChild(majorBlock);

    if (minorRaw) {
      const minorBlock = document.createElement("div");
      minorBlock.className = "divination-pop-block";
      const minTitle = document.createElement("div");
      minTitle.className = "divination-pop-title";
      minTitle.textContent = minorInfo ? minorInfo.name : minorRaw;
      const minDesc = document.createElement("div");
      minDesc.className = "divination-pop-meaning";
      minDesc.textContent = minorInfo ? minorInfo.meaning : "Младшая эмблема";
      minorBlock.appendChild(minTitle);
      minorBlock.appendChild(minDesc);
      pop.appendChild(minorBlock);
    }
  }

  function openHoverPop(cardEl, entry) {
    if (!hasHover || pinnedCardEl) return;
    clearTimeout(popHideTimer);
    renderPopContent(entry);
    pop.classList.remove("is-pinned");
    pop.classList.add("is-open");
    positionPop(cardEl.getBoundingClientRect());
  }

  function togglePinnedPop(cardEl, entry) {
    clearTimeout(popHideTimer);
    if (pinnedCardEl === cardEl && pop.classList.contains("is-open")) {
      closePop();
      return;
    }
    if (pinnedCardEl) {
      pinnedCardEl.classList.remove("is-pinned");
      pinnedCardEl.setAttribute("aria-pressed", "false");
    }
    pinnedCardEl = cardEl;
    pinnedStartRectTop = cardEl.getBoundingClientRect().top;
    pinnedCardEl.classList.add("is-pinned");
    pinnedCardEl.setAttribute("aria-pressed", "true");
    renderPopContent(entry);
    pop.classList.add("is-open", "is-pinned");
    positionPop(cardEl.getBoundingClientRect());
  }

  pop.addEventListener("mouseenter", () => clearTimeout(popHideTimer));
  pop.addEventListener("mouseleave", scheduleClosePop);

  articles.forEach(article => {
    const view = article.querySelector(".markdown-preview-view") || article;
    if (view.dataset.divinationDone === "true") return;
    view.dataset.divinationDone = "true";

    // Pass 1: Transform "## Старшие Эмблемы" & "## Младшие Эмблемы" (either H3 headings or bullet lists)
    const children = Array.from(view.children);
    let currentSub = "";
    let emblemGrid = null;

    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (!child.parentNode) continue;

      const h = unwrapHeading(child);
      if (h) {
        if (h.tagName === "H1") {
          currentSub = "";
          emblemGrid = null;
          continue;
        }
        if (h.tagName === "H2") {
          const t = cleanHeadingText(h).toLowerCase();
          if (t.includes("старш")) currentSub = "major";
          else if (t.includes("младш")) currentSub = "minor";
          else currentSub = "";
          emblemGrid = null;
          continue;
        }
        if (h.tagName === "H3" && currentSub) {
          const name = cleanHeadingText(h);
          stripHeadingControls(h);
          const bodyParts = [];
          const toRemove = [];

          let j = i + 1;
          while (j < children.length) {
            const sib = children[j];
            if (unwrapHeading(sib)) break;
            const txt = sib.textContent.trim();
            if (txt) bodyParts.push(txt);
            toRemove.push(sib);
            j++;
          }
          i = j - 1;

          const parsed = parseEmblemDesc(bodyParts.join(" "));
          if (!emblemGrid) {
            emblemGrid = document.createElement("div");
            emblemGrid.className = currentSub === "major" ? "major-emblems-grid" : "minor-emblems-grid";
            child.parentNode.insertBefore(emblemGrid, child);
          }

          if (currentSub === "major") {
            const meta = detectMajorMeta(name);
            majorMap.set(name.toLowerCase(), { name, ...parsed, meta });

            const card = document.createElement("div");
            card.className = "major-emblem-pill";
            card.dataset.major = meta.key;
            if (h.id) card.dataset.anchorId = h.id;

            const icon = document.createElement("div");
            icon.className = "major-emblem-icon";
            icon.innerHTML = meta.svg;

            const body = document.createElement("div");
            const nameRow = document.createElement("div");
            nameRow.className = "major-emblem-name-row";
            nameRow.appendChild(h);
            if (parsed.color) {
              const cSpan = document.createElement("span");
              cSpan.className = "major-emblem-color";
              cSpan.textContent = "(" + parsed.color + ")";
              nameRow.appendChild(cSpan);
            }

            const desc = document.createElement("div");
            desc.className = "major-emblem-desc";
            desc.textContent = parsed.meaning;

            body.appendChild(nameRow);
            body.appendChild(desc);
            card.appendChild(icon);
            card.appendChild(body);
            emblemGrid.appendChild(card);
          } else {
            minorMap.set(name.toLowerCase(), { name, ...parsed });

            const card = document.createElement("div");
            card.className = "minor-emblem-item";
            if (h.id) card.dataset.anchorId = h.id;
            card.appendChild(h);

            const desc = document.createElement("div");
            desc.className = "minor-emblem-desc";
            desc.textContent = parsed.meaning;
            card.appendChild(desc);
            emblemGrid.appendChild(card);
          }

          toRemove.forEach(el => el.parentNode && el.remove());
          child.parentNode && child.remove();
          continue;
        }
      }

      const list = unwrapList(child);
      if (list && currentSub) {
        const items = Array.from(list.children).filter(li => li.tagName === "LI");
        if (items.length === 0) continue;

        if (!emblemGrid) {
          emblemGrid = document.createElement("div");
          emblemGrid.className = currentSub === "major" ? "major-emblems-grid" : "minor-emblems-grid";
          child.parentNode.insertBefore(emblemGrid, child);
        }

        items.forEach(li => {
          const parsed = parseEmblemBullet(li.textContent.trim());
          if (!parsed) return;
          if (currentSub === "major") {
            const meta = detectMajorMeta(parsed.name);
            majorMap.set(parsed.name.toLowerCase(), { ...parsed, meta });

            const card = document.createElement("div");
            card.className = "major-emblem-pill";
            card.dataset.major = meta.key;

            const icon = document.createElement("div");
            icon.className = "major-emblem-icon";
            icon.innerHTML = meta.svg;

            const body = document.createElement("div");
            const nameRow = document.createElement("div");
            nameRow.className = "major-emblem-name-row";
            const h3 = document.createElement("h3");
            h3.textContent = parsed.name;
            nameRow.appendChild(h3);
            if (parsed.color) {
              const cSpan = document.createElement("span");
              cSpan.className = "major-emblem-color";
              cSpan.textContent = "(" + parsed.color + ")";
              nameRow.appendChild(cSpan);
            }
            const desc = document.createElement("div");
            desc.className = "major-emblem-desc";
            desc.textContent = parsed.meaning;
            body.appendChild(nameRow);
            body.appendChild(desc);
            card.appendChild(icon);
            card.appendChild(body);
            emblemGrid.appendChild(card);
          } else {
            minorMap.set(parsed.name.toLowerCase(), parsed);
            const card = document.createElement("div");
            card.className = "minor-emblem-item";
            const h3 = document.createElement("h3");
            h3.textContent = parsed.name;
            const desc = document.createElement("div");
            desc.className = "minor-emblem-desc";
            desc.textContent = parsed.meaning;
            card.appendChild(h3);
            card.appendChild(desc);
            emblemGrid.appendChild(card);
          }
        });
        child.remove();
      }
    }

    // Pass 2: Transform readings (default before any other H1, or under "# Расклады") and "# Правила..."
    const updatedChildren = Array.from(view.children);
    let activeH1 = "readings";
    let readingsWrap = null;
    let rulesWrap = null;

    for (let i = 0; i < updatedChildren.length; i++) {
      const node = updatedChildren[i];
      if (!node.parentNode) continue;

      const h = unwrapHeading(node);
      if (h && h.tagName === "H1") {
        const title = cleanHeadingText(h).toLowerCase();
        if (title.includes("расклад")) activeH1 = "readings";
        else if (title.includes("правил") || title.includes("трактовк")) activeH1 = "rules";
        else activeH1 = "";
        readingsWrap = null;
        rulesWrap = null;
        continue;
      }

      if (activeH1 === "rules") {
        if (!rulesWrap) {
          rulesWrap = document.createElement("div");
          rulesWrap.className = "divination-rules-box";
          node.parentNode.insertBefore(rulesWrap, node);
        }
        rulesWrap.appendChild(node);
        continue;
      }

      if (activeH1 === "readings" && h && h.tagName === "H3") {
        if (!readingsWrap) {
          readingsWrap = document.createElement("div");
          readingsWrap.className = "divination-readings-list";
          node.parentNode.insertBefore(readingsWrap, node);
        }

        const readingCard = document.createElement("div");
        readingCard.className = "divination-reading-card";
        if (h.id) readingCard.dataset.anchorId = h.id;

        const head = document.createElement("div");
        head.className = "divination-reading-head";
        stripHeadingControls(h);
        head.appendChild(h);

        let accuracyText = "";
        const cardPairs = [];
        const toRemove = [node];

        let j = i + 1;
        while (j < updatedChildren.length) {
          const sib = updatedChildren[j];
          const sibH = unwrapHeading(sib);
          if (sibH && (sibH.tagName === "H1" || sibH.tagName === "H2" || sibH.tagName === "H3")) break;

          const list = unwrapList(sib);
          if (list) {
            Array.from(list.children).forEach(li => {
              if (li.tagName !== "LI") return;
              const raw = li.textContent.trim();
              if (!raw) return;
              const parts = raw.split(/\\s*[·•|\\/]\\s*|\\s+[—–-]\\s+|\\s+/).map(s => s.trim()).filter(Boolean);
              if (parts.length >= 2) {
                cardPairs.push({ majorRaw: parts[0], minorRaw: parts.slice(1).join(" ") });
              } else if (parts.length === 1) {
                cardPairs.push({ majorRaw: parts[0], minorRaw: "" });
              }
            });
            toRemove.push(sib);
          } else {
            const txt = sib.textContent.trim();
            if (/^точность\\s*:/i.test(txt)) {
              accuracyText = txt;
              toRemove.push(sib);
            }
          }
          j++;
        }
        i = j - 1;

        const questionText = cleanHeadingText(h);

        if (accuracyText) {
          const badge = document.createElement("span");
          const isUnknown = /\\?/.test(accuracyText);
          badge.className = "divination-accuracy-badge" + (isUnknown ? "" : " is-known");
          badge.textContent = accuracyText;
          head.appendChild(badge);
        }

        const resolvedPairs = cardPairs.map(({ majorRaw, minorRaw }) => {
          const fullLower = (majorRaw + (minorRaw ? " " + minorRaw : "")).trim().toLowerCase();
          if (fullLower === "тайна" || fullLower === "карта тайны" || fullLower === "карты тайны") {
            return {
              isMystery: true,
              majorRaw: "",
              minorRaw: "",
              majorInfo: null,
              minorInfo: null,
              majorName: "Карта тайны",
              minorName: "",
            };
          }
          const majorInfo = majorMap.get(majorRaw.toLowerCase()) || null;
          const minorInfo = minorMap.get(minorRaw.toLowerCase()) || null;
          return {
            isMystery: false,
            majorRaw,
            minorRaw,
            majorInfo,
            minorInfo,
            majorName: majorInfo ? majorInfo.name : majorRaw,
            minorName: minorInfo ? minorInfo.name : minorRaw,
          };
        });

        while (resolvedPairs.length > 0 && resolvedPairs.length < 4) {
          resolvedPairs.push({
            isMystery: true,
            majorRaw: "",
            minorRaw: "",
            majorInfo: null,
            minorInfo: null,
            majorName: "Карта тайны",
            minorName: "",
          });
        }

        const copyLines = [questionText];
        if (accuracyText) copyLines.push(accuracyText);
        resolvedPairs.forEach(({ isMystery, majorName, minorName }) => {
          if (isMystery) {
            copyLines.push("- Карта тайны");
          } else {
            copyLines.push(minorName ? ("- " + majorName + " - " + minorName) : ("- " + majorName));
          }
        });
        const copyText = copyLines.join("\\n");
        readingCard.dataset.copyText = copyText;

        const copyIconSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
        const checkIconSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';

        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "divination-copy-btn";
        copyBtn.title = "Скопировать расклад";
        copyBtn.setAttribute("aria-label", "Скопировать расклад");
        copyBtn.innerHTML = copyIconSvg;
        let copyResetTimer = null;
        copyBtn.addEventListener("click", async (e) => {
          e.stopPropagation();
          let ok = false;
          try {
            if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
              await navigator.clipboard.writeText(copyText);
              ok = true;
            }
          } catch {
            ok = false;
          }
          if (!ok) {
            const ta = document.createElement("textarea");
            ta.value = copyText;
            ta.style.position = "fixed";
            ta.style.opacity = "0";
            document.body.appendChild(ta);
            ta.select();
            try { ok = document.execCommand("copy"); } catch { ok = false; }
            ta.remove();
          }
          if (ok) {
            clearTimeout(copyResetTimer);
            copyBtn.classList.add("is-copied");
            copyBtn.innerHTML = checkIconSvg;
            copyResetTimer = setTimeout(() => {
              copyBtn.classList.remove("is-copied");
              copyBtn.innerHTML = copyIconSvg;
            }, 1600);
          }
        });

        readingCard.appendChild(head);

        if (resolvedPairs.length > 0) {
          const spread = document.createElement("div");
          spread.className = "divination-spread";

          function bindCardInteractions(tCard, entry) {
            tCard.setAttribute("aria-pressed", "false");
            if (hasHover) {
              tCard.addEventListener("mouseenter", () => openHoverPop(tCard, entry));
              tCard.addEventListener("mouseleave", scheduleClosePop);
            }
            tCard.addEventListener("click", (e) => {
              e.stopPropagation();
              togglePinnedPop(tCard, entry);
            });
            tCard.addEventListener("keydown", (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                togglePinnedPop(tCard, entry);
              }
            });
          }

          resolvedPairs.forEach((entry) => {
            const { isMystery, majorRaw, majorInfo, majorName, minorName } = entry;
            if (isMystery) {
              const tCard = document.createElement("div");
              tCard.className = "tarot-emblem-card is-mystery";
              tCard.tabIndex = 0;

              const bot = document.createElement("div");
              bot.className = "tarot-card-bottom";
              const minEl = document.createElement("div");
              minEl.className = "tarot-minor-label";
              minEl.textContent = "Карта тайны";
              const orn = document.createElement("div");
              orn.className = "tarot-card-ornament";
              orn.textContent = "✦";
              bot.appendChild(minEl);
              bot.appendChild(orn);

              tCard.appendChild(bot);
              bindCardInteractions(tCard, entry);
              spread.appendChild(tCard);
              return;
            }

            const meta = majorInfo ? majorInfo.meta : detectMajorMeta(majorRaw);

            const tCard = document.createElement("div");
            tCard.className = "tarot-emblem-card";
            tCard.tabIndex = 0;
            tCard.dataset.major = meta.key;

            const top = document.createElement("div");
            top.className = "tarot-card-top";
            const sigil = document.createElement("div");
            sigil.className = "tarot-sigil";
            sigil.innerHTML = meta.svg;
            const majEl = document.createElement("div");
            majEl.className = "tarot-major-label";
            majEl.textContent = majorName;
            top.appendChild(sigil);
            top.appendChild(majEl);

            const bot = document.createElement("div");
            bot.className = "tarot-card-bottom";
            const minEl = document.createElement("div");
            minEl.className = "tarot-minor-label";
            minEl.textContent = minorName;
            const orn = document.createElement("div");
            orn.className = "tarot-card-ornament";
            orn.textContent = "✦";
            bot.appendChild(minEl);
            bot.appendChild(orn);

            tCard.appendChild(top);
            tCard.appendChild(bot);
            bindCardInteractions(tCard, entry);
            spread.appendChild(tCard);
          });

          readingCard.appendChild(spread);
        }

        const actions = document.createElement("div");
        actions.className = "divination-reading-actions";
        actions.appendChild(copyBtn);
        readingCard.appendChild(actions);

        toRemove.forEach(el => {
          if (el !== node && el.parentNode) el.remove();
        });
        if (node.parentNode) node.remove();

        readingsWrap.appendChild(readingCard);
      }
    }
  });

  function focusDivinationTarget(explicitHash) {
    const rawHash = typeof explicitHash === "string" ? explicitHash : window.location.hash;
    if (!rawHash || rawHash === "#") return;

    let hashId = rawHash.replace(/^#/, "");
    try {
      hashId = decodeURIComponent(hashId);
    } catch {
      // Keep raw hashId
    }
    const normalized = hashId.trim().toLowerCase();
    if (!normalized) return;

    const allTargets = Array.from(document.querySelectorAll("article.divination-page .major-emblem-pill, article.divination-page .minor-emblem-item, article.divination-page .divination-reading-card"));
    const targetCard = allTargets.find(c => {
      const cid = (c.dataset.anchorId || "").toLowerCase();
      if (cid === normalized) return true;
      const heading = c.querySelector("h2[id], h3[id]");
      return Boolean(heading && heading.id.toLowerCase() === normalized);
    });
    if (!targetCard) return;

    clearTimeout(window.__hdDivHighlightTimer);
    allTargets.forEach(c => c.classList.remove("is-target-highlight"));
    targetCard.classList.add("is-target-highlight");

    requestAnimationFrame(() => {
      targetCard.scrollIntoView({ behavior: "smooth", block: "center" });
    });

    window.__hdDivHighlightTimer = setTimeout(() => {
      targetCard.classList.remove("is-target-highlight");
    }, 5000);
  }

  if (!window.__hdDivHashBound) {
    window.__hdDivHashBound = true;
    window.addEventListener("hashchange", () => focusDivinationTarget());
    document.addEventListener("click", (e) => {
      const a = e.target && e.target.closest ? e.target.closest("a[href*='#']") : null;
      if (!a) return;
      try {
        const url = new URL(a.href, window.location.href);
        if (url.pathname === window.location.pathname && url.hash) {
          setTimeout(() => focusDivinationTarget(url.hash), 0);
        }
      } catch {
        // Ignore invalid URL
      }
    });
  }

  focusDivinationTarget();

  const onDocClick = (e) => {
    if (!pop.classList.contains("is-open")) return;
    if (pop.contains(e.target) || (e.target && e.target.closest && e.target.closest(".tarot-emblem-card"))) return;
    closePop();
  };
  document.addEventListener("click", onDocClick);

  const onDocKeydown = (e) => {
    if (e.key === "Escape") closePop();
  };
  document.addEventListener("keydown", onDocKeydown);

  const onRepositionPop = () => {
    if (!pinnedCardEl || !pop.classList.contains("is-open")) return;
    const rect = pinnedCardEl.getBoundingClientRect();
    const vh = window.innerHeight;
    const scrolledDist = Math.abs(rect.top - pinnedStartRectTop);
    const maxDrift = Math.max(180, vh * 0.32);
    if (rect.bottom < 90 || rect.top > vh - 40 || scrolledDist > maxDrift) {
      closePop();
      return;
    }
    positionPop(rect);
  };
  document.addEventListener("scroll", onRepositionPop, { passive: true, capture: true });
  window.addEventListener("resize", onRepositionPop);

  const onDocCopy = (e) => {
    if (!e.clipboardData || typeof window.getSelection !== "function") return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    const cards = Array.from(document.querySelectorAll("article.divination-page .divination-reading-card"));
    const selectedCards = cards.filter(card => {
      if (!card.dataset.copyText || !range.intersectsNode(card)) return false;
      const spread = card.querySelector(".divination-spread");
      return Boolean(spread && range.intersectsNode(spread));
    });
    if (selectedCards.length === 0) return;

    e.preventDefault();
    e.clipboardData.setData("text/plain", selectedCards.map(c => c.dataset.copyText).join("\\n\\n"));
  };
  document.addEventListener("copy", onDocCopy);

  if (window.addCleanup) {
    window.addCleanup(() => {
      clearTimeout(popHideTimer);
      document.removeEventListener("click", onDocClick);
      document.removeEventListener("keydown", onDocKeydown);
      document.removeEventListener("scroll", onRepositionPop, true);
      window.removeEventListener("resize", onRepositionPop);
      document.removeEventListener("copy", onDocCopy);
      closePop();
    });
  }
}

document.addEventListener("DOMContentLoaded", initDivinationPage);
document.addEventListener("nav", initDivinationPage);
if (document.readyState !== "loading") {
  initDivinationPage();
}
`

export const DivinationCards: QuartzTransformerPlugin = () => {
  return {
    name: "DivinationCards",
    externalResources() {
      return {
        css: [
          {
            inline: true,
            content: divinationCSS,
          },
        ],
        js: [
          {
            script: divinationScript,
            loadTime: "afterDOMReady",
            contentType: "inline",
          },
        ],
      }
    },
  }
}
