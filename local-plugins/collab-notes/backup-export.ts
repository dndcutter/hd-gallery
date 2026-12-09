import * as Y from "yjs"
import { Database, DataSnapshot, get, increment, ref, set } from "firebase/database"
import { SHARED_NOTES, emailToRtdbKey, getCurrentTrafficMonthKey } from "./notes-config"
import { characterSheetToMarkdown } from "./character-sheet"

interface ZipEntryInput {
  path: string
  data: Uint8Array | string
}

interface ExportAssetCollector {
  nextAssetPath(basePrefix: string, mimeType: string, bytes: Uint8Array): string
}

export interface BackupResult {
  fileName: string
  notesCount: number
  boardsCount: number
  assetsCount: number
  playersCount: number
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let j = 0; j < 8; j++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function toDosTimeDate(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getFullYear())
  const dosTime =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((date.getSeconds() >> 1) & 0x1f)
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f)
  return { dosTime, dosDate }
}

/**
 * Собирает стандартный ZIP-архив (Store + UTF-8 flag) без внешних зависимостей.
 */
export function buildZipBlob(entries: ZipEntryInput[]): Blob {
  const encoder = new TextEncoder()
  const now = new Date()
  const { dosTime, dosDate } = toDosTimeDate(now)

  const localChunks: Array<Uint8Array<ArrayBuffer>> = []
  const centralChunks: Array<Uint8Array<ArrayBuffer>> = []
  let offset = 0

  for (const entry of entries) {
    const normalizedPath = entry.path.replace(/^\/+/, "")
    const nameBytes = encoder.encode(normalizedPath)
    const dataBytes = typeof entry.data === "string" ? encoder.encode(entry.data) : entry.data
    const sum = crc32(dataBytes)

    // Local file header (30 bytes + nameBytes)
    const localHeader = new ArrayBuffer(30 + nameBytes.length)
    const lv = new DataView(localHeader)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true) // version needed: 2.0
    lv.setUint16(6, 0x0800, true) // UTF-8 filename flag
    lv.setUint16(8, 0, true) // compression: 0 (store)
    lv.setUint16(10, dosTime, true)
    lv.setUint16(12, dosDate, true)
    lv.setUint32(14, sum, true)
    lv.setUint32(18, dataBytes.length, true)
    lv.setUint32(22, dataBytes.length, true)
    lv.setUint16(26, nameBytes.length, true)
    lv.setUint16(28, 0, true)
    const localBytes = new Uint8Array(localHeader)
    localBytes.set(nameBytes, 30)

    localChunks.push(localBytes, dataBytes as Uint8Array<ArrayBuffer>)

    // Central directory header (46 bytes + nameBytes)
    const centralHeader = new ArrayBuffer(46 + nameBytes.length)
    const cv = new DataView(centralHeader)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(8, 0x0800, true)
    cv.setUint16(10, 0, true)
    cv.setUint16(12, dosTime, true)
    cv.setUint16(14, dosDate, true)
    cv.setUint32(16, sum, true)
    cv.setUint32(20, dataBytes.length, true)
    cv.setUint32(24, dataBytes.length, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint16(30, 0, true)
    cv.setUint16(32, 0, true)
    cv.setUint16(34, 0, true)
    cv.setUint16(36, 0, true)
    cv.setUint32(38, 0, true)
    cv.setUint32(42, offset, true)
    const centralBytes = new Uint8Array(centralHeader)
    centralBytes.set(nameBytes, 46)
    centralChunks.push(centralBytes)

    offset += localBytes.length + dataBytes.length
  }

  let centralSize = 0
  for (const chunk of centralChunks) centralSize += chunk.length

  const eocd = new ArrayBuffer(22)
  const ev = new DataView(eocd)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(4, 0, true)
  ev.setUint16(6, 0, true)
  ev.setUint16(8, entries.length, true)
  ev.setUint16(10, entries.length, true)
  ev.setUint32(12, centralSize, true)
  ev.setUint32(16, offset, true)
  ev.setUint16(20, 0, true)

  const parts: BlobPart[] = [...localChunks, ...centralChunks, new Uint8Array(eocd)]
  return new Blob(parts, { type: "application/zip" })
}

function base64ToUint8(base64: string): Uint8Array {
  const binary = atob(base64)
  const len = binary.length
  const bytes = new Uint8Array(len)
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

function sanitizeSegment(raw: string, fallback = "Без названия"): string {
  const cleaned = raw
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "")
    .slice(0, 80)
  return cleaned || fallback
}

/** Encodes each path segment for Markdown links so spaces and Cyrillic render across viewers. */
export function encodeMarkdownPath(relPath: string): string {
  return relPath
    .split("/")
    .map((segment) => (segment === "." || segment === ".." ? segment : encodeURIComponent(segment)))
    .join("/")
}

function parseDataUrlImage(dataUrl: string): { mimeType: string; bytes: Uint8Array } | null {
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/)
  if (!match) return null
  try {
    return {
      mimeType: match[1].toLowerCase(),
      bytes: base64ToUint8(match[2]),
    }
  } catch {
    return null
  }
}

function mimeToExt(mimeType: string): string {
  if (mimeType.includes("png")) return "png"
  if (mimeType.includes("jpeg") || mimeType.includes("jpg")) return "jpg"
  if (mimeType.includes("webp")) return "webp"
  if (mimeType.includes("gif")) return "gif"
  if (mimeType.includes("svg")) return "svg"
  return "bin"
}

function formatInlineRun(text: string, attrs?: Record<string, unknown>): string {
  if (!attrs || text.length === 0) return text

  // Выносим крайние пробелы за пределы маркеров разметки, чтобы не ломать Markdown.
  const lead = text.match(/^\s*/)?.[0] || ""
  const trail = text.match(/\s*$/)?.[0] || ""
  const core = text.slice(lead.length, text.length - trail.length)
  if (!core) return text

  let out = core
  if (attrs.code) {
    const fence = out.includes("`") ? "``" : "`"
    out = `${fence}${out}${fence}`
  } else {
    if (attrs.bold) out = `**${out}**`
    if (attrs.italic) out = `*${out}*`
    if (attrs.strike) out = `~~${out}~~`
    if (attrs.highlight) out = `==${out}==`
  }

  const linkAttr = attrs.link as { href?: string } | undefined
  if (linkAttr && typeof linkAttr.href === "string" && linkAttr.href) {
    out = `[${out}](${linkAttr.href})`
  }

  return `${lead}${out}${trail}`
}

function renderXmlTextInline(
  node: Y.XmlText,
  basePrefix: string,
  assetRelativeRoot: string,
  assets: ExportAssetCollector,
): string {
  const delta = node.toDelta() as Array<{
    insert: unknown
    attributes?: Record<string, unknown>
  }>
  let out = ""
  for (const op of delta) {
    if (typeof op.insert === "string") {
      out += formatInlineRun(op.insert, op.attributes)
    } else if (op.insert && typeof op.insert === "object") {
      // Вложенный inline-элемент (например, hardBreak или inline image)
      const ins = op.insert as Y.XmlElement
      if (ins instanceof Y.XmlElement) {
        if (ins.nodeName === "hardBreak") {
          out += "  \n"
        } else if (ins.nodeName === "image") {
          out += renderImageMarkdown(ins, basePrefix, assetRelativeRoot, assets)
        }
      }
    }
  }
  return out
}

function renderImageMarkdown(
  el: Y.XmlElement,
  basePrefix: string,
  assetRelativeRoot: string,
  assets: ExportAssetCollector,
): string {
  const src = String(el.getAttribute("src") || "")
  const alt = String(el.getAttribute("alt") || "").replace(/[\[\]]/g, "")
  if (!src) return ""
  const parsed = parseDataUrlImage(src)
  if (parsed) {
    const relPath = assets.nextAssetPath(basePrefix, parsed.mimeType, parsed.bytes)
    const linkTarget = assetRelativeRoot ? `${assetRelativeRoot}/${relPath}` : relPath
    return `![${alt}](${encodeMarkdownPath(linkTarget)})`
  }
  return `![${alt}](${src})`
}

function renderBlockChildrenInline(
  el: Y.XmlElement,
  basePrefix: string,
  assetRelativeRoot: string,
  assets: ExportAssetCollector,
): string {
  let out = ""
  el.toArray().forEach((child) => {
    if (child instanceof Y.XmlText) {
      out += renderXmlTextInline(child, basePrefix, assetRelativeRoot, assets)
    } else if (child instanceof Y.XmlElement) {
      if (child.nodeName === "hardBreak") {
        out += "  \n"
      } else if (child.nodeName === "image") {
        out += renderImageMarkdown(child, basePrefix, assetRelativeRoot, assets)
      } else {
        out += renderBlockChildrenInline(child, basePrefix, assetRelativeRoot, assets)
      }
    }
  })
  return out
}

function renderXmlElementBlock(
  el: Y.XmlElement,
  listDepth: number,
  basePrefix: string,
  assetRelativeRoot: string,
  assets: ExportAssetCollector,
): string {
  const name = el.nodeName

  if (name === "paragraph") {
    return renderBlockChildrenInline(el, basePrefix, assetRelativeRoot, assets)
  }

  if (name === "heading") {
    const level = Math.max(1, Math.min(6, Number(el.getAttribute("level") || 1)))
    const text = renderBlockChildrenInline(el, basePrefix, assetRelativeRoot, assets).trim()
    return `${"#".repeat(level)} ${text}`
  }

  if (name === "codeBlock") {
    const lang = String(el.getAttribute("language") || "")
    const text = renderBlockChildrenInline(el, basePrefix, assetRelativeRoot, assets)
    let maxRun = 0
    for (const m of text.matchAll(/`+/g)) {
      if (m[0].length > maxRun) maxRun = m[0].length
    }
    const fence = "`".repeat(Math.max(3, maxRun + 1))
    return `${fence}${lang}\n${text}\n${fence}`
  }

  if (name === "horizontalRule") {
    return "---"
  }

  if (name === "image") {
    return renderImageMarkdown(el, basePrefix, assetRelativeRoot, assets)
  }

  if (name === "callout") {
    const type = String(el.getAttribute("type") || "note").trim() || "note"
    const title = String(el.getAttribute("title") || "").trim()
    const fold = String(el.getAttribute("fold") || "")
    const foldMark = fold === "open" ? "+" : fold === "closed" ? "-" : ""
    const head = title ? `> [!${type}]${foldMark} ${title}` : `> [!${type}]${foldMark}`
    const inner = renderXmlFragmentBlocks(
      el.toArray(),
      listDepth,
      basePrefix,
      assetRelativeRoot,
      assets,
    )
    if (!inner) return head
    const bodyLines = inner.split("\n").map((line) => (line ? `> ${line}` : ">"))
    return [head, ...bodyLines].join("\n")
  }

  if (name === "blockquote") {
    const inner = renderXmlFragmentBlocks(
      el.toArray(),
      listDepth,
      basePrefix,
      assetRelativeRoot,
      assets,
    )
    return inner
      .split("\n")
      .map((line) => (line ? `> ${line}` : ">"))
      .join("\n")
  }

  if (name === "bulletList" || name === "orderedList" || name === "taskList") {
    const indent = "  ".repeat(listDepth)
    const lines: string[] = []
    let orderIdx = Number(el.getAttribute("start") || 1)

    el.toArray().forEach((item) => {
      if (!(item instanceof Y.XmlElement)) return
      const isTask = item.nodeName === "taskItem" || name === "taskList"
      const checked = Boolean(item.getAttribute("checked"))
      const marker = isTask
        ? checked
          ? "- [x]"
          : "- [ ]"
        : name === "orderedList"
          ? `${orderIdx++}.`
          : "-"

      const subBlocks: string[] = []
      const nestedLists: string[] = []

      item.toArray().forEach((child) => {
        if (child instanceof Y.XmlElement) {
          if (
            child.nodeName === "bulletList" ||
            child.nodeName === "orderedList" ||
            child.nodeName === "taskList"
          ) {
            nestedLists.push(
              renderXmlElementBlock(child, listDepth + 1, basePrefix, assetRelativeRoot, assets),
            )
          } else {
            subBlocks.push(
              renderXmlElementBlock(child, listDepth + 1, basePrefix, assetRelativeRoot, assets),
            )
          }
        } else if (child instanceof Y.XmlText) {
          subBlocks.push(renderXmlTextInline(child, basePrefix, assetRelativeRoot, assets))
        }
      })

      const headLine = (subBlocks.shift() || "").replace(/\n+/g, " ").trim()
      lines.push(`${indent}${marker} ${headLine}`.trimEnd())
      for (const extra of subBlocks) {
        if (extra.trim()) lines.push(`${indent}  ${extra.trim()}`)
      }
      for (const nl of nestedLists) {
        if (nl) lines.push(nl)
      }
    })

    return lines.join("\n")
  }

  return renderXmlFragmentBlocks(el.toArray(), listDepth, basePrefix, assetRelativeRoot, assets)
}

export function renderXmlFragmentBlocks(
  nodes: Array<Y.XmlElement | Y.XmlText | Y.XmlHook>,
  listDepth: number,
  basePrefix: string,
  assetRelativeRoot: string,
  assets: ExportAssetCollector,
): string {
  const blocks: string[] = []
  for (const node of nodes) {
    if (node instanceof Y.XmlElement) {
      const rendered = renderXmlElementBlock(
        node,
        listDepth,
        basePrefix,
        assetRelativeRoot,
        assets,
      )
      blocks.push(rendered)
    } else if (node instanceof Y.XmlText) {
      const inline = renderXmlTextInline(node, basePrefix, assetRelativeRoot, assets)
      if (inline.trim()) blocks.push(inline)
    }
  }
  return blocks.join("\n\n").replace(/\n{3,}/g, "\n\n").trim()
}

export function yDocToMarkdown(
  ydoc: Y.Doc,
  title: string,
  basePrefix: string,
  assetRelativeRoot: string,
  assets: ExportAssetCollector,
): string {
  const fragment = ydoc.getXmlFragment("default")
  const body = renderXmlFragmentBlocks(
    fragment.toArray(),
    0,
    basePrefix,
    assetRelativeRoot,
    assets,
  )
  return body ? `# ${title}\n\n${body}\n` : `# ${title}\n`
}

function reconstructYDoc(docData: unknown): { ydoc: Y.Doc; downloadedBytes: number } {
  const ydoc = new Y.Doc()
  let downloadedBytes = 0

  if (docData && typeof docData === "object") {
    const obj = docData as {
      snapshot?: unknown
      updates?: Record<string, unknown>
    }
    if (typeof obj.snapshot === "string" && obj.snapshot.length > 0) {
      downloadedBytes += obj.snapshot.length
      try {
        Y.applyUpdate(ydoc, base64ToUint8(obj.snapshot))
      } catch {
        // Ignore malformed snapshot
      }
    }
    if (obj.updates && typeof obj.updates === "object") {
      for (const val of Object.values(obj.updates)) {
        if (typeof val === "string" && val.length > 0) {
          downloadedBytes += val.length
          try {
            Y.applyUpdate(ydoc, base64ToUint8(val))
          } catch {
            // Ignore malformed update
          }
        }
      }
    }
  }

  return { ydoc, downloadedBytes }
}

function exportCanvasEntries(
  ydoc: Y.Doc,
  folderPath: string,
  fileStem: string,
  title: string,
  assetRelativeRoot: string,
  assets: ExportAssetCollector,
): { files: ZipEntryInput[] } {
  const yElements = ydoc.getMap<Record<string, unknown>>("excalidrawElements")
  const yFiles = ydoc.getMap<{ mimeType?: string; dataURL?: string; id?: string }>("excalidrawFiles")

  const elements: Array<Record<string, unknown>> = []
  yElements.forEach((el) => {
    if (el && el.isDeleted !== true) {
      elements.push(el)
    }
  })

  const filesObj: Record<string, unknown> = {}
  const imageLinks: string[] = []
  yFiles.forEach((file, key) => {
    if (file) {
      filesObj[key] = file
      if (typeof file.dataURL === "string") {
        const parsed = parseDataUrlImage(file.dataURL)
        if (parsed) {
          const relPath = assets.nextAssetPath(fileStem, parsed.mimeType, parsed.bytes)
          const linkTarget = assetRelativeRoot ? `${assetRelativeRoot}/${relPath}` : relPath
          imageLinks.push(`![](${encodeMarkdownPath(linkTarget)})`)
        }
      }
    }
  })

  const excalidrawJson = JSON.stringify(
    {
      type: "excalidraw",
      version: 2,
      source: "hd-gallery",
      elements,
      appState: { viewBackgroundColor: "#ffffff" },
      files: filesObj,
    },
    null,
    2,
  )

  const texts = elements
    .filter((el) => el.type === "text" && typeof el.text === "string" && el.text.trim().length > 0)
    .map((el) => `- ${String(el.text).trim().replace(/\n+/g, " ")}`)

  const mdLines = [`# ${title} (доска Excalidraw)`, "", `Исходный файл доски: [${fileStem}.excalidraw](./${encodeURIComponent(`${fileStem}.excalidraw`)})`]
  if (texts.length > 0) {
    mdLines.push("", "## Текст с доски", "", ...texts)
  }
  if (imageLinks.length > 0) {
    mdLines.push("", "## Изображения с доски", "", ...imageLinks)
  }

  return {
    files: [
      { path: `${folderPath}/${fileStem}.excalidraw`, data: excalidrawJson },
      { path: `${folderPath}/${fileStem}.md`, data: `${mdLines.join("\n")}\n` },
    ],
  }
}

interface BackupCollectorContext {
  entries: ZipEntryInput[]
  assets: ExportAssetCollector
  reserveStem: (folder: string, rawTitle: string) => string
  onAssetCount?: () => void
}

function createBackupContext(): BackupCollectorContext & {
  getAssetCount: () => number
} {
  const entries: ZipEntryInput[] = []
  const usedPaths = new Set<string>()
  let assetCounter = 0

  const assets: ExportAssetCollector = {
    nextAssetPath(basePrefix, mimeType, bytes) {
      assetCounter += 1
      const ext = mimeToExt(mimeType)
      const relPath = `assets/${sanitizeSegment(basePrefix, "note")}-${assetCounter}.${ext}`
      entries.push({ path: relPath, data: bytes })
      return relPath
    },
  }

  const reserveStem = (folder: string, rawTitle: string): string => {
    const base = sanitizeSegment(rawTitle, "Без названия")
    let candidate = base
    let n = 2
    while (usedPaths.has(`${folder}/${candidate}`)) {
      candidate = `${base} (${n++})`
    }
    usedPaths.add(`${folder}/${candidate}`)
    return candidate
  }

  return {
    entries,
    assets,
    reserveStem,
    getAssetCount: () => assetCounter,
  }
}

function exportPersonalFolderValue(
  rawVal: unknown,
  folder: string,
  assetRelativeRoot: string,
  ctx: BackupCollectorContext,
): { downloadedBytes: number; notesCount: number; boardsCount: number } {
  if (!rawVal || typeof rawVal !== "object") {
    return { downloadedBytes: 0, notesCount: 0, boardsCount: 0 }
  }
  const val = rawVal as {
    meta?: Record<string, { title?: string; kind?: string; order?: number; updatedAt?: number }>
    docs?: Record<string, unknown>
  }
  const metaMap = val.meta || {}
  const docsMap = val.docs || {}

  const items = Object.entries(metaMap).sort((a, b) => {
    const oa = typeof a[1]?.order === "number" ? a[1].order : Number.MAX_SAFE_INTEGER
    const ob = typeof b[1]?.order === "number" ? b[1].order : Number.MAX_SAFE_INTEGER
    return oa - ob
  })

  let downloadedBytes = 0
  let notesCount = 0
  let boardsCount = 0

  for (const [noteId, meta] of items) {
    const title = meta?.title || "Без названия"
    const kind = meta?.kind === "sheet" ? "sheet" : meta?.kind === "canvas" ? "canvas" : "doc"
    const { ydoc, downloadedBytes: docBytes } = reconstructYDoc(docsMap[noteId])
    downloadedBytes += docBytes

    const stem = ctx.reserveStem(folder, title)
    if (kind === "canvas") {
      const res = exportCanvasEntries(ydoc, folder, stem, title, assetRelativeRoot, ctx.assets)
      ctx.entries.push(...res.files)
      boardsCount += 1
    } else if (kind === "sheet") {
      const md = characterSheetToMarkdown(ydoc, title, (fieldKey) =>
        renderXmlFragmentBlocks(
          ydoc.getXmlFragment(fieldKey).toArray(),
          0,
          stem,
          assetRelativeRoot,
          ctx.assets,
        ),
      )
      ctx.entries.push({ path: `${folder}/${stem}.md`, data: md })
      notesCount += 1
    } else {
      const md = yDocToMarkdown(ydoc, title, stem, assetRelativeRoot, ctx.assets)
      ctx.entries.push({ path: `${folder}/${stem}.md`, data: md })
      notesCount += 1
    }
    ydoc.destroy()
  }

  return { downloadedBytes, notesCount, boardsCount }
}

function formatBackupTimestamp(now: Date): string {
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-")
  const timeStamp = `${String(now.getHours()).padStart(2, "0")}-${String(now.getMinutes()).padStart(2, "0")}`
  return `${stamp}_${timeStamp}`
}

function triggerZipDownload(entries: ZipEntryInput[], fileName: string): void {
  const blob = buildZipBlob(entries)
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

export async function exportMasterBackupZip(opts: {
  db: Database
  nicknames: Record<string, string>
  onProgress?: (label: string) => void
}): Promise<BackupResult> {
  const { db, nicknames, onProgress } = opts
  const ctx = createBackupContext()
  let totalDownloadedBytes = 0
  let notesCount = 0
  let boardsCount = 0

  // 1. Общие заметки
  onProgress?.("Бэкап: общие заметки...")
  const sharedSnaps = await Promise.all(
    SHARED_NOTES.map((def) => get(ref(db, `notes/shared/${def.id}`))),
  )

  for (let i = 0; i < SHARED_NOTES.length; i++) {
    const def = SHARED_NOTES[i]
    const docNode = sharedSnaps[i]?.val()
    const { ydoc, downloadedBytes } = reconstructYDoc(docNode)
    totalDownloadedBytes += downloadedBytes

    const folder = "Общие заметки"
    const stem = ctx.reserveStem(folder, def.title)
    if (def.kind === "canvas") {
      const res = exportCanvasEntries(ydoc, folder, stem, def.title, "..", ctx.assets)
      ctx.entries.push(...res.files)
      boardsCount += 1
    } else {
      const md = yDocToMarkdown(ydoc, def.title, stem, "..", ctx.assets)
      ctx.entries.push({ path: `${folder}/${stem}.md`, data: md })
      notesCount += 1
    }
    ydoc.destroy()
  }

  // 2. Личные заметки всех игроков
  onProgress?.("Бэкап: папки игроков...")
  const playersSnap = await get(ref(db, "notes/players"))
  const playerEntries: Array<{ uid: string; name: string }> = []
  const usedFolders = new Set<string>()

  if (playersSnap.exists()) {
    playersSnap.forEach((childSnap: DataSnapshot) => {
      if (!childSnap.key) return false
      const val = (childSnap.val() || {}) as {
        displayName?: string
        email?: string
      }
      const nick =
        nicknames[emailToRtdbKey(val.email)] ||
        val.displayName ||
        val.email ||
        childSnap.key
      let folderName = sanitizeSegment(nick, childSnap.key)
      if (usedFolders.has(folderName)) {
        folderName = `${folderName} (${childSnap.key.slice(0, 6)})`
      }
      usedFolders.add(folderName)
      playerEntries.push({ uid: childSnap.key, name: folderName })
      return false
    })
  }

  for (let i = 0; i < playerEntries.length; i++) {
    const player = playerEntries[i]
    onProgress?.(`Бэкап: ${player.name} (${i + 1}/${playerEntries.length})...`)
    const personalSnap = await get(ref(db, `notes/personal/${player.uid}`))
    if (!personalSnap.exists()) continue

    const res = exportPersonalFolderValue(
      personalSnap.val(),
      `Личные заметки/${player.name}`,
      "../..",
      ctx,
    )
    totalDownloadedBytes += res.downloadedBytes
    notesCount += res.notesCount
    boardsCount += res.boardsCount
  }

  if (totalDownloadedBytes > 0) {
    const trafficRef = ref(db, `notes/traffic/${getCurrentTrafficMonthKey()}/downloadBytes`)
    void set(trafficRef, increment(totalDownloadedBytes)).catch(() => undefined)
  }

  const now = new Date()
  const assetsCount = ctx.getAssetCount()
  const fileName = `hd-notes-backup-${formatBackupTimestamp(now)}.zip`

  ctx.entries.push({
    path: "README.txt",
    data: [
      `Бэкап заметок кампании от ${now.toLocaleString("ru-RU")}`,
      `Участников с папками: ${playerEntries.length}`,
      `Текстовых заметок (.md): ${notesCount}`,
      `Досок Excalidraw (.excalidraw + .md): ${boardsCount}`,
      `Изображений в assets/: ${assetsCount}`,
      "",
      "Архив можно сразу открыть как папку или скопировать заметки в Obsidian.",
    ].join("\n"),
  })

  triggerZipDownload(ctx.entries, fileName)

  return {
    fileName,
    notesCount,
    boardsCount,
    assetsCount,
    playersCount: playerEntries.length,
  }
}

export async function exportPersonalBackupZip(opts: {
  db: Database
  uid: string
  playerName: string
  onProgress?: (label: string) => void
}): Promise<BackupResult> {
  const { db, uid, playerName, onProgress } = opts
  const ctx = createBackupContext()
  onProgress?.("Экспорт личной папки...")

  const personalSnap = await get(ref(db, `notes/personal/${uid}`))
  const folder = `Личные заметки/${sanitizeSegment(playerName, uid)}`
  const res = personalSnap.exists()
    ? exportPersonalFolderValue(personalSnap.val(), folder, "../..", ctx)
    : { downloadedBytes: 0, notesCount: 0, boardsCount: 0 }

  if (res.downloadedBytes > 0) {
    const trafficRef = ref(db, `notes/traffic/${getCurrentTrafficMonthKey()}/downloadBytes`)
    void set(trafficRef, increment(res.downloadedBytes)).catch(() => undefined)
  }

  const now = new Date()
  const assetsCount = ctx.getAssetCount()
  const fileName = `hd-personal-backup-${formatBackupTimestamp(now)}.zip`

  ctx.entries.push({
    path: "README.txt",
    data: [
      `Экспорт личной папки (${playerName}) от ${now.toLocaleString("ru-RU")}`,
      `Текстовых заметок (.md): ${res.notesCount}`,
      `Досок Excalidraw (.excalidraw + .md): ${res.boardsCount}`,
      `Изображений в assets/: ${assetsCount}`,
      "",
      "Архив можно сразу открыть как папку или скопировать заметки в Obsidian.",
    ].join("\n"),
  })

  triggerZipDownload(ctx.entries, fileName)

  return {
    fileName,
    notesCount: res.notesCount,
    boardsCount: res.boardsCount,
    assetsCount,
    playersCount: 1,
  }
}
