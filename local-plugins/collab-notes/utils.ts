import { initializeApp, getApps, FirebaseApp } from "firebase/app"
import { Auth, getAuth } from "firebase/auth"
import { Database, getDatabase } from "firebase/database"

import { firebaseConfig } from "./firebase-config"
import { emailToRtdbKey, getCurrentTrafficMonthKey } from "./notes-config"
import type { ExcalidrawBoardController, ExcalidrawBoardOptions } from "./excalidraw-board"
import type { NotesTheme, SiteLinkTarget, StorageSummary } from "./types"

export const STORAGE_CACHE_KEY = "hd_collab_storage_cache_v2"
export const STORAGE_CACHE_TTL_MS = 5 * 60 * 1000
export const STORAGE_MANUAL_COOLDOWN_MS = 15 * 1000

const NOTES_THEME_KEY = "hd-notes-theme"
const NOTES_FULLSCREEN_KEY = "hd-notes-fullscreen"
const NOTES_VIEW_MODE_KEY = "hd-notes-view-mode"

export const USER_COLORS = [
  "#8f2429",
  "#9a6b00",
  "#3a6b48",
  "#275d7c",
  "#6c3d82",
  "#b04b24",
  "#2f6f6d",
  "#7d3c5b",
]

export const FONT_SIZE_OPTIONS: Array<{ label: string; value: string }> = [
  { label: "Размер", value: "" },
  { label: "12 px", value: "12px" },
  { label: "14 px", value: "14px" },
  { label: "16 px", value: "16px" },
  { label: "18 px", value: "18px" },
  { label: "22 px", value: "22px" },
  { label: "28 px", value: "28px" },
]

export const TEXT_COLOR_PRESETS: Array<{ label: string; value: string }> = [
  { label: "Сброс", value: "" },
  { label: "Бордовый", value: "#6c1417" },
  { label: "Алый", value: "#c93b3b" },
  { label: "Золотой", value: "#9a6b00" },
  { label: "Зелёный", value: "#3a6b48" },
  { label: "Синий", value: "#275d7c" },
  { label: "Фиолетовый", value: "#6c3d82" },
  { label: "Серый", value: "#6e6a63" },
]

export const HIGHLIGHT_COLOR_PRESETS: Array<{ label: string; value: string }> = [
  { label: "Сброс", value: "" },
  { label: "Золотой", value: "rgba(212, 165, 0, 0.35)" },
  { label: "Алый", value: "rgba(180, 50, 50, 0.25)" },
  { label: "Зелёный", value: "rgba(75, 130, 70, 0.28)" },
  { label: "Голубой", value: "rgba(55, 120, 165, 0.26)" },
  { label: "Сиреневый", value: "rgba(120, 75, 155, 0.26)" },
]

export function pickUserColor(uid: string): string {
  let hash = 0
  for (let i = 0; i < uid.length; i++) {
    hash = (hash * 31 + uid.charCodeAt(i)) >>> 0
  }
  return USER_COLORS[hash % USER_COLORS.length]
}

export function getBaseUrl(): string {
  const staticUrl = (window as unknown as { quartzStaticUrl?: string }).quartzStaticUrl
  if (staticUrl) {
    return String(staticUrl).replace(/static\/?$/, "")
  }
  return "/"
}

export function getBasePath(): string {
  try {
    return new URL(getBaseUrl(), window.location.href).pathname.replace(/\/?$/, "/")
  } catch {
    return "/"
  }
}

export function isSafeUrl(raw: string, allowDataImage = false): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return false
  if (allowDataImage && /^data:image\/[a-z0-9.+-]+;base64,/i.test(trimmed)) {
    return true
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      return (
        parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:"
      )
    } catch {
      return false
    }
  }
  return !/^\s*(javascript|vbscript|data):/i.test(trimmed)
}

export function isPermissionDeniedError(err: unknown): boolean {
  const code = String((err as { code?: string })?.code || "").toUpperCase()
  const msg = String((err as { message?: string })?.message || err || "").toLowerCase()
  return (
    code === "PERMISSION_DENIED" ||
    msg.includes("permission_denied") ||
    msg.includes("permission denied")
  )
}

export function getDisplayName(
  user: { displayName?: string | null; email?: string | null },
  nicknames?: Record<string, string>,
  isMaster = false,
): string {
  const key = emailToRtdbKey(user.email)
  if (key && nicknames && nicknames[key]) return nicknames[key]
  if (isMaster) return "Мастер"
  if (user.displayName && user.displayName.trim()) return user.displayName.trim()
  if (user.email) return user.email.split("@")[0]
  return "Игрок"
}

export function formatUserLabel(
  user: { displayName?: string | null; email?: string | null },
  isMaster: boolean,
  nicknames?: Record<string, string>,
): string {
  const baseName = getDisplayName(user, nicknames, isMaster)
  return isMaster && baseName.toLowerCase() !== "мастер" ? `${baseName} (Мастер)` : baseName
}

export function formatDateShort(ts: number): string {
  if (!ts) return ""
  try {
    return new Date(ts).toLocaleDateString("ru-RU", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
  } catch {
    return ""
  }
}

export function formatFirebaseError(err: unknown): string {
  const code = (err as { code?: string })?.code || ""
  const msg = (err as { message?: string })?.message || String(err)
  if (code === "auth/popup-closed-by-user") {
    return "Окно входа было закрыто или браузер оборвал связь с окном Google (часто бывает при 2FA, в Safari или встроенном браузере Telegram/Discord). Попробуйте кнопку «Войти без всплывающего окна» ниже или откройте сайт в обычном браузере."
  }
  if (code === "auth/cancelled-popup-request") {
    return "Предыдущая попытка входа была прервана — нажмите на кнопку входа один раз и дождитесь загрузки окна."
  }
  if (code === "auth/unauthorized-domain") {
    return "Текущий домен не добавлен в Authorized domains в настройках Firebase Authentication."
  }
  if (code === "PERMISSION_DENIED" || msg.includes("PERMISSION_DENIED")) {
    return "Доступ к базе данных запрещён правилами Firebase (не забудьте опубликовать обновлённый firebase.database.rules.json)."
  }
  return msg
}

export function formatBytesRu(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} КБ`
  const mb = kb / 1024
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 0 : 1)} МБ`
  const gb = mb / 1024
  return `${gb.toFixed(2)} ГБ`
}

export function compressImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file)
    const img = new window.Image()
    img.onload = () => {
      try {
        const encode = (maxDim: number, quality: number, mime: string): string => {
          let w = img.naturalWidth || 800
          let h = img.naturalHeight || 600
          if (w > maxDim || h > maxDim) {
            const scale = Math.min(maxDim / w, maxDim / h)
            w = Math.max(1, Math.round(w * scale))
            h = Math.max(1, Math.round(h * scale))
          }
          const canvas = document.createElement("canvas")
          canvas.width = w
          canvas.height = h
          const ctx = canvas.getContext("2d")
          if (!ctx) throw new Error("Не удалось обработать изображение.")
          ctx.drawImage(img, 0, 0, w, h)
          return canvas.toDataURL(mime, quality)
        }

        let dataUrl = encode(1200, 0.8, "image/webp")
        if (!dataUrl.startsWith("data:image/webp")) {
          dataUrl = encode(1200, 0.8, "image/jpeg")
        }
        if (dataUrl.length > 460_000) {
          dataUrl = encode(840, 0.68, "image/webp")
          if (!dataUrl.startsWith("data:image/webp")) {
            dataUrl = encode(840, 0.68, "image/jpeg")
          }
        }
        if (dataUrl.length > 620_000) {
          reject(
            new Error(
              "Изображение слишком тяжёлое даже после сжатия. Вставьте его ссылкой (URL) или уменьшите файл.",
            ),
          )
          return
        }
        resolve(dataUrl)
      } catch (err) {
        reject(err)
      } finally {
        URL.revokeObjectURL(objectUrl)
      }
    }
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      reject(new Error("Не удалось прочитать файл изображения."))
    }
    img.src = objectUrl
  })
}

export function loadNotesTheme(): NotesTheme {
  try {
    const saved = window.localStorage.getItem(NOTES_THEME_KEY)
    if (saved === "light" || saved === "dark") return saved
  } catch {
    // Ignore
  }
  return document.documentElement.getAttribute("saved-theme") === "dark" ? "dark" : "light"
}

export function saveNotesTheme(theme: NotesTheme): void {
  try {
    window.localStorage.setItem(NOTES_THEME_KEY, theme)
  } catch {
    // Ignore
  }
}

export function loadFullscreenFlag(): boolean {
  try {
    return window.sessionStorage.getItem(NOTES_FULLSCREEN_KEY) === "1"
  } catch {
    return false
  }
}

export function saveFullscreenFlag(active: boolean): void {
  try {
    if (active) {
      window.sessionStorage.setItem(NOTES_FULLSCREEN_KEY, "1")
    } else {
      window.sessionStorage.removeItem(NOTES_FULLSCREEN_KEY)
    }
  } catch {
    // Ignore
  }
}

export function loadReadingModeFlag(): boolean {
  try {
    const saved = window.localStorage.getItem(NOTES_VIEW_MODE_KEY)
    if (saved === "read") return true
    if (saved === "edit") return false
  } catch {
    // Ignore
  }
  return window.matchMedia?.("(max-width: 820px), (pointer: coarse)").matches ?? false
}

export function saveReadingModeFlag(reading: boolean): void {
  try {
    window.localStorage.setItem(NOTES_VIEW_MODE_KEY, reading ? "read" : "edit")
  } catch {
    // Ignore
  }
}

export function loadCachedStorageSummary(): StorageSummary | null {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<StorageSummary>
    if (
      typeof parsed.totalBytes === "number" &&
      typeof parsed.fetchedAt === "number" &&
      parsed.trafficMonth === getCurrentTrafficMonthKey() &&
      Date.now() - parsed.fetchedAt < STORAGE_CACHE_TTL_MS
    ) {
      return {
        totalBytes: parsed.totalBytes,
        sharedBytes: Number(parsed.sharedBytes || 0),
        personalBytes: Number(parsed.personalBytes || 0),
        docCount: Number(parsed.docCount || 0),
        monthlyTrafficBytes: Number(parsed.monthlyTrafficBytes || 0),
        trafficMonth: parsed.trafficMonth,
        fetchedAt: parsed.fetchedAt,
      }
    }
  } catch {
    // Ignore storage errors
  }
  return null
}

export function saveCachedStorageSummary(summary: StorageSummary): void {
  try {
    window.sessionStorage.setItem(STORAGE_CACHE_KEY, JSON.stringify(summary))
  } catch {
    // Ignore storage errors
  }
}

let cachedSiteLinksPromise: Promise<SiteLinkTarget[]> | null = null

export function loadSiteLinkTargets(): Promise<SiteLinkTarget[]> {
  if (cachedSiteLinksPromise) return cachedSiteLinksPromise
  const staticUrl = String(
    (window as unknown as { quartzStaticUrl?: string }).quartzStaticUrl || "/static/",
  ).replace(/\/?$/, "/")
  const base = getBaseUrl()

  cachedSiteLinksPromise = Promise.all([
    fetch(`${staticUrl}contentIndex.json`)
      .then((r) => (r.ok ? r.json() : {}))
      .catch(() => ({})),
    fetch(`${staticUrl}character-index.json`)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
  ]).then(([contentData, charData]) => {
    const targets: SiteLinkTarget[] = []
    const seenHrefs = new Set<string>()

    if (charData && Array.isArray(charData.characters)) {
      for (const ch of charData.characters as Array<{
        key?: string
        name?: string
        role?: string
      }>) {
        if (!ch.key || !ch.name) continue
        const href = `${base}${ch.key}`
        if (seenHrefs.has(href)) continue
        seenHrefs.add(href)
        const shortPath = ch.key.replace(/^персонажи\//i, "")
        targets.push({
          label: ch.name,
          sublabel: ch.role ? `${shortPath} · ${ch.role}` : shortPath,
          href,
          searchText: `${ch.name} ${ch.role || ""} ${ch.key} ${shortPath}`.toLowerCase(),
        })
      }
    }

    if (contentData && typeof contentData === "object") {
      for (const [slug, info] of Object.entries(
        contentData as Record<string, { title?: string }>,
      )) {
        const slugLower = slug.toLowerCase()
        if (!slug || slugLower === "заметки" || slugLower.startsWith("заметки/")) continue
        const title = info?.title || slug
        const href = slug === "index" ? base : `${base}${slug}`
        if (seenHrefs.has(href)) continue
        seenHrefs.add(href)
        targets.push({
          label: title,
          sublabel: slug,
          href,
          searchText: `${title} ${slug}`.toLowerCase(),
        })
      }
    }

    return targets
  })

  return cachedSiteLinksPromise
}

let cachedApp: FirebaseApp | null = null
let cachedAuth: Auth | null = null
let cachedDb: Database | null = null

export function getFirebaseServices(): { app: FirebaseApp; auth: Auth; db: Database } {
  if (!cachedApp) {
    cachedApp = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig)
    cachedAuth = getAuth(cachedApp)
    cachedDb = getDatabase(cachedApp)
  }
  return {
    app: cachedApp,
    auth: cachedAuth!,
    db: cachedDb!,
  }
}

export type ExcalidrawFactory = (opts: ExcalidrawBoardOptions) => ExcalidrawBoardController
let excalidrawLoadPromise: Promise<ExcalidrawFactory> | null = null

export function ensureExcalidrawLoaded(): Promise<ExcalidrawFactory> {
  const w = window as unknown as {
    quartzStaticUrl?: string
    __hdCollabBundleVersion?: string
    __hdCreateExcalidrawBoard?: ExcalidrawFactory
    EXCALIDRAW_ASSET_PATH?: string
  }
  const staticUrl = String(w.quartzStaticUrl || "/static/").replace(/\/?$/, "/")
  w.EXCALIDRAW_ASSET_PATH = `${staticUrl}excalidraw/`
  const ver = w.__hdCollabBundleVersion ? `?v=${encodeURIComponent(w.__hdCollabBundleVersion)}` : ""

  const cssPromise = new Promise<void>((resolve) => {
    const existing = document.querySelector('link[data-hd-excalidraw-css="true"]')
    if (existing) {
      existing.setAttribute("data-persist", "true")
      resolve()
      return
    }
    const link = document.createElement("link")
    link.rel = "stylesheet"
    link.href = `${staticUrl}collab-excalidraw.css${ver}`
    link.dataset.hdExcalidrawCss = "true"
    link.setAttribute("data-persist", "true")
    link.onload = () => resolve()
    link.onerror = () => resolve()
    document.head.appendChild(link)
  })

  if (typeof w.__hdCreateExcalidrawBoard === "function") {
    return cssPromise.then(() => w.__hdCreateExcalidrawBoard!)
  }
  if (excalidrawLoadPromise) {
    return Promise.all([cssPromise, excalidrawLoadPromise]).then(([, fn]) => fn)
  }

  const jsPromise = new Promise<ExcalidrawFactory>((resolve, reject) => {
    const script = document.createElement("script")
    script.src = `${staticUrl}collab-excalidraw.js${ver}`
    script.async = true
    script.setAttribute("data-persist", "true")
    script.onload = () => {
      if (typeof w.__hdCreateExcalidrawBoard === "function") {
        resolve(w.__hdCreateExcalidrawBoard)
      } else {
        reject(new Error("Модуль Excalidraw загружен некорректно."))
      }
    }
    script.onerror = () => reject(new Error("Не удалось загрузить модуль Excalidraw."))
    document.head.appendChild(script)
  })

  excalidrawLoadPromise = Promise.all([cssPromise, jsPromise])
    .then(([, fn]) => fn)
    .catch((err) => {
      excalidrawLoadPromise = null
      throw err
    })
  return excalidrawLoadPromise
}
