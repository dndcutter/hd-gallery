import "./styles.css"

import { initializeApp, getApps, FirebaseApp } from "firebase/app"
import {
  Auth,
  GoogleAuthProvider,
  User,
  getAuth,
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
} from "firebase/auth"
import {
  Database,
  DataSnapshot,
  get,
  getDatabase,
  onValue,
  push,
  ref,
  remove,
  set,
  update,
} from "firebase/database"
import * as Y from "yjs"
import { AnyExtension, Editor, Extension, InputRule } from "@tiptap/core"
import StarterKit from "@tiptap/starter-kit"
import Collaboration from "@tiptap/extension-collaboration"
import CollaborationCaret from "@tiptap/extension-collaboration-caret"
import Placeholder from "@tiptap/extension-placeholder"
import TaskList from "@tiptap/extension-task-list"
import TaskItem from "@tiptap/extension-task-item"
import { Color, FontSize, TextStyle } from "@tiptap/extension-text-style"
import Highlight from "@tiptap/extension-highlight"
import Image from "@tiptap/extension-image"

import { firebaseConfig, isFirebaseConfigured } from "./firebase-config"
import {
  SHARED_NOTES,
  SPARK_STORAGE_LIMIT_BYTES,
  SPARK_TRAFFIC_LIMIT_BYTES,
  SharedNoteDefinition,
  docPathToStorageKey,
  emailToRtdbKey,
  getCurrentTrafficMonthKey,
  rtdbKeyToEmail,
} from "./notes-config"
import { FirebaseYjsProvider, PeerPresence, SyncStatus } from "./firebase-yjs"
import { deleteCachedDoc } from "./doc-cache"
import type { ExcalidrawBoardController, ExcalidrawBoardOptions } from "./excalidraw-board"
import { CharacterSheetController } from "./character-sheet"
import { exportMasterBackupZip, exportPersonalBackupZip } from "./backup-export"
import { CALLOUT_PRESETS, CalloutFold, ObsidianCallout } from "./callout-extension"

type NotesMode = "shared" | "personal"
type NoteKind = "doc" | "canvas" | "sheet"
type NotesTheme = "light" | "dark"

const CHARACTER_PROFILE_NOTE_ID = "character-profile"

interface PersonalNoteMeta {
  id: string
  title: string
  kind: NoteKind
  order?: number
  createdAt: number
  updatedAt: number
}

interface SiteLinkTarget {
  label: string
  sublabel: string
  href: string
  searchText: string
}

interface PlayerProfile {
  uid: string
  displayName: string
  email: string
  photoURL?: string
  updatedAt: number
}

interface ActiveSession {
  editor: Editor | null
  board: ExcalidrawBoardController | null
  sheet: CharacterSheetController | null
  provider: FirebaseYjsProvider | null
  ydoc: Y.Doc | null
  noteId: string | null
  ownerUid: string | null
  kind: NoteKind | null
}

interface SessionMountConfig {
  noteId: string
  ownerUid: string
  rtdbDocPath: string
  title: string
  placeholder: string
  kind: NoteKind
  editableTitle: boolean
  readOnly: boolean
  enableAwareness: boolean
  onRename?: (nextTitle: string) => Promise<void>
  onDelete?: () => Promise<void>
}

interface StorageSummary {
  totalBytes: number
  sharedBytes: number
  personalBytes: number
  docCount: number
  monthlyTrafficBytes: number
  trafficMonth: string
  fetchedAt: number
}

const STORAGE_CACHE_KEY = "hd_collab_storage_cache_v2"
const STORAGE_CACHE_TTL_MS = 5 * 60 * 1000
const STORAGE_MANUAL_COOLDOWN_MS = 15 * 1000

const USER_COLORS = [
  "#8f2429",
  "#9a6b00",
  "#3a6b48",
  "#275d7c",
  "#6c3d82",
  "#b04b24",
  "#2f6f6d",
  "#7d3c5b",
]

const FONT_SIZE_OPTIONS: Array<{ label: string; value: string }> = [
  { label: "Размер", value: "" },
  { label: "12 px", value: "12px" },
  { label: "14 px", value: "14px" },
  { label: "16 px", value: "16px" },
  { label: "18 px", value: "18px" },
  { label: "22 px", value: "22px" },
  { label: "28 px", value: "28px" },
]

const TEXT_COLOR_PRESETS: Array<{ label: string; value: string }> = [
  { label: "Сброс", value: "" },
  { label: "Бордовый", value: "#6c1417" },
  { label: "Алый", value: "#c93b3b" },
  { label: "Золотой", value: "#9a6b00" },
  { label: "Зелёный", value: "#3a6b48" },
  { label: "Синий", value: "#275d7c" },
  { label: "Фиолетовый", value: "#6c3d82" },
  { label: "Серый", value: "#6e6a63" },
]

const HIGHLIGHT_COLOR_PRESETS: Array<{ label: string; value: string }> = [
  { label: "Сброс", value: "" },
  { label: "Золотой", value: "rgba(212, 165, 0, 0.35)" },
  { label: "Алый", value: "rgba(180, 50, 50, 0.25)" },
  { label: "Зелёный", value: "rgba(75, 130, 70, 0.28)" },
  { label: "Голубой", value: "rgba(55, 120, 165, 0.26)" },
  { label: "Сиреневый", value: "rgba(120, 75, 155, 0.26)" },
]

/**
 * Позволяет писать в стиле Obsidian `- [ ] задача` или `- [x] готово`:
 * после `- ` создаётся bulletList, а `[ ] ` внутри элемента списка сразу превращает его в taskList.
 */
const DashTaskShortcut = Extension.create({
  name: "dashTaskShortcut",
  addInputRules() {
    return [
      new InputRule({
        find: /^\[([ xX]?)\]\s$/,
        handler: ({ state, range, match, chain }) => {
          const { $from } = state.selection
          if ($from.parentOffset !== range.to - $from.start()) return null
          const grandParent = $from.depth >= 2 ? $from.node($from.depth - 1) : null
          if (!grandParent || grandParent.type.name !== "listItem") return null

          const checked = match[1]?.toLowerCase() === "x"
          chain().deleteRange(range).toggleTaskList().updateAttributes("taskItem", { checked }).run()
        },
      }),
    ]
  },
})

function pickUserColor(uid: string): string {
  let hash = 0
  for (let i = 0; i < uid.length; i++) {
    hash = (hash * 31 + uid.charCodeAt(i)) >>> 0
  }
  return USER_COLORS[hash % USER_COLORS.length]
}

function getBaseUrl(): string {
  const staticUrl = (window as unknown as { quartzStaticUrl?: string }).quartzStaticUrl
  if (staticUrl) {
    return String(staticUrl).replace(/static\/?$/, "")
  }
  return "/"
}

function getBasePath(): string {
  try {
    return new URL(getBaseUrl(), window.location.href).pathname.replace(/\/?$/, "/")
  } catch {
    return "/"
  }
}

function isSafeUrl(raw: string, allowDataImage = false): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return false
  if (allowDataImage && /^data:image\/[a-z0-9.+-]+;base64,/i.test(trimmed)) {
    return true
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      return parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:"
    } catch {
      return false
    }
  }
  return !/^\s*(javascript|vbscript|data):/i.test(trimmed)
}

function isPermissionDeniedError(err: unknown): boolean {
  const code = String((err as { code?: string })?.code || "").toUpperCase()
  const msg = String((err as { message?: string })?.message || err || "").toLowerCase()
  return code === "PERMISSION_DENIED" || msg.includes("permission_denied") || msg.includes("permission denied")
}

function getDisplayName(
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

function formatUserLabel(
  user: { displayName?: string | null; email?: string | null },
  isMaster: boolean,
  nicknames?: Record<string, string>,
): string {
  const baseName = getDisplayName(user, nicknames, isMaster)
  return isMaster && baseName.toLowerCase() !== "мастер" ? `${baseName} (Мастер)` : baseName
}

function formatDateShort(ts: number): string {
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

function formatFirebaseError(err: unknown): string {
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

function compressImageToDataUrl(file: File): Promise<string> {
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

const NOTES_THEME_KEY = "hd-notes-theme"
const NOTES_FULLSCREEN_KEY = "hd-notes-fullscreen"
const NOTES_VIEW_MODE_KEY = "hd-notes-view-mode"

function loadNotesTheme(): NotesTheme {
  try {
    const saved = window.localStorage.getItem(NOTES_THEME_KEY)
    if (saved === "light" || saved === "dark") return saved
  } catch {
    // Ignore
  }
  return document.documentElement.getAttribute("saved-theme") === "dark" ? "dark" : "light"
}

function saveNotesTheme(theme: NotesTheme): void {
  try {
    window.localStorage.setItem(NOTES_THEME_KEY, theme)
  } catch {
    // Ignore
  }
}

function loadFullscreenFlag(): boolean {
  try {
    return window.sessionStorage.getItem(NOTES_FULLSCREEN_KEY) === "1"
  } catch {
    return false
  }
}

function saveFullscreenFlag(active: boolean): void {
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

function loadReadingModeFlag(): boolean {
  try {
    const saved = window.localStorage.getItem(NOTES_VIEW_MODE_KEY)
    if (saved === "read") return true
    if (saved === "edit") return false
  } catch {
    // Ignore
  }
  return window.matchMedia?.("(max-width: 820px), (pointer: coarse)").matches ?? false
}

function saveReadingModeFlag(reading: boolean): void {
  try {
    window.localStorage.setItem(NOTES_VIEW_MODE_KEY, reading ? "read" : "edit")
  } catch {
    // Ignore
  }
}

let cachedSiteLinksPromise: Promise<SiteLinkTarget[]> | null = null

function loadSiteLinkTargets(): Promise<SiteLinkTarget[]> {
  if (cachedSiteLinksPromise) return cachedSiteLinksPromise
  const staticUrl = String(
    (window as unknown as { quartzStaticUrl?: string }).quartzStaticUrl || "/static/",
  ).replace(/\/?$/, "/")
  const base = getBaseUrl()

  cachedSiteLinksPromise = Promise.all([
    fetch(`${staticUrl}contentIndex.json`).then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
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

type ExcalidrawFactory = (opts: ExcalidrawBoardOptions) => ExcalidrawBoardController
let excalidrawLoadPromise: Promise<ExcalidrawFactory> | null = null

function ensureExcalidrawLoaded(): Promise<ExcalidrawFactory> {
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

function getFirebaseServices(): { app: FirebaseApp; auth: Auth; db: Database } {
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

function formatBytesRu(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} КБ`
  const mb = kb / 1024
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 0 : 1)} МБ`
  const gb = mb / 1024
  return `${gb.toFixed(2)} ГБ`
}

function loadCachedStorageSummary(): StorageSummary | null {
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

function saveCachedStorageSummary(summary: StorageSummary): void {
  try {
    window.sessionStorage.setItem(STORAGE_CACHE_KEY, JSON.stringify(summary))
  } catch {
    // Ignore storage errors
  }
}

const DAY_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" class="dayIcon" viewBox="0 0 35 35" aria-hidden="true"><path d="M6,17.5C6,16.672,5.328,16,4.5,16h-3C0.672,16,0,16.672,0,17.5S0.672,19,1.5,19h3C5.328,19,6,18.328,6,17.5z M7.5,26c-0.414,0-0.789,0.168-1.061,0.439l-2,2C4.168,28.711,4,29.086,4,29.5C4,30.328,4.671,31,5.5,31c0.414,0,0.789-0.168,1.06-0.44l2-2C8.832,28.289,9,27.914,9,27.5C9,26.672,8.329,26,7.5,26z M17.5,6C18.329,6,19,5.328,19,4.5v-3C19,0.672,18.329,0,17.5,0S16,0.672,16,1.5v3C16,5.328,16.671,6,17.5,6z M27.5,9c0.414,0,0.789-0.168,1.06-0.439l2-2C30.832,6.289,31,5.914,31,5.5C31,4.672,30.329,4,29.5,4c-0.414,0-0.789,0.168-1.061,0.44l-2,2C26.168,6.711,26,7.086,26,7.5C26,8.328,26.671,9,27.5,9z M6.439,8.561C6.711,8.832,7.086,9,7.5,9C8.328,9,9,8.328,9,7.5c0-0.414-0.168-0.789-0.439-1.061l-2-2C6.289,4.168,5.914,4,5.5,4C4.672,4,4,4.672,4,5.5c0,0.414,0.168,0.789,0.439,1.06L6.439,8.561z M33.5,16h-3c-0.828,0-1.5,0.672-1.5,1.5s0.672,1.5,1.5,1.5h3c0.828,0,1.5-0.672,1.5-1.5S34.328,16,33.5,16z M28.561,26.439C28.289,26.168,27.914,26,27.5,26c-0.828,0-1.5,0.672-1.5,1.5c0,0.414,0.168,0.789,0.439,1.06l2,2C28.711,30.832,29.086,31,29.5,31c0.828,0,1.5-0.672,1.5-1.5c0-0.414-0.168-0.789-0.439-1.061L28.561,26.439z M17.5,29c-0.829,0-1.5,0.672-1.5,1.5v3c0,0.828,0.671,1.5,1.5,1.5s1.5-0.672,1.5-1.5v-3C19,29.672,18.329,29,17.5,29z M17.5,7C11.71,7,7,11.71,7,17.5S11.71,28,17.5,28S28,23.29,28,17.5S23.29,7,17.5,7z M17.5,25c-4.136,0-7.5-3.364-7.5-7.5c0-4.136,3.364-7.5,7.5-7.5c4.136,0,7.5,3.364,7.5,7.5C25,21.636,21.636,25,17.5,25z"/></svg>`
const NIGHT_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" class="nightIcon" viewBox="0 0 100 100" aria-hidden="true"><path d="M96.76,66.458c-0.853-0.852-2.15-1.064-3.23-0.534c-6.063,2.991-12.858,4.571-19.655,4.571C62.022,70.495,50.88,65.88,42.5,57.5C29.043,44.043,25.658,23.536,34.076,6.47c0.532-1.08,0.318-2.379-0.534-3.23c-0.851-0.852-2.15-1.064-3.23-0.534c-4.918,2.427-9.375,5.619-13.246,9.491c-9.447,9.447-14.65,22.008-14.65,35.369c0,13.36,5.203,25.921,14.65,35.368s22.008,14.65,35.368,14.65c13.361,0,25.921-5.203,35.369-14.65c3.872-3.871,7.064-8.328,9.491-13.246C97.826,68.608,97.611,67.309,96.76,66.458z"/></svg>`
const DRAG_GRIP_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" aria-hidden="true"><circle cx="5.5" cy="3.5" r="1.25"/><circle cx="10.5" cy="3.5" r="1.25"/><circle cx="5.5" cy="8" r="1.25"/><circle cx="10.5" cy="8" r="1.25"/><circle cx="5.5" cy="12.5" r="1.25"/><circle cx="10.5" cy="12.5" r="1.25"/></svg>`
const FULLSCREEN_ENTER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/></svg>`
const FULLSCREEN_EXIT_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2.5V6H2.5M13.5 6H10V2.5M10 13.5V10h3.5M2.5 10H6v3.5"/></svg>`
const LINK_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.8 9.2a3.3 3.3 0 0 0 4.6.2l2.1-2.1a3.2 3.2 0 0 0-4.5-4.6L7.8 3.9M9.2 6.8a3.3 3.3 0 0 0-4.6-.2L2.5 8.7a3.2 3.2 0 1 0 4.5 4.6l1.2-1.2"/></svg>`
const CODEX_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 3.5h4.2c1 0 1.8.6 1.8 1.5V13c0-.7-.8-1.2-1.8-1.2H2V3.5zm12 0H9.8c-1 0-1.8.6-1.8 1.5V13c0-.7.8-1.2 1.8-1.2H14V3.5z"/></svg>`
const IMAGE_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="1.8"/><circle cx="5.6" cy="6.1" r="1"/><path d="M2.5 11.4l3-3 2.3 2.3 2-2 3.7 3.2"/></svg>`
const STORAGE_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="8" cy="3.6" rx="5.2" ry="1.8"/><path d="M2.8 3.6v8.8c0 1 2.3 1.8 5.2 1.8s5.2-.8 5.2-1.8V3.6"/><path d="M2.8 8c0 1 2.3 1.8 5.2 1.8s5.2-.8 5.2-1.8"/></svg>`
const BACKUP_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.5v7.2M5 7l3 3 3-3M2.5 11.5v1.8a.7.7 0 0 0 .7.7h9.6a.7.7 0 0 0 .7-.7v-1.8"/></svg>`
const CALLOUT_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.2" y="2.4" width="11.6" height="11.2" rx="1.8"/><path d="M5.2 2.4v11.2M7.8 6h3.8M7.8 8.8h3.8"/></svg>`
const MENU_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M2.5 4h11M2.5 8h11M2.5 12h11"/></svg>`
const CHEVRON_DOWN_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>`
const BOOK_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 3.2h4.2c1 0 1.8.6 1.8 1.5V13c0-.7-.8-1.2-1.8-1.2H2V3.2zm12 0H9.8c-1 0-1.8.6-1.8 1.5V13c0-.7.8-1.2 1.8-1.2H14V3.2z"/></svg>`
const PENCIL_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.6 2.2a1.4 1.4 0 0 1 2 2L5.4 12.4 2.2 13.4l1-3.2L11.6 2.2z"/><path d="M9.8 4l2.2 2.2"/></svg>`

class CollabNotesController {
  private readonly root: HTMLElement
  private mode: NotesMode

  private auth: Auth | null = null
  private db: Database | null = null
  private currentUser: User | null = null
  private isMaster = false
  private authError = ""

  private isFullscreen = loadFullscreenFlag()
  private isReadingMode = loadReadingModeFlag()
  private sessionCanEdit = true
  private notesTheme: NotesTheme = loadNotesTheme()

  private viewingUid: string | null = null
  private players: PlayerProfile[] = []
  private playersUnsub: (() => void) | null = null
  private nicknames: Record<string, string> = {}
  private nicknamesUnsub: (() => void) | null = null
  private authSeq = 0

  private activeNoteId: string | null = null
  private personalNotes: PersonalNoteMeta[] = []
  private ensuredSheetUids = new Set<string>()
  private personalMetaUnsub: (() => void) | null = null
  private authUnsub: (() => void) | null = null
  private session: ActiveSession = {
    editor: null,
    board: null,
    sheet: null,
    provider: null,
    ydoc: null,
    noteId: null,
    ownerUid: null,
    kind: null,
  }

  private appEl: HTMLElement | null = null
  private statusEl: HTMLElement | null = null
  private statusTextEl: HTMLElement | null = null
  private peersEl: HTMLElement | null = null
  private lastPeersSignature = ""
  private lastStatusKey = ""
  private isSupersededState = false
  private fullscreenBtnEl: HTMLButtonElement | null = null
  private themeBtnEl: HTMLButtonElement | null = null
  private mentionPopEl: HTMLElement | null = null
  private dmSelectEl: HTMLSelectElement | null = null
  private storageBtnEl: HTMLButtonElement | null = null
  private storageSummary: StorageSummary | null = loadCachedStorageSummary()
  private storageModalEl: HTMLElement | null = null
  private userChipNameEl: HTMLElement | null = null
  private nicknameModalEl: HTMLElement | null = null
  private sidebarHeadActionsEl: HTMLElement | null = null
  private sidebarEl: HTMLElement | null = null
  private mobileNavBtnEl: HTMLButtonElement | null = null
  private mobileNavTitleEl: HTMLElement | null = null
  private mobileSidebarOpen = false
  private listEl: HTMLElement | null = null
  private editorColEl: HTMLElement | null = null
  private toolbarEl: HTMLElement | null = null
  private viewModeBtnEl: HTMLButtonElement | null = null
  private docTitleInputEl: HTMLInputElement | null = null
  private lastSavedTitle = ""
  private docDeleteBtnEl: HTMLButtonElement | null = null
  private fontSizeSelectEl: HTMLSelectElement | null = null
  private textColorIndicatorEl: HTMLElement | null = null
  private highlightIndicatorEl: HTMLElement | null = null
  private toolbarDocClickCleanup: (() => void) | null = null
  private toolbarRafId: number | null = null
  private pendingToolbarEditor: Editor | undefined = undefined
  private dragCleanup: (() => void) | null = null
  private resizeCleanup: (() => void) | null = null
  private hashChangeCleanup: (() => void) | null = null
  private destroyed = false

  constructor(root: HTMLElement) {
    this.root = root
    this.mode = this.resolveModeFromLocation()
    this.init()
  }

  private resolveModeFromLocation(): NotesMode {
    const hash = window.location.hash
    const search = window.location.search
    if (
      /(?:^|[#&])mode=shared(?:&|$)/i.test(hash) ||
      /(?:^|[?&])mode=shared(?:&|$)/i.test(search) ||
      /(?:^|[#&])note=[^&]+/i.test(hash)
    ) {
      return "shared"
    }
    if (
      /(?:^|[#&])mode=personal(?:&|$)/i.test(hash) ||
      /(?:^|[?&])mode=personal(?:&|$)/i.test(search)
    ) {
      return "personal"
    }
    return this.root.dataset.mode === "shared" ? "shared" : "personal"
  }

  private init(): void {
    const onResize = () => {
      this.syncStickyToolbarOffset()
      this.closeToolbarPopovers()
    }
    window.addEventListener("resize", onResize)
    this.resizeCleanup = () => window.removeEventListener("resize", onResize)

    const onHashChange = () => {
      if (this.destroyed || !this.currentUser) return
      const nextMode = this.resolveModeFromLocation()
      if (nextMode !== this.mode) {
        this.switchMode(nextMode, false)
        return
      }
      if (this.mode === "shared") {
        const requested = this.readHashNoteId()
        const target = SHARED_NOTES.find((n) => n.id === requested) || SHARED_NOTES[0]
        if (target && target.id !== this.activeNoteId) {
          this.renderSharedList(target.id)
          this.openSharedNote(target)
        }
      }
    }
    window.addEventListener("hashchange", onHashChange)
    this.hashChangeCleanup = () => window.removeEventListener("hashchange", onHashChange)

    if (!isFirebaseConfigured()) {
      this.renderSetupNotice()
      return
    }

    const { auth, db } = getFirebaseServices()
    this.auth = auth
    this.db = db

    this.renderLoading("Проверяем авторизацию...")
    void getRedirectResult(auth).catch((err) => {
      if (this.destroyed) return
      const code = (err as { code?: string })?.code
      if (code && code !== "auth/no-auth-event") {
        this.authError = formatFirebaseError(err)
        if (!this.currentUser) {
          this.renderForAuthState()
        }
      }
    })
    this.authUnsub = onAuthStateChanged(
      auth,
      async (user) => {
        if (this.destroyed) return
        const seq = ++this.authSeq

        if (!user) {
          this.currentUser = null
          this.isMaster = false
          this.viewingUid = null
          this.nicknames = {}
          this.teardownNicknamesSub()
          this.teardownPlayersSub()
          this.teardownPersonalMeta()
          this.teardownSession()
          this.renderForAuthState()
          return
        }

        this.teardownNicknamesSub()
        this.teardownPlayersSub()
        this.teardownPersonalMeta()
        this.teardownSession()
        this.renderLoading("Проверяем доступ...")

        try {
          const probeId = SHARED_NOTES[0]?.id || "session-journal"
          await get(ref(db, `notes/shared/${probeId}/updatedAt`))
        } catch (err) {
          if (this.destroyed || seq !== this.authSeq) return
          const rejectedEmail = user.email || ""
          this.currentUser = null
          this.isMaster = false
          this.viewingUid = null
          this.nicknames = {}
          this.authError = isPermissionDeniedError(err)
            ? rejectedEmail
              ? `Доступ запрещён для аккаунта ${rejectedEmail}. Вход разрешён только участникам из белого списка.`
              : "Доступ запрещён: аккаунт не указан в белом списке участников."
            : formatFirebaseError(err)
          this.renderForAuthState()
          void signOut(auth)
          return
        }

        let isMaster = false
        try {
          await get(ref(db, "notes/players/__master_check__"))
          isMaster = true
        } catch {
          isMaster = false
        }

        try {
          const nickSnap = await get(ref(db, "notes/nicknames"))
          if (!this.destroyed && seq === this.authSeq) {
            this.applyNicknamesSnap(nickSnap)
          }
        } catch {
          // Optional if nicknames haven't been configured yet
        }

        if (this.destroyed || seq !== this.authSeq) return
        this.currentUser = user
        this.isMaster = isMaster
        this.authError = ""
        this.viewingUid = user.uid
        this.subscribeNicknames()
        void this.registerPlayerProfile(user)
        this.renderForAuthState()
      },
      (err) => {
        this.authError = formatFirebaseError(err)
        this.renderForAuthState()
      },
    )
  }

  private applyNicknamesSnap(snap: DataSnapshot): void {
    const next: Record<string, string> = {}
    if (snap.exists()) {
      snap.forEach((childSnap) => {
        const val = childSnap.val()
        if (childSnap.key && typeof val === "string" && val.trim()) {
          next[childSnap.key] = val.trim()
        }
        return false
      })
    }
    this.nicknames = next
  }

  private subscribeNicknames(): void {
    if (!this.db || !this.currentUser) return
    this.teardownNicknamesSub()

    this.nicknamesUnsub = onValue(
      ref(this.db, "notes/nicknames"),
      (snap) => {
        if (this.destroyed) return
        this.applyNicknamesSnap(snap)

        if (this.currentUser && this.userChipNameEl) {
          const label = formatUserLabel(this.currentUser, this.isMaster, this.nicknames)
          this.userChipNameEl.textContent = label
          this.userChipNameEl.title = label
        }

        if (this.currentUser && this.session.provider && this.session.noteId) {
          this.session.provider.awareness.setLocalStateField("user", {
            name: formatUserLabel(this.currentUser, this.isMaster, this.nicknames),
            color: pickUserColor(this.currentUser.uid),
            uid: this.currentUser.uid,
          })
        }

        if (this.players.length > 0) {
          this.players = this.players.map((p) => ({
            ...p,
            displayName:
              this.nicknames[emailToRtdbKey(p.email)] || p.displayName || p.email || p.uid,
          }))
          this.players.sort((a, b) => a.displayName.localeCompare(b.displayName, "ru"))
          this.renderDmPlayerSelect()
        }
      },
      () => {
        // Non-fatal
      },
    )
  }

  private async registerPlayerProfile(user: User): Promise<void> {
    if (!this.db) return
    try {
      await set(ref(this.db, `notes/players/${user.uid}`), {
        uid: user.uid,
        displayName: getDisplayName(user, this.nicknames, this.isMaster),
        email: user.email || "",
        photoURL: user.photoURL || "",
        updatedAt: Date.now(),
      })
    } catch {
      // Non-fatal
    }
  }

  private createAppShell(): HTMLElement {
    const app = document.createElement("div")
    app.className = `hd-notes-app${this.isFullscreen ? " is-fullscreen" : ""}`
    app.dataset.notesTheme = this.notesTheme
    document.body.classList.toggle("hd-notes-fullscreen-open", this.isFullscreen)
    this.appEl = app
    this.syncStickyToolbarOffset()
    return app
  }

  private syncStickyToolbarOffset(): void {
    if (!this.appEl) return
    if (this.isFullscreen) {
      this.appEl.style.setProperty("--hd-notes-sticky-top", "0px")
      return
    }
    const siteHeader = document.querySelector<HTMLElement>(".page > #quartz-body > .sidebar.left")
    let offset = 0
    if (siteHeader) {
      const style = window.getComputedStyle(siteHeader)
      if (style.position === "sticky" || style.position === "fixed") {
        const rect = siteHeader.getBoundingClientRect()
        if (rect.height > 0 && rect.height < 120) {
          offset = Math.round(rect.height)
        }
      }
    }
    this.appEl.style.setProperty("--hd-notes-sticky-top", `${offset}px`)
  }

  private setMobileSidebarOpen(open: boolean): void {
    this.mobileSidebarOpen = open
    this.sidebarEl?.classList.toggle("is-mobile-open", open)
    if (this.mobileNavBtnEl) {
      this.mobileNavBtnEl.classList.toggle("is-open", open)
      this.mobileNavBtnEl.setAttribute("aria-expanded", open ? "true" : "false")
    }
  }

  private updateMobileNavSummary(title?: string): void {
    if (!this.mobileNavTitleEl) return
    const label = title?.trim() || (this.mode === "shared" ? "Разделы партии" : "Страницы")
    this.mobileNavTitleEl.textContent = label
    this.mobileNavTitleEl.title = label
  }

  private isEffectiveReadOnly(): boolean {
    return !this.sessionCanEdit || this.isReadingMode
  }

  private getActiveEditor(): Editor | null {
    if (this.session.editor) return this.session.editor
    if (this.session.sheet) return this.session.sheet.getActiveEditor()
    return null
  }

  private updateViewModeUi(): void {
    const effectiveReadOnly = this.isEffectiveReadOnly()
    if (this.appEl) {
      this.appEl.dataset.viewMode = effectiveReadOnly ? "read" : "edit"
    }
    if (this.viewModeBtnEl) {
      if (!this.sessionCanEdit) {
        this.viewModeBtnEl.style.display = "none"
      } else {
        this.viewModeBtnEl.style.display = ""
        this.viewModeBtnEl.classList.toggle("is-reading", this.isReadingMode)
        this.viewModeBtnEl.setAttribute("aria-pressed", this.isReadingMode ? "true" : "false")
        if (this.isReadingMode) {
          this.viewModeBtnEl.innerHTML = `${PENCIL_ICON_SVG}<span>Правка</span>`
          this.viewModeBtnEl.title = "Режим чтения (защита от случайных правок). Нажмите, чтобы редактировать"
        } else {
          this.viewModeBtnEl.innerHTML = `${BOOK_ICON_SVG}<span>Чтение</span>`
          this.viewModeBtnEl.title = "Режим редактирования. Нажмите, чтобы перейти в режим чтения"
        }
      }
    }
    if (this.toolbarEl) {
      if (effectiveReadOnly) {
        this.closeToolbarPopovers()
      }
      this.toolbarEl.style.display = effectiveReadOnly ? "none" : ""
    }
    if (this.docTitleInputEl) {
      this.docTitleInputEl.disabled = effectiveReadOnly
      this.docTitleInputEl.readOnly = effectiveReadOnly
    }
    if (this.docDeleteBtnEl) {
      this.docDeleteBtnEl.style.display = effectiveReadOnly ? "none" : ""
    }
    if (this.session.editor) {
      if (this.session.editor.isEditable !== !effectiveReadOnly) {
        this.session.editor.setEditable(!effectiveReadOnly)
      }
    }
    if (this.session.board) {
      this.session.board.setReadOnly(effectiveReadOnly)
    }
    if (this.session.sheet) {
      this.session.sheet.setReadOnly(effectiveReadOnly)
    }
  }

  private setReadingMode(next: boolean): void {
    this.isReadingMode = next
    saveReadingModeFlag(next)
    if (next && this.session.editor) {
      this.session.editor.commands.blur()
    }
    this.updateViewModeUi()
  }

  private updateThemeButton(): void {
    if (!this.themeBtnEl) return
    const label =
      this.notesTheme === "dark"
        ? "Переключить заметки на светлую тему"
        : "Переключить заметки на тёмную тему"
    this.themeBtnEl.title = label
    this.themeBtnEl.setAttribute("aria-label", label)
  }

  private updateFullscreenButton(): void {
    if (!this.fullscreenBtnEl) return
    const label = this.isFullscreen ? "Свернуть экран" : "На весь экран"
    const title = this.isFullscreen ? "Выйти из полноэкранного режима" : "Развернуть на весь экран"
    this.fullscreenBtnEl.innerHTML = `${this.isFullscreen ? FULLSCREEN_EXIT_SVG : FULLSCREEN_ENTER_SVG}<span>${label}</span>`
    this.fullscreenBtnEl.title = title
    this.fullscreenBtnEl.setAttribute("aria-label", title)
  }

  private setNotesTheme(next: NotesTheme): void {
    this.notesTheme = next
    saveNotesTheme(next)
    if (this.appEl) {
      this.appEl.dataset.notesTheme = next
    }
    this.updateThemeButton()
    if (this.session.board) {
      this.session.board.setTheme(next)
    }
  }

  private setFullscreen(next: boolean): void {
    this.isFullscreen = next
    saveFullscreenFlag(next)
    document.body.classList.toggle("hd-notes-fullscreen-open", next)
    if (this.appEl) {
      this.appEl.classList.toggle("is-fullscreen", next)
    }
    this.updateFullscreenButton()
    this.syncStickyToolbarOffset()
    window.dispatchEvent(new Event("resize"))
  }

  private switchMode(nextMode: NotesMode, updateHistory = true): void {
    if (this.mode === nextMode) return
    this.mode = nextMode
    this.activeNoteId = null
    this.viewingUid = this.currentUser?.uid || null
    this.teardownPlayersSub()
    this.teardownPersonalMeta()
    this.teardownSession()
    if (updateHistory) {
      const nextUrl =
        nextMode === "shared"
          ? "#mode=shared"
          : window.location.pathname + window.location.search
      window.history.replaceState(null, "", nextUrl)
    }
    this.renderForAuthState()
  }

  private renderTopBar(withWorkspaceControls: boolean): HTMLElement {
    const bar = document.createElement("div")
    bar.className = "hd-notes-topbar"

    const left = document.createElement("div")
    left.className = "hd-notes-topbar-left"

    const switcher = document.createElement("div")
    switcher.className = "hd-notes-mode-switch"

    const personalBtn = document.createElement("button")
    personalBtn.type = "button"
    personalBtn.className = `hd-notes-mode-link${this.mode === "personal" ? " is-active" : ""}`
    personalBtn.textContent = "Личная папка"
    personalBtn.addEventListener("click", () => this.switchMode("personal"))

    const sharedBtn = document.createElement("button")
    sharedBtn.type = "button"
    sharedBtn.className = `hd-notes-mode-link${this.mode === "shared" ? " is-active" : ""}`
    sharedBtn.textContent = "Общие заметки"
    sharedBtn.addEventListener("click", () => this.switchMode("shared"))

    switcher.append(personalBtn, sharedBtn)
    left.appendChild(switcher)

    if (withWorkspaceControls) {
      const status = document.createElement("div")
      status.className = "hd-notes-status"
      status.dataset.status = "connecting"

      const dot = document.createElement("span")
      dot.className = "hd-notes-status-dot"

      const text = document.createElement("span")
      text.textContent = "Подключение..."

      status.append(dot, text)
      left.appendChild(status)
      this.statusEl = status
      this.statusTextEl = text
      this.lastStatusKey = ""
    } else {
      this.statusEl = null
      this.statusTextEl = null
      this.lastStatusKey = ""
    }

    const right = document.createElement("div")
    right.className = "hd-notes-topbar-right"
    this.peersEl = null

    if (withWorkspaceControls) {
      const themeBtn = document.createElement("button")
      themeBtn.type = "button"
      themeBtn.className = "hd-notes-theme-btn"
      themeBtn.innerHTML = `${DAY_ICON_SVG}${NIGHT_ICON_SVG}`
      themeBtn.addEventListener("click", () =>
        this.setNotesTheme(this.notesTheme === "dark" ? "light" : "dark"),
      )
      this.themeBtnEl = themeBtn
      this.updateThemeButton()
      right.appendChild(themeBtn)

      const fsBtn = document.createElement("button")
      fsBtn.type = "button"
      fsBtn.className = "hd-notes-fs-btn"
      fsBtn.addEventListener("click", () => this.setFullscreen(!this.isFullscreen))
      this.fullscreenBtnEl = fsBtn
      this.updateFullscreenButton()
      right.appendChild(fsBtn)
    } else {
      this.themeBtnEl = null
      this.fullscreenBtnEl = null
    }

    if (this.currentUser) {
      const chip = document.createElement("div")
      chip.className = "hd-notes-user-chip"
      if (this.currentUser.photoURL) {
        const img = document.createElement("img")
        img.className = "hd-notes-user-avatar"
        img.src = this.currentUser.photoURL
        img.alt = getDisplayName(this.currentUser, this.nicknames, this.isMaster)
        img.referrerPolicy = "no-referrer"
        chip.appendChild(img)
      }
      const displayLabel = formatUserLabel(this.currentUser, this.isMaster, this.nicknames)
      const nameSpan = document.createElement("span")
      nameSpan.textContent = displayLabel
      nameSpan.title = displayLabel
      this.userChipNameEl = nameSpan
      chip.appendChild(nameSpan)

      const logoutBtn = document.createElement("button")
      logoutBtn.type = "button"
      logoutBtn.className = "hd-notes-btn hd-notes-btn--ghost"
      logoutBtn.textContent = "Выйти"
      logoutBtn.addEventListener("click", () => {
        if (this.auth) void signOut(this.auth)
      })

      right.append(chip, logoutBtn)
    } else {
      this.userChipNameEl = null
    }

    bar.append(left, right)
    return bar
  }

  private renderSetupNotice(): void {
    this.root.innerHTML = ""
    const app = this.createAppShell()
    app.appendChild(this.renderTopBar(false))

    const gate = document.createElement("div")
    gate.className = "hd-notes-gate"
    gate.innerHTML = `
      <h2>Нужна настройка Firebase</h2>
      <p>
        Заполните <code>local-plugins/collab-notes/firebase-config.ts</code>
        и опубликуйте правила из <code>firebase.database.rules.json</code>
        по инструкции в <code>FIREBASE_SETUP.md</code>.
      </p>
    `
    app.appendChild(gate)
    this.root.appendChild(app)
  }

  private renderLoading(message = "Проверяем авторизацию..."): void {
    this.root.innerHTML = ""
    const app = this.createAppShell()
    app.appendChild(this.renderTopBar(false))

    const gate = document.createElement("div")
    gate.className = "hd-notes-gate"
    const p = document.createElement("p")
    p.textContent = message
    gate.appendChild(p)
    app.appendChild(gate)
    this.root.appendChild(app)
  }

  private renderForAuthState(): void {
    if (!this.currentUser) {
      this.renderLoginGate()
      return
    }
    this.renderWorkspace()
  }

  private renderLoginGate(): void {
    this.root.innerHTML = ""
    this.editorColEl = null
    this.listEl = null
    this.setFullscreen(false)

    const app = this.createAppShell()
    app.appendChild(this.renderTopBar(false))

    const gate = document.createElement("div")
    gate.className = "hd-notes-gate"

    const heading = document.createElement("h2")
    heading.textContent =
      this.mode === "shared" ? "Общие заметки партии" : "Личная папка заметок"

    const desc = document.createElement("p")
    desc.textContent =
      this.mode === "shared"
        ? "Войдите через Google, чтобы редактировать общие заметки и доски Excalidraw вместе с партией."
        : "Войдите через Google, чтобы открыть свою приватную папку заметок и досок."

    const loginActions = document.createElement("div")
    loginActions.style.display = "flex"
    loginActions.style.flexDirection = "column"
    loginActions.style.alignItems = "center"
    loginActions.style.gap = "0.55rem"

    const loginBtn = document.createElement("button")
    loginBtn.type = "button"
    loginBtn.className = "hd-notes-btn hd-notes-btn--primary"
    loginBtn.textContent = "Войти через Google"

    const redirectBtn = document.createElement("button")
    redirectBtn.type = "button"
    redirectBtn.className = "hd-notes-btn hd-notes-btn--ghost hd-notes-btn--sm"
    redirectBtn.textContent = "Войти без всплывающего окна (если блокируется)"

    const startAuth = async (preferRedirect: boolean) => {
      if (!this.auth) return
      this.authError = ""
      loginBtn.disabled = true
      redirectBtn.disabled = true
      loginBtn.textContent = preferRedirect ? "Переход в Google..." : "Открываем Google..."
      const provider = new GoogleAuthProvider()
      provider.setCustomParameters({ prompt: "select_account" })
      try {
        if (preferRedirect) {
          await signInWithRedirect(this.auth, provider)
          return
        }
        await signInWithPopup(this.auth, provider)
      } catch (err) {
        const code = (err as { code?: string })?.code
        if (code === "auth/popup-blocked") {
          await signInWithRedirect(this.auth, provider)
          return
        }
        this.authError = formatFirebaseError(err)
        this.renderLoginGate()
      }
    }

    loginBtn.addEventListener("click", () => void startAuth(false))
    redirectBtn.addEventListener("click", () => void startAuth(true))

    loginActions.appendChild(loginBtn)
    if (this.authError) {
      loginActions.appendChild(redirectBtn)
    }
    gate.append(heading, desc, loginActions)

    if (this.authError) {
      const errBox = document.createElement("div")
      errBox.className = "hd-notes-gate-error"
      errBox.textContent = this.authError
      gate.appendChild(errBox)
    }

    app.appendChild(gate)
    this.root.appendChild(app)
  }

  private isViewingOtherPlayer(): boolean {
    return Boolean(
      this.mode === "personal" &&
        this.currentUser &&
        this.viewingUid &&
        this.viewingUid !== this.currentUser.uid,
    )
  }

  private renderWorkspace(): void {
    this.root.innerHTML = ""
    const app = this.createAppShell()
    app.appendChild(this.renderTopBar(true))

    const workspace = document.createElement("div")
    workspace.className = "hd-notes-workspace"

    this.mobileSidebarOpen = false
    const mobileNav = document.createElement("div")
    mobileNav.className = "hd-notes-mobile-nav"

    const mobileNavBtn = document.createElement("button")
    mobileNavBtn.type = "button"
    mobileNavBtn.className = "hd-notes-mobile-nav-btn"
    mobileNavBtn.setAttribute("aria-expanded", "false")
    mobileNavBtn.innerHTML = `${MENU_ICON_SVG}<span>Разделы</span>${CHEVRON_DOWN_SVG}`
    mobileNavBtn.addEventListener("click", () => this.setMobileSidebarOpen(!this.mobileSidebarOpen))
    this.mobileNavBtnEl = mobileNavBtn

    const mobileNavTitle = document.createElement("button")
    mobileNavTitle.type = "button"
    mobileNavTitle.className = "hd-notes-mobile-nav-current"
    mobileNavTitle.textContent = this.mode === "shared" ? "Разделы партии" : "Страницы"
    mobileNavTitle.addEventListener("click", () => this.setMobileSidebarOpen(!this.mobileSidebarOpen))
    this.mobileNavTitleEl = mobileNavTitle

    mobileNav.append(mobileNavBtn, mobileNavTitle)

    const sidebar = document.createElement("aside")
    sidebar.className = "hd-notes-sidebar"
    this.sidebarEl = sidebar

    if (this.isMaster && this.currentUser) {
      const dmPanel = document.createElement("div")
      dmPanel.className = "hd-notes-dm-panel"

      const dmHead = document.createElement("div")
      dmHead.className = "hd-notes-dm-head"

      const dmLabel = document.createElement("label")
      dmLabel.className = "hd-notes-dm-label"
      dmLabel.textContent = this.mode === "personal" ? "Мастер: папка игрока" : "Панель Мастера"

      const dmTools = document.createElement("div")
      dmTools.className = "hd-notes-dm-tools"

      const storageBtn = document.createElement("button")
      storageBtn.type = "button"
      storageBtn.className = "hd-notes-storage-btn"
      storageBtn.addEventListener("click", () => this.openStorageModal())
      this.storageBtnEl = storageBtn
      this.updateStorageButton()
      if (!this.storageSummary) {
        void this.refreshStorageSummary(false)
      }

      const nicksBtn = document.createElement("button")
      nicksBtn.type = "button"
      nicksBtn.className = "hd-notes-btn hd-notes-btn--ghost hd-notes-btn--sm"
      nicksBtn.textContent = "Ники"
      nicksBtn.title = "Настроить отображаемые ники участников по почте"
      nicksBtn.addEventListener("click", () => this.openNicknamesModal())

      const backupBtn = document.createElement("button")
      backupBtn.type = "button"
      backupBtn.className = "hd-notes-storage-btn hd-notes-backup-btn"
      backupBtn.innerHTML = `${BACKUP_ICON_SVG}<span>Бэкап</span>`
      backupBtn.title = "Скачать ZIP-архив со всеми заметками в Markdown (.md) и досками"
      backupBtn.addEventListener("click", async () => {
        if (!this.db || !this.isMaster) return
        backupBtn.disabled = true
        const labelSpan = backupBtn.querySelector("span")
        if (labelSpan) labelSpan.textContent = "..."
        try {
          const res = await exportMasterBackupZip({
            db: this.db,
            nicknames: this.nicknames,
            onProgress: (label) => {
              backupBtn.title = label
            },
          })
          if (labelSpan) labelSpan.textContent = "Готово"
          backupBtn.title = `Скачано: ${res.notesCount} заметок, ${res.boardsCount} досок, ${res.assetsCount} изобр.`
          window.setTimeout(() => {
            if (labelSpan) labelSpan.textContent = "Бэкап"
            backupBtn.title =
              "Скачать ZIP-архив со всеми заметками в Markdown (.md) и досками"
          }, 2500)
        } catch (err) {
          this.setStatus("error", formatFirebaseError(err))
          if (labelSpan) labelSpan.textContent = "Ошибка"
          window.setTimeout(() => {
            if (labelSpan) labelSpan.textContent = "Бэкап"
          }, 2500)
        } finally {
          backupBtn.disabled = false
        }
      })

      dmTools.append(storageBtn, backupBtn, nicksBtn)
      dmHead.append(dmLabel, dmTools)
      dmPanel.appendChild(dmHead)

      if (this.mode === "personal") {
        const select = document.createElement("select")
        select.className = "hd-notes-dm-select"
        select.addEventListener("change", () => {
          this.viewingUid = select.value || this.currentUser!.uid
          this.activeNoteId = null
          this.teardownSession()
          this.updatePersonalSidebarActions()
          this.subscribePersonalNotes()
          this.setMobileSidebarOpen(false)
        })
        this.dmSelectEl = select
        dmPanel.appendChild(select)
      } else {
        this.dmSelectEl = null
      }

      sidebar.appendChild(dmPanel)
      this.subscribePlayersDirectory()
    } else {
      this.dmSelectEl = null
      this.storageBtnEl = null
    }

    const sidebarHead = document.createElement("div")
    sidebarHead.className = "hd-notes-sidebar-head"

    const sidebarTitle = document.createElement("span")
    sidebarTitle.className = "hd-notes-sidebar-title"
    sidebarTitle.textContent = this.mode === "shared" ? "Разделы партии" : "Страницы"
    sidebarHead.appendChild(sidebarTitle)

    const actions = document.createElement("div")
    actions.className = "hd-notes-sidebar-actions"
    this.sidebarHeadActionsEl = actions
    sidebarHead.appendChild(actions)
    this.updatePersonalSidebarActions()

    const list = document.createElement("div")
    list.className = "hd-notes-list"
    this.listEl = list

    sidebar.append(sidebarHead, list)

    const editorCol = document.createElement("div")
    editorCol.className = "hd-notes-editor-col"
    this.editorColEl = editorCol

    workspace.append(mobileNav, sidebar, editorCol)
    app.appendChild(workspace)
    this.root.appendChild(app)

    if (this.mode === "shared") {
      const requested = this.readHashNoteId()
      const initial = SHARED_NOTES.find((n) => n.id === requested) || SHARED_NOTES[0]
      this.renderSharedList(initial?.id || null)
      if (initial) {
        this.openSharedNote(initial)
      }
    } else {
      this.subscribePersonalNotes()
    }
  }

  private canEditTargetFolder(ownerUid?: string | null): boolean {
    if (!this.currentUser) return false
    const uid = ownerUid || this.viewingUid || this.currentUser.uid
    return uid === this.currentUser.uid || this.isMaster
  }

  private updatePersonalSidebarActions(): void {
    if (!this.sidebarHeadActionsEl) return
    this.sidebarHeadActionsEl.innerHTML = ""
    if (this.mode !== "personal" || !this.currentUser) return

    const targetUid = this.viewingUid || this.currentUser.uid
    const canEdit = this.canEditTargetFolder(targetUid)

    if (canEdit) {
      const newDocBtn = document.createElement("button")
      newDocBtn.type = "button"
      newDocBtn.className = "hd-notes-btn hd-notes-btn--primary hd-notes-btn--sm"
      newDocBtn.textContent = "+ Заметка"
      newDocBtn.title = "Создать текстовую заметку"
      newDocBtn.addEventListener("click", () => {
        void this.createPersonalItem("doc")
      })

      const newCanvasBtn = document.createElement("button")
      newCanvasBtn.type = "button"
      newCanvasBtn.className = "hd-notes-btn hd-notes-btn--sm"
      newCanvasBtn.textContent = "+ Excalidraw"
      newCanvasBtn.title = "Создать доску Excalidraw"
      newCanvasBtn.addEventListener("click", () => {
        void this.createPersonalItem("canvas")
      })

      this.sidebarHeadActionsEl.append(newDocBtn, newCanvasBtn)
    }

    const exportBtn = document.createElement("button")
    exportBtn.type = "button"
    exportBtn.className = "hd-notes-storage-btn hd-notes-backup-btn"
    exportBtn.innerHTML = `${BACKUP_ICON_SVG}<span>ZIP</span>`
    exportBtn.title = "Скачать ZIP-архив заметок этой папки в Markdown (.md) и Excalidraw"
    exportBtn.addEventListener("click", async () => {
      if (!this.db || !this.currentUser) return
      const uid = this.viewingUid || this.currentUser.uid
      const player = this.players.find((p) => p.uid === uid)
      const playerName =
        uid === this.currentUser.uid
          ? getDisplayName(this.currentUser, this.nicknames, this.isMaster)
          : player?.displayName || uid
      exportBtn.disabled = true
      const labelSpan = exportBtn.querySelector("span")
      if (labelSpan) labelSpan.textContent = "..."
      try {
        const res = await exportPersonalBackupZip({
          db: this.db,
          uid,
          playerName,
        })
        if (labelSpan) labelSpan.textContent = "Готово"
        exportBtn.title = `Скачано: ${res.notesCount} заметок, ${res.boardsCount} досок, ${res.assetsCount} изобр.`
        window.setTimeout(() => {
          if (labelSpan) labelSpan.textContent = "ZIP"
          exportBtn.title = "Скачать ZIP-архив заметок этой папки в Markdown (.md) и Excalidraw"
        }, 2500)
      } catch (err) {
        this.setStatus("error", formatFirebaseError(err))
        if (labelSpan) labelSpan.textContent = "Ошибка"
        window.setTimeout(() => {
          if (labelSpan) labelSpan.textContent = "ZIP"
        }, 2500)
      } finally {
        exportBtn.disabled = false
      }
    })
    this.sidebarHeadActionsEl.appendChild(exportBtn)
  }

  private subscribePlayersDirectory(): void {
    if (!this.db || !this.isMaster || !this.currentUser) return
    this.teardownPlayersSub()

    const playersRef = ref(this.db, "notes/players")
    this.playersUnsub = onValue(
      playersRef,
      (snap) => {
        if (this.destroyed) return
        const list: PlayerProfile[] = []
        if (snap.exists()) {
          snap.forEach((childSnap) => {
            const val = childSnap.val() as Partial<PlayerProfile> | null
            if (childSnap.key && val) {
              const resolvedName =
                this.nicknames[emailToRtdbKey(val.email)] ||
                val.displayName ||
                val.email ||
                childSnap.key
              list.push({
                uid: childSnap.key,
                displayName: resolvedName,
                email: val.email || "",
                photoURL: val.photoURL,
                updatedAt: Number(val.updatedAt || 0),
              })
            }
            return false
          })
        }
        list.sort((a, b) => a.displayName.localeCompare(b.displayName, "ru"))
        this.players = list
        this.renderDmPlayerSelect()
        for (const p of list) {
          void this.ensurePlayerSheet(p.uid, false, false)
        }
      },
      (err) => {
        this.setStatus("error", formatFirebaseError(err))
      },
    )
  }

  private renderDmPlayerSelect(): void {
    if (!this.dmSelectEl || !this.currentUser) return
    const currentSelection = this.viewingUid || this.currentUser.uid
    this.dmSelectEl.innerHTML = ""

    const ownOpt = document.createElement("option")
    ownOpt.value = this.currentUser.uid
    ownOpt.textContent = `Моя папка (${getDisplayName(this.currentUser, this.nicknames, this.isMaster)})`
    this.dmSelectEl.appendChild(ownOpt)

    for (const p of this.players) {
      if (p.uid === this.currentUser.uid) continue
      const opt = document.createElement("option")
      opt.value = p.uid
      opt.textContent = p.email ? `${p.displayName} (${p.email})` : p.displayName
      this.dmSelectEl.appendChild(opt)
    }

    this.dmSelectEl.value = currentSelection
  }

  private closeNicknamesModal(): void {
    if (this.nicknameModalEl) {
      this.nicknameModalEl.remove()
      this.nicknameModalEl = null
    }
  }

  private async savePlayerNickname(email: string, nickname: string): Promise<void> {
    if (!this.db || !this.isMaster) return
    const key = emailToRtdbKey(email)
    const cleaned = nickname.trim()
    if (!key) return

    await set(ref(this.db, `notes/nicknames/${key}`), cleaned || null)

    const matching = this.players.find(
      (p) => emailToRtdbKey(p.email) === key,
    )
    if (matching && cleaned) {
      await update(ref(this.db, `notes/players/${matching.uid}`), {
        displayName: cleaned,
      })
    }
  }

  private openNicknamesModal(): void {
    if (!this.isMaster || !this.appEl) return
    this.closeNicknamesModal()

    const overlay = document.createElement("div")
    overlay.className = "hd-notes-modal-backdrop"
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) this.closeNicknamesModal()
    })

    const modal = document.createElement("div")
    modal.className = "hd-notes-modal"

    const header = document.createElement("div")
    header.className = "hd-notes-modal-head"

    const title = document.createElement("h3")
    title.textContent = "Ники участников"

    const closeBtn = document.createElement("button")
    closeBtn.type = "button"
    closeBtn.className = "hd-notes-btn hd-notes-btn--ghost hd-notes-btn--sm"
    closeBtn.textContent = "Закрыть"
    closeBtn.addEventListener("click", () => this.closeNicknamesModal())

    header.append(title, closeBtn)

    const hint = document.createElement("p")
    hint.className = "hd-notes-modal-hint"
    hint.textContent =
      "Ники сохраняются только внутри приватной базы Firebase (notes/nicknames) и не попадают в код на GitHub."

    const rowsWrap = document.createElement("div")
    rowsWrap.className = "hd-notes-nick-rows"

    const errBox = document.createElement("div")
    errBox.className = "hd-notes-gate-error"
    errBox.style.display = "none"
    errBox.style.marginTop = "0"

    const showErr = (msg: string) => {
      errBox.textContent = msg
      errBox.style.display = msg ? "block" : "none"
    }

    const renderRows = () => {
      rowsWrap.innerHTML = ""
      const entries = new Map<string, { email: string; current: string }>()

      for (const p of this.players) {
        if (!p.email) continue
        const key = emailToRtdbKey(p.email)
        entries.set(key, {
          email: p.email,
          current: this.nicknames[key] || p.displayName || "",
        })
      }
      for (const [key, nick] of Object.entries(this.nicknames)) {
        if (!entries.has(key)) {
          entries.set(key, { email: rtdbKeyToEmail(key), current: nick })
        }
      }

      if (entries.size === 0) {
        const empty = document.createElement("div")
        empty.className = "hd-notes-empty-list"
        empty.textContent = "Пока нет записей. Добавьте почту и ник ниже."
        rowsWrap.appendChild(empty)
      }

      entries.forEach(({ email, current }) => {
        const row = document.createElement("div")
        row.className = "hd-notes-nick-row"

        const mailSpan = document.createElement("span")
        mailSpan.className = "hd-notes-nick-email"
        mailSpan.textContent = email
        mailSpan.title = email

        const input = document.createElement("input")
        input.type = "text"
        input.className = "hd-notes-nick-input"
        input.value = current
        input.placeholder = "Ник"

        const saveBtn = document.createElement("button")
        saveBtn.type = "button"
        saveBtn.className = "hd-notes-btn hd-notes-btn--primary hd-notes-btn--sm"
        saveBtn.textContent = "Сохранить"
        saveBtn.addEventListener("click", async () => {
          showErr("")
          saveBtn.disabled = true
          try {
            await this.savePlayerNickname(email, input.value)
            saveBtn.textContent = "Готово"
            window.setTimeout(() => {
              saveBtn.textContent = "Сохранить"
              saveBtn.disabled = false
            }, 900)
          } catch (err) {
            showErr(formatFirebaseError(err))
            saveBtn.disabled = false
          }
        })

        row.append(mailSpan, input, saveBtn)
        rowsWrap.appendChild(row)
      })
    }

    renderRows()

    const addForm = document.createElement("div")
    addForm.className = "hd-notes-nick-add"

    const addEmail = document.createElement("input")
    addEmail.type = "email"
    addEmail.className = "hd-notes-nick-input"
    addEmail.placeholder = "email@gmail.com"

    const addNick = document.createElement("input")
    addNick.type = "text"
    addNick.className = "hd-notes-nick-input"
    addNick.placeholder = "Ник участника"

    const addBtn = document.createElement("button")
    addBtn.type = "button"
    addBtn.className = "hd-notes-btn hd-notes-btn--sm"
    addBtn.textContent = "Добавить"
    addBtn.addEventListener("click", async () => {
      const email = addEmail.value.trim()
      const nick = addNick.value.trim()
      if (!email || !nick) return
      showErr("")
      addBtn.disabled = true
      try {
        await this.savePlayerNickname(email, nick)
        addEmail.value = ""
        addNick.value = ""
        renderRows()
      } catch (err) {
        showErr(formatFirebaseError(err))
      } finally {
        addBtn.disabled = false
      }
    })

    addForm.append(addEmail, addNick, addBtn)
    modal.append(header, hint, errBox, rowsWrap, addForm)
    overlay.appendChild(modal)
    this.appEl.appendChild(overlay)
    this.nicknameModalEl = overlay
  }

  private updateStorageButton(): void {
    if (!this.storageBtnEl) return
    const summary = this.storageSummary
    if (!summary) {
      this.storageBtnEl.innerHTML = `${STORAGE_ICON_SVG}<span>—</span>`
      this.storageBtnEl.title =
        "Заполненность БД и трафик (Spark: 1 ГБ / 10 ГБ в мес). Нажмите для подробностей"
      this.storageBtnEl.dataset.level = "ok"
      return
    }
    const storagePct = Math.min(100, (summary.totalBytes / SPARK_STORAGE_LIMIT_BYTES) * 100)
    const trafficPct = Math.min(
      100,
      (summary.monthlyTrafficBytes / SPARK_TRAFFIC_LIMIT_BYTES) * 100,
    )
    const maxPct = Math.max(storagePct, trafficPct)
    const pctLabel =
      storagePct > 0 && storagePct < 0.1
        ? "<0.1%"
        : `${storagePct < 10 ? storagePct.toFixed(1) : Math.round(storagePct)}%`
    this.storageBtnEl.innerHTML = `${STORAGE_ICON_SVG}<span>${pctLabel}</span>`
    this.storageBtnEl.dataset.level = maxPct >= 85 ? "danger" : maxPct >= 60 ? "warn" : "ok"
    this.storageBtnEl.title = `Хранилище: ${formatBytesRu(summary.totalBytes)} из 1 ГБ · Трафик (${summary.trafficMonth}): ${formatBytesRu(summary.monthlyTrafficBytes)} из 10 ГБ`
  }

  private async refreshStorageSummary(force = false): Promise<StorageSummary | null> {
    if (!this.db || !this.isMaster) return null
    const now = Date.now()
    const trafficMonth = getCurrentTrafficMonthKey()
    if (
      !force &&
      this.storageSummary &&
      this.storageSummary.trafficMonth === trafficMonth &&
      now - this.storageSummary.fetchedAt < STORAGE_CACHE_TTL_MS
    ) {
      return this.storageSummary
    }
    if (
      force &&
      this.storageSummary &&
      now - this.storageSummary.fetchedAt < STORAGE_MANUAL_COOLDOWN_MS
    ) {
      return this.storageSummary
    }

    const [snap, trafficSnap] = await Promise.all([
      get(ref(this.db, "notes/storage")),
      get(ref(this.db, `notes/traffic/${trafficMonth}/downloadBytes`)),
    ])
    let totalBytes = 0
    let sharedBytes = 0
    let personalBytes = 0
    let docCount = 0

    if (snap.exists()) {
      snap.forEach((childSnap) => {
        const val = childSnap.val()
        if (typeof val === "number" && Number.isFinite(val) && val > 0) {
          totalBytes += val
          docCount += 1
          if (childSnap.key?.startsWith("shared__")) {
            sharedBytes += val
          } else {
            personalBytes += val
          }
        }
        return false
      })
    }

    const rawTraffic = trafficSnap.val()
    const monthlyTrafficBytes =
      typeof rawTraffic === "number" && Number.isFinite(rawTraffic) && rawTraffic > 0
        ? rawTraffic
        : 0

    const next: StorageSummary = {
      totalBytes,
      sharedBytes,
      personalBytes,
      docCount,
      monthlyTrafficBytes,
      trafficMonth,
      fetchedAt: Date.now(),
    }
    this.storageSummary = next
    saveCachedStorageSummary(next)
    this.updateStorageButton()
    return next
  }

  private closeStorageModal(): void {
    if (this.storageModalEl) {
      this.storageModalEl.remove()
      this.storageModalEl = null
    }
  }

  private openStorageModal(): void {
    if (!this.isMaster || !this.appEl) return
    this.closeStorageModal()

    const overlay = document.createElement("div")
    overlay.className = "hd-notes-modal-backdrop"
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) this.closeStorageModal()
    })

    const modal = document.createElement("div")
    modal.className = "hd-notes-modal"

    const header = document.createElement("div")
    header.className = "hd-notes-modal-head"

    const title = document.createElement("h3")
    title.textContent = "Хранилище и трафик Firebase (Spark)"

    const closeBtn = document.createElement("button")
    closeBtn.type = "button"
    closeBtn.className = "hd-notes-btn hd-notes-btn--ghost hd-notes-btn--sm"
    closeBtn.textContent = "Закрыть"
    closeBtn.addEventListener("click", () => this.closeStorageModal())
    header.append(title, closeBtn)

    const body = document.createElement("div")
    body.className = "hd-notes-storage-body"

    const errBox = document.createElement("div")
    errBox.className = "hd-notes-gate-error"
    errBox.style.display = "none"
    errBox.style.marginTop = "0"

    const meterWrap = document.createElement("div")
    meterWrap.className = "hd-notes-storage-meter"

    const meterTop = document.createElement("div")
    meterTop.className = "hd-notes-storage-top"

    const meterFillWrap = document.createElement("div")
    meterFillWrap.className = "hd-notes-storage-track"
    const meterFill = document.createElement("div")
    meterFill.className = "hd-notes-storage-fill"
    meterFillWrap.appendChild(meterFill)

    const breakdown = document.createElement("div")
    breakdown.className = "hd-notes-storage-meta"

    meterWrap.append(meterTop, meterFillWrap, breakdown)

    const trafficWrap = document.createElement("div")
    trafficWrap.className = "hd-notes-storage-meter"

    const trafficTop = document.createElement("div")
    trafficTop.className = "hd-notes-storage-top"

    const trafficFillWrap = document.createElement("div")
    trafficFillWrap.className = "hd-notes-storage-track"
    const trafficFill = document.createElement("div")
    trafficFill.className = "hd-notes-storage-fill"
    trafficFillWrap.appendChild(trafficFill)

    const trafficMeta = document.createElement("div")
    trafficMeta.className = "hd-notes-storage-meta"

    trafficWrap.append(trafficTop, trafficFillWrap, trafficMeta)

    const quotaHint = document.createElement("p")
    quotaHint.className = "hd-notes-modal-hint"
    quotaHint.textContent =
      "Лимиты бесплатного Spark: 1 ГБ в БД, 10 ГБ/мес трафика, 100 одновременных подключений. Счётчик трафика считает объём скачанных участниками заметок/досок/курсоров (с учётом служебных заголовков Firebase в консоли может быть на ~10–20% больше). Данные кэшируются на 5 мин и не спамят БД."

    const footer = document.createElement("div")
    footer.className = "hd-notes-storage-footer"

    const updatedLabel = document.createElement("span")
    updatedLabel.className = "hd-notes-modal-hint"

    const refreshBtn = document.createElement("button")
    refreshBtn.type = "button"
    refreshBtn.className = "hd-notes-btn hd-notes-btn--sm"
    refreshBtn.textContent = "Обновить"

    footer.append(updatedLabel, refreshBtn)

    const renderStats = (summary: StorageSummary | null) => {
      if (!summary) {
        meterTop.textContent = "Загрузка оценки..."
        meterFill.style.width = "0%"
        breakdown.textContent = ""
        trafficTop.textContent = "Трафик за месяц: загрузка..."
        trafficFill.style.width = "0%"
        trafficMeta.textContent = ""
        updatedLabel.textContent = ""
        return
      }
      const pct = Math.min(100, (summary.totalBytes / SPARK_STORAGE_LIMIT_BYTES) * 100)
      const pctText = pct > 0 && pct < 0.01 ? "<0.01%" : `${pct.toFixed(2)}%`
      meterTop.textContent = `Хранилище: ${formatBytesRu(summary.totalBytes)} из 1 ГБ (${pctText})`
      meterFill.style.width = `${Math.max(summary.totalBytes > 0 ? 1.5 : 0, pct)}%`
      meterFill.dataset.level = pct >= 85 ? "danger" : pct >= 60 ? "warn" : "ok"
      breakdown.textContent = `Учтено страниц/досок: ${summary.docCount} · Общие: ${formatBytesRu(summary.sharedBytes)} · Личные: ${formatBytesRu(summary.personalBytes)}`

      const tPct = Math.min(100, (summary.monthlyTrafficBytes / SPARK_TRAFFIC_LIMIT_BYTES) * 100)
      const tPctText = tPct > 0 && tPct < 0.01 ? "<0.01%" : `${tPct.toFixed(2)}%`
      trafficTop.textContent = `Трафик (${summary.trafficMonth}): ${formatBytesRu(summary.monthlyTrafficBytes)} из 10 ГБ (${tPctText})`
      trafficFill.style.width = `${Math.max(summary.monthlyTrafficBytes > 0 ? 1.5 : 0, tPct)}%`
      trafficFill.dataset.level = tPct >= 85 ? "danger" : tPct >= 60 ? "warn" : "ok"
      trafficMeta.textContent = "Оценка скачанных полезных данных за текущий календарный месяц (UTC)"

      updatedLabel.textContent = `Обновлено: ${new Date(summary.fetchedAt).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", second: "2-digit" })} (кэш 5 мин)`
    }

    refreshBtn.addEventListener("click", async () => {
      const waitLeft = this.storageSummary
        ? Math.ceil((STORAGE_MANUAL_COOLDOWN_MS - (Date.now() - this.storageSummary.fetchedAt)) / 1000)
        : 0
      if (waitLeft > 0) {
        updatedLabel.textContent = `Подождите ${waitLeft} с до следующего обновления`
        return
      }
      refreshBtn.disabled = true
      errBox.style.display = "none"
      try {
        const res = await this.refreshStorageSummary(true)
        renderStats(res)
      } catch (err) {
        errBox.textContent = isPermissionDeniedError(err)
          ? "Нет доступа к notes/storage или notes/traffic — добавьте их в Firebase Console → Rules."
          : formatFirebaseError(err)
        errBox.style.display = "block"
      } finally {
        refreshBtn.disabled = false
      }
    })

    body.append(errBox, meterWrap, trafficWrap, quotaHint, footer)
    modal.append(header, body)
    overlay.appendChild(modal)
    this.appEl.appendChild(overlay)
    this.storageModalEl = overlay

    renderStats(this.storageSummary)
    if (!this.storageSummary) {
      void this.refreshStorageSummary(false)
        .then((res) => {
          if (!this.destroyed && this.storageModalEl === overlay) renderStats(res)
        })
        .catch((err) => {
          if (!this.destroyed && this.storageModalEl === overlay) {
            errBox.textContent = isPermissionDeniedError(err)
              ? "Нет доступа к notes/storage или notes/traffic — добавьте их в Firebase Console → Rules."
              : formatFirebaseError(err)
            errBox.style.display = "block"
          }
        })
    }
  }

  private readHashNoteId(): string | null {
    const m = window.location.hash.match(/note=([^&]+)/)
    return m ? decodeURIComponent(m[1]) : null
  }

  private renderSharedList(selectedId: string | null): void {
    if (!this.listEl) return
    this.listEl.innerHTML = ""
    for (const note of SHARED_NOTES) {
      const btn = document.createElement("button")
      btn.type = "button"
      btn.className = `hd-notes-item${note.id === selectedId ? " is-active" : ""}`

      const row = document.createElement("div")
      row.className = "hd-notes-item-row"

      const title = document.createElement("span")
      title.className = "hd-notes-item-title"
      title.textContent = note.title
      row.appendChild(title)

      if (note.kind === "canvas") {
        const badge = document.createElement("span")
        badge.className = "hd-notes-kind-badge"
        badge.textContent = "Доска"
        row.appendChild(badge)
      }

      const sub = document.createElement("span")
      sub.className = "hd-notes-item-sub"
      sub.textContent = note.subtitle

      btn.append(row, sub)
      btn.addEventListener("click", () => {
        this.setMobileSidebarOpen(false)
        if (this.activeNoteId === note.id) return
        window.history.replaceState(null, "", `#note=${encodeURIComponent(note.id)}`)
        this.renderSharedList(note.id)
        this.openSharedNote(note)
      })
      this.listEl.appendChild(btn)
    }
  }

  private subscribePersonalNotes(): void {
    if (!this.db || !this.currentUser) return
    const targetUid = this.viewingUid || this.currentUser.uid
    this.teardownPersonalMeta()
    this.isSupersededState = false

    const metaRef = ref(this.db, `notes/personal/${targetUid}/meta`)
    this.personalMetaUnsub = onValue(
      metaRef,
      (snap) => {
        if (this.destroyed) return
        const items: PersonalNoteMeta[] = []
        if (snap.exists()) {
          snap.forEach((childSnap) => {
            const val = childSnap.val() as Partial<PersonalNoteMeta> | null
            if (childSnap.key && val) {
              const kind: NoteKind =
                val.kind === "sheet" ? "sheet" : val.kind === "canvas" ? "canvas" : "doc"
              items.push({
                id: childSnap.key,
                title: val.title || "Без названия",
                kind,
                order: typeof val.order === "number" ? val.order : undefined,
                createdAt: Number(val.createdAt || 0),
                updatedAt: Number(val.updatedAt || 0),
              })
            }
            return false
          })
        }
        items.sort((a, b) => {
          const oa = a.order ?? Number.MAX_SAFE_INTEGER
          const ob = b.order ?? Number.MAX_SAFE_INTEGER
          if (oa !== ob) return oa - ob
          return (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt)
        })
        this.personalNotes = items

        const hasSheet = items.some(
          (n) => n.id === CHARACTER_PROFILE_NOTE_ID || n.kind === "sheet",
        )
        if (hasSheet) {
          this.ensuredSheetUids.add(targetUid)
        } else if (
          this.db &&
          this.canEditTargetFolder(targetUid) &&
          !this.ensuredSheetUids.has(targetUid)
        ) {
          void this.ensurePlayerSheet(targetUid, true, true)
        }

        const currentStillExists = items.some((n) => n.id === this.activeNoteId)
        if (!currentStillExists) {
          this.activeNoteId = items[0]?.id || null
        }

        this.renderPersonalList()

        if (this.activeNoteId) {
          const activeMeta = items.find((n) => n.id === this.activeNoteId)
          if (
            activeMeta &&
            !this.isSupersededState &&
            (this.session.noteId !== activeMeta.id || this.session.ownerUid !== targetUid)
          ) {
            this.openPersonalNote(activeMeta, targetUid)
          } else if (
            activeMeta &&
            this.session.noteId === activeMeta.id &&
            this.session.ownerUid === targetUid
          ) {
            if (
              this.docTitleInputEl &&
              document.activeElement !== this.docTitleInputEl &&
              this.docTitleInputEl.value !== activeMeta.title
            ) {
              this.docTitleInputEl.value = activeMeta.title
              this.lastSavedTitle = activeMeta.title
            }
            this.updateMobileNavSummary(activeMeta.title)
          }
        } else {
          this.isSupersededState = false
          this.teardownSession()
          this.renderPersonalEmptyState(targetUid)
        }
      },
      (err) => {
        this.setStatus("error", formatFirebaseError(err))
      },
    )
  }

  private renderPersonalList(): void {
    if (!this.listEl) return
    this.listEl.innerHTML = ""

    if (this.personalNotes.length === 0) {
      const empty = document.createElement("div")
      empty.className = "hd-notes-empty-list"
      empty.textContent = this.isViewingOtherPlayer()
        ? "У этого игрока пока нет личных заметок."
        : "Пока нет заметок. Создайте текстовую заметку или доску Excalidraw."
      this.listEl.appendChild(empty)
      return
    }

    this.dragCleanup?.()
    this.dragCleanup = null

    const ownerUid = this.viewingUid || this.currentUser?.uid || ""
    const canReorder = this.canEditTargetFolder(ownerUid) && this.personalNotes.length > 1
    const wraps: HTMLElement[] = []

    const computeDropTarget = (
      fromIndex: number,
      clientX: number,
      clientY: number,
    ): { wrapIndex: number; after: boolean; toIndex: number } | null => {
      if (!this.listEl || wraps.length === 0) return null
      const horizontal = window.getComputedStyle(this.listEl).flexDirection === "row"
      const coord = horizontal ? clientX : clientY

      let wrapIndex = wraps.length - 1
      let after = true

      for (let i = 0; i < wraps.length; i++) {
        const rect = wraps[i].getBoundingClientRect()
        const mid = horizontal ? rect.left + rect.width / 2 : rect.top + rect.height / 2
        if (coord < mid) {
          wrapIndex = i
          after = false
          break
        }
      }

      const insertSlot = after ? wrapIndex + 1 : wrapIndex
      const toIndex = insertSlot > fromIndex ? insertSlot - 1 : insertSlot
      if (toIndex === fromIndex) return null
      return { wrapIndex, after, toIndex }
    }

    this.personalNotes.forEach((note, index) => {
      const wrap = document.createElement("div")
      wrap.className = `hd-notes-item-wrap${note.id === this.activeNoteId ? " is-active" : ""}`
      wraps.push(wrap)

      if (canReorder) {
        const handle = document.createElement("span")
        handle.className = "hd-notes-drag-handle"
        handle.innerHTML = DRAG_GRIP_SVG
        handle.title = "Потяните, чтобы изменить порядок"
        handle.setAttribute("role", "button")
        handle.setAttribute("aria-label", "Переместить заметку")

        handle.addEventListener("pointerdown", (e: PointerEvent) => {
          if (e.button !== 0 && e.pointerType === "mouse") return
          e.preventDefault()
          e.stopPropagation()
          this.dragCleanup?.()

          wrap.classList.add("is-dragging")
          document.body.style.cursor = "grabbing"

          let activeDrop: { wrapIndex: number; after: boolean; toIndex: number } | null = null

          const clearIndicators = () => {
            wraps.forEach((el) => el.classList.remove("is-drop-before", "is-drop-after"))
          }

          const updateAt = (x: number, y: number) => {
            clearIndicators()
            activeDrop = computeDropTarget(index, x, y)
            if (activeDrop) {
              wraps[activeDrop.wrapIndex]?.classList.add(
                activeDrop.after ? "is-drop-after" : "is-drop-before",
              )
            }
          }

          const onMove = (ev: PointerEvent) => updateAt(ev.clientX, ev.clientY)

          const cleanup = () => {
            window.removeEventListener("pointermove", onMove)
            window.removeEventListener("pointerup", onUp)
            window.removeEventListener("pointercancel", onCancel)
            wrap.classList.remove("is-dragging")
            clearIndicators()
            document.body.style.cursor = ""
            if (this.dragCleanup === cleanup) {
              this.dragCleanup = null
            }
          }

          const onUp = (ev: PointerEvent) => {
            updateAt(ev.clientX, ev.clientY)
            const drop = activeDrop
            cleanup()
            if (drop && drop.toIndex !== index) {
              void this.reorderPersonalNotes(ownerUid, index, drop.toIndex)
            }
          }

          const onCancel = () => cleanup()

          this.dragCleanup = cleanup
          window.addEventListener("pointermove", onMove)
          window.addEventListener("pointerup", onUp)
          window.addEventListener("pointercancel", onCancel)
        })

        wrap.appendChild(handle)
      }

      const btn = document.createElement("button")
      btn.type = "button"
      btn.className = "hd-notes-item"

      const row = document.createElement("div")
      row.className = "hd-notes-item-row"

      const title = document.createElement("span")
      title.className = "hd-notes-item-title"
      title.textContent = note.title
      row.appendChild(title)

      if (note.kind === "canvas") {
        const badge = document.createElement("span")
        badge.className = "hd-notes-kind-badge"
        badge.textContent = "Доска"
        row.appendChild(badge)
      } else if (note.kind === "sheet") {
        const badge = document.createElement("span")
        badge.className = "hd-notes-kind-badge hd-notes-kind-badge--sheet"
        badge.textContent = "Персонаж"
        row.appendChild(badge)
      }

      const sub = document.createElement("span")
      sub.className = "hd-notes-item-sub"
      sub.textContent = formatDateShort(note.updatedAt || note.createdAt) || (note.kind === "sheet" ? "" : "Личная заметка")
      if (sub.textContent) {
        btn.append(row, sub)
      } else {
        btn.append(row)
      }
      btn.addEventListener("click", () => {
        this.setMobileSidebarOpen(false)
        if (this.activeNoteId === note.id && this.session.ownerUid === ownerUid) return
        this.activeNoteId = note.id
        this.renderPersonalList()
        this.openPersonalNote(note, ownerUid)
      })
      wrap.appendChild(btn)

      this.listEl!.appendChild(wrap)
    })
  }

  private renderPersonalEmptyState(ownerUid: string): void {
    if (!this.editorColEl) return
    this.setStatus("synced", "Готово")
    this.updateMobileNavSummary("Пустая папка")
    this.editorColEl.innerHTML = ""

    const isOther = Boolean(this.currentUser && ownerUid !== this.currentUser.uid)
    const canEdit = this.canEditTargetFolder(ownerUid)
    if (isOther) {
      this.appendPlayerFolderBanner(ownerUid, canEdit)
    }

    const gate = document.createElement("div")
    gate.className = "hd-notes-gate"

    const h = document.createElement("h2")
    h.textContent = isOther ? "Папка игрока пуста" : "Личная папка пуста"

    const p = document.createElement("p")
    p.textContent = isOther
      ? canEdit
        ? "У этого игрока пока нет личных заметок. Мастер может создать заметку или доску в его папке."
        : "Этот игрок ещё не создавал личных заметок или досок."
      : "Создайте текстовую заметку или доску Excalidraw для схем и расследований."

    gate.append(h, p)

    if (canEdit) {
      const actions = document.createElement("div")
      actions.style.display = "flex"
      actions.style.justifyContent = "center"
      actions.style.gap = "0.6rem"
      actions.style.flexWrap = "wrap"

      const docBtn = document.createElement("button")
      docBtn.type = "button"
      docBtn.className = "hd-notes-btn hd-notes-btn--primary"
      docBtn.textContent = "+ Создать заметку"
      docBtn.addEventListener("click", () => void this.createPersonalItem("doc"))

      const canvasBtn = document.createElement("button")
      canvasBtn.type = "button"
      canvasBtn.className = "hd-notes-btn"
      canvasBtn.textContent = "+ Создать доску Excalidraw"
      canvasBtn.addEventListener("click", () => void this.createPersonalItem("canvas"))

      const sheetBtn = document.createElement("button")
      sheetBtn.type = "button"
      sheetBtn.className = "hd-notes-btn"
      sheetBtn.textContent = "+ Лист «Биография»"
      sheetBtn.addEventListener("click", () => {
        this.ensuredSheetUids.delete(ownerUid)
        void this.ensurePlayerSheet(ownerUid, false, true)
      })

      actions.append(sheetBtn, docBtn, canvasBtn)
      gate.appendChild(actions)
    }

    this.editorColEl.appendChild(gate)
  }

  private appendPlayerFolderBanner(ownerUid: string, canEdit: boolean): void {
    if (!this.editorColEl) return
    const player = this.players.find((p) => p.uid === ownerUid)
    const banner = document.createElement("div")
    banner.className = "hd-notes-readonly-banner"
    const label = player
      ? `${player.displayName}${player.email ? ` (${player.email})` : ""}`
      : ownerUid
    banner.textContent = canEdit
      ? `Режим Мастера (редактирование) — папка игрока: ${label}`
      : `Режим просмотра Мастера (только чтение) — заметки игрока: ${label}`
    this.editorColEl.appendChild(banner)
  }

  private async ensurePlayerSheet(
    targetUid: string,
    skipExistsCheck: boolean,
    reportError: boolean,
  ): Promise<void> {
    if (!this.db || !this.canEditTargetFolder(targetUid)) return
    if (this.ensuredSheetUids.has(targetUid)) return
    this.ensuredSheetUids.add(targetUid)

    try {
      if (!skipExistsCheck) {
        const metaSnap = await get(ref(this.db, `notes/personal/${targetUid}/meta`))
        if (metaSnap.exists()) {
          let found = false
          metaSnap.forEach((childSnap) => {
            const val = childSnap.val() as Partial<PersonalNoteMeta> | null
            if (childSnap.key === CHARACTER_PROFILE_NOTE_ID || val?.kind === "sheet") {
              found = true
              return true
            }
            return false
          })
          if (found) return
        }
      }

      const now = Date.now()
      await set(
        ref(this.db, `notes/personal/${targetUid}/meta/${CHARACTER_PROFILE_NOTE_ID}`),
        {
          title: "Биография",
          kind: "sheet",
          order: -9999,
          createdAt: now,
          updatedAt: now,
        },
      )
    } catch (err) {
      this.ensuredSheetUids.delete(targetUid)
      if (reportError) {
        this.setStatus("error", formatFirebaseError(err))
      }
    }
  }

  private async createPersonalItem(kind: NoteKind): Promise<void> {
    if (!this.db || !this.currentUser) return
    const targetUid = this.viewingUid || this.currentUser.uid
    if (!this.canEditTargetFolder(targetUid)) return
    const metaRoot = ref(this.db, `notes/personal/${targetUid}/meta`)
    const newRef = push(metaRoot)
    const id = newRef.key
    if (!id) return
    const now = Date.now()
    const num = this.personalNotes.filter((n) => n.kind === kind).length + 1
    const orders = this.personalNotes
      .map((n) => n.order)
      .filter((v): v is number => typeof v === "number")
    const nextOrder = orders.length > 0 ? Math.min(...orders) - 1 : 0
    const meta = {
      title: kind === "canvas" ? `Доска #${num}` : `Заметка #${num}`,
      kind,
      order: nextOrder,
      createdAt: now,
      updatedAt: now,
    }
    const prevActive = this.activeNoteId
    this.activeNoteId = id
    try {
      await set(newRef, meta)
      this.setMobileSidebarOpen(false)
    } catch (err) {
      this.activeNoteId = prevActive
      this.setStatus("error", formatFirebaseError(err))
    }
  }

  private async reorderPersonalNotes(
    ownerUid: string,
    fromIndex: number,
    toIndex: number,
  ): Promise<void> {
    if (!this.db || !this.canEditTargetFolder(ownerUid)) return
    if (
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= this.personalNotes.length ||
      toIndex >= this.personalNotes.length ||
      fromIndex === toIndex
    ) {
      return
    }
    const nextList = [...this.personalNotes]
    const [moved] = nextList.splice(fromIndex, 1)
    nextList.splice(toIndex, 0, moved)

    const patch: Record<string, number> = {}
    nextList.forEach((item, idx) => {
      patch[`${item.id}/order`] = idx
    })
    try {
      await update(ref(this.db, `notes/personal/${ownerUid}/meta`), patch)
    } catch (err) {
      this.setStatus("error", formatFirebaseError(err))
    }
  }

  private async renamePersonalNote(
    ownerUid: string,
    noteId: string,
    newTitle: string,
  ): Promise<void> {
    if (!this.db || !this.canEditTargetFolder(ownerUid)) return
    const cleaned = newTitle.trim() || "Без названия"
    try {
      await update(ref(this.db, `notes/personal/${ownerUid}/meta/${noteId}`), {
        title: cleaned,
        updatedAt: Date.now(),
      })
    } catch (err) {
      this.setStatus("error", formatFirebaseError(err))
    }
  }

  private async deletePersonalNote(ownerUid: string, note: PersonalNoteMeta): Promise<void> {
    if (!this.db || !this.canEditTargetFolder(ownerUid)) return
    const ok = window.confirm(`Удалить «${note.title}»? Это действие нельзя отменить.`)
    if (!ok) return

    try {
      await update(ref(this.db, `notes/personal/${ownerUid}`), {
        [`meta/${note.id}`]: null,
        [`docs/${note.id}`]: null,
      })
    } catch (err) {
      this.setStatus("error", formatFirebaseError(err))
      return
    }

    if (this.session.noteId === note.id) {
      this.teardownSession()
    }
    const docPath = `notes/personal/${ownerUid}/docs/${note.id}`
    void deleteCachedDoc(docPath)
    const statKey = docPathToStorageKey(docPath)
    void remove(ref(this.db, `notes/storage/${statKey}`)).catch(() => undefined)
  }

  private renderSupersededNotice(cfg: SessionMountConfig): void {
    if (!this.editorColEl) return
    this.isSupersededState = true
    this.setStatus("error", "Открыто в новой вкладке")
    this.editorColEl.innerHTML = ""

    const gate = document.createElement("div")
    gate.className = "hd-notes-gate"

    const h = document.createElement("h2")
    h.textContent = "Сессия перенесена в другую вкладку"

    const p = document.createElement("p")
    p.textContent =
      "Эта заметка была открыта в новой вкладке или на другом устройстве под вашим аккаунтом. Старая вкладка отключена, чтобы не вызывать конфликты версий и лишний трафик."

    const resumeBtn = document.createElement("button")
    resumeBtn.type = "button"
    resumeBtn.className = "hd-notes-btn hd-notes-btn--primary"
    resumeBtn.textContent = "Вернуть управление сюда"
    resumeBtn.addEventListener("click", () => {
      this.mountSession(cfg)
    })

    gate.append(h, p, resumeBtn)
    this.editorColEl.appendChild(gate)
  }

  private openSharedNote(note: SharedNoteDefinition): void {
    this.activeNoteId = note.id
    this.mountSession({
      noteId: note.id,
      ownerUid: "shared",
      rtdbDocPath: `notes/shared/${note.id}`,
      title: note.title,
      placeholder: note.placeholder,
      kind: note.kind === "canvas" ? "canvas" : "doc",
      editableTitle: false,
      readOnly: false,
      enableAwareness: true,
    })
  }

  private openPersonalNote(note: PersonalNoteMeta, ownerUid: string): void {
    if (!this.currentUser) return
    const readOnly = !this.canEditTargetFolder(ownerUid)
    const isPinnedSheet = note.id === CHARACTER_PROFILE_NOTE_ID || note.kind === "sheet"
    this.activeNoteId = note.id
    this.mountSession({
      noteId: note.id,
      ownerUid,
      rtdbDocPath: `notes/personal/${ownerUid}/docs/${note.id}`,
      title: note.title,
      placeholder: "Ваши личные записи (поддерживаются # заголовки, **жирный**, - списки, [ ] чеклист)...",
      kind: note.kind,
      editableTitle: !readOnly,
      readOnly,
      enableAwareness: true,
      onRename: readOnly ? undefined : (nextTitle) => this.renamePersonalNote(ownerUid, note.id, nextTitle),
      onDelete: readOnly || isPinnedSheet ? undefined : () => this.deletePersonalNote(ownerUid, note),
    })
  }

  private mountSession(cfg: SessionMountConfig): void {
    if (!this.editorColEl || !this.db || !this.currentUser) return

    this.isSupersededState = false
    this.sessionCanEdit = !cfg.readOnly
    this.updateMobileNavSummary(cfg.title)
    this.teardownSession()
    this.editorColEl.innerHTML = ""

    if (this.currentUser && cfg.ownerUid !== "shared" && cfg.ownerUid !== this.currentUser.uid) {
      this.appendPlayerFolderBanner(cfg.ownerUid, !cfg.readOnly)
    }

    const docHeader = document.createElement("div")
    docHeader.className = "hd-notes-doc-header"

    if (cfg.editableTitle) {
      const titleInput = document.createElement("input")
      titleInput.type = "text"
      titleInput.className = "hd-notes-doc-title-input"
      titleInput.value = cfg.title
      titleInput.maxLength = 80
      titleInput.ariaLabel = "Название"
      this.lastSavedTitle = cfg.title
      const commitRename = () => {
        const next = titleInput.value.trim() || "Без названия"
        titleInput.value = next
        if (next !== this.lastSavedTitle) {
          this.lastSavedTitle = next
          void cfg.onRename?.(next)
        }
      }
      titleInput.addEventListener("blur", commitRename)
      titleInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault()
          titleInput.blur()
        }
      })
      this.docTitleInputEl = titleInput
      docHeader.appendChild(titleInput)
    } else {
      this.docTitleInputEl = null
      this.lastSavedTitle = cfg.title
      const heading = document.createElement("h3")
      heading.className = "hd-notes-doc-title"
      heading.textContent = cfg.title
      docHeader.appendChild(heading)
    }

    const docActions = document.createElement("div")
    docActions.className = "hd-notes-doc-actions"

    if (cfg.enableAwareness) {
      const peers = document.createElement("div")
      peers.className = "hd-notes-peers"
      docActions.appendChild(peers)
      this.peersEl = peers
      this.lastPeersSignature = ""
    } else {
      this.peersEl = null
      this.lastPeersSignature = ""
    }

    if (!cfg.readOnly) {
      const viewModeBtn = document.createElement("button")
      viewModeBtn.type = "button"
      viewModeBtn.className = "hd-notes-view-toggle"
      viewModeBtn.addEventListener("click", () => this.setReadingMode(!this.isReadingMode))
      this.viewModeBtnEl = viewModeBtn
      docActions.appendChild(viewModeBtn)
    } else {
      this.viewModeBtnEl = null
    }

    if (cfg.onDelete) {
      const delBtn = document.createElement("button")
      delBtn.type = "button"
      delBtn.className = "hd-notes-btn hd-notes-btn--ghost hd-notes-btn--danger"
      delBtn.textContent = "Удалить"
      delBtn.addEventListener("click", () => {
        void cfg.onDelete?.()
      })
      this.docDeleteBtnEl = delBtn
      docActions.appendChild(delBtn)
    } else {
      this.docDeleteBtnEl = null
    }

    docHeader.appendChild(docActions)
    this.editorColEl.appendChild(docHeader)

    const effectiveReadOnly = this.isEffectiveReadOnly()

    const ydoc = new Y.Doc()
    const provider = new FirebaseYjsProvider({
      db: this.db,
      docPath: cfg.rtdbDocPath,
      ydoc,
      uid: this.currentUser.uid,
      enableAwareness: cfg.enableAwareness,
      onStatusChange: (status, detail) => this.setStatus(status, detail),
      onPeersChange: (peers) => this.renderPeers(peers),
      onSuperseded: () => {
        if (this.destroyed || this.session.provider !== provider) return
        this.teardownSession()
        this.renderSupersededNotice(cfg)
      },
      onError: (err) => this.setStatus("error", formatFirebaseError(err)),
    })

    const awarenessUser = {
      name: formatUserLabel(this.currentUser, this.isMaster, this.nicknames),
      color: pickUserColor(this.currentUser.uid),
      uid: this.currentUser.uid,
    }

    if (cfg.kind === "canvas") {
      if (cfg.enableAwareness) {
        provider.awareness.setLocalStateField("user", awarenessUser)
      }
      const canvasHost = document.createElement("div")
      canvasHost.className = "hd-canvas-host"
      const loadingNote = document.createElement("div")
      loadingNote.className = "hd-notes-gate"
      const loadingP = document.createElement("p")
      loadingP.textContent = "Загрузка доски Excalidraw..."
      loadingNote.appendChild(loadingP)
      canvasHost.appendChild(loadingNote)
      this.editorColEl.appendChild(canvasHost)

      this.session = {
        editor: null,
        board: null,
        sheet: null,
        provider,
        ydoc,
        noteId: cfg.noteId,
        ownerUid: cfg.ownerUid,
        kind: "canvas",
      }
      this.updateViewModeUi()

      void ensureExcalidrawLoaded()
        .then((createBoard) => {
          if (this.destroyed || this.session.ydoc !== ydoc || this.session.provider !== provider) {
            return
          }
          const board = createBoard({
            container: canvasHost,
            ydoc,
            provider,
            readOnly: this.isEffectiveReadOnly(),
            title: cfg.title,
            enableAwareness: cfg.enableAwareness,
            theme: this.notesTheme,
          })
          this.session.board = board
          this.updateViewModeUi()
        })
        .catch(() => {
          if (this.destroyed || this.session.ydoc !== ydoc) return
          canvasHost.innerHTML = ""
          const errGate = document.createElement("div")
          errGate.className = "hd-notes-gate"
          const errP = document.createElement("p")
          errP.style.color = "var(--manor-red)"
          errP.textContent = "Не удалось загрузить модуль Excalidraw."
          errGate.appendChild(errP)
          canvasHost.appendChild(errGate)
        })
      return
    }

    if (cfg.kind === "sheet") {
      if (cfg.enableAwareness) {
        provider.awareness.setLocalStateField("user", awarenessUser)
      }
      const toolbar = document.createElement("div")
      toolbar.className = "hd-notes-toolbar"
      this.toolbarEl = toolbar

      const sheetHost = document.createElement("div")
      sheetHost.className = "hd-sheet-host"
      this.editorColEl.append(toolbar, sheetHost)

      const sheet = new CharacterSheetController({
        container: sheetHost,
        ydoc,
        provider,
        readOnly: effectiveReadOnly,
        createEditor: (blockOpts) =>
          this.createRichEditor({
            element: blockOpts.element,
            ydoc,
            provider,
            field: blockOpts.field,
            placeholder: blockOpts.placeholder,
            readOnly: effectiveReadOnly,
            enableCarets: false,
            awarenessUser,
            onFocus: blockOpts.onFocus,
            onUpdate: blockOpts.onUpdate,
          }),
        onActiveEditorChange: (ed) => {
          this.refreshToolbar(ed || undefined)
        },
      })

      this.session = {
        editor: null,
        board: null,
        sheet,
        provider,
        ydoc,
        noteId: cfg.noteId,
        ownerUid: cfg.ownerUid,
        kind: "sheet",
      }
      this.buildToolbar(cfg.readOnly)
      this.refreshToolbar(sheet.getActiveEditor() || undefined)
      this.updateViewModeUi()
      return
    }

    const toolbar = document.createElement("div")
    toolbar.className = "hd-notes-toolbar"
    this.toolbarEl = toolbar

    const surface = document.createElement("div")
    surface.className = "hd-notes-editor-surface"

    this.editorColEl.append(toolbar, surface)

    const editor = this.createRichEditor({
      element: surface,
      ydoc,
      provider,
      field: "default",
      placeholder: cfg.placeholder,
      readOnly: effectiveReadOnly,
      enableCarets: cfg.enableAwareness,
      awarenessUser,
    })

    this.session = {
      editor,
      board: null,
      sheet: null,
      provider,
      ydoc,
      noteId: cfg.noteId,
      ownerUid: cfg.ownerUid,
      kind: "doc",
    }

    this.buildToolbar(cfg.readOnly)
    this.refreshToolbar(editor)
    this.updateViewModeUi()
  }

  private createRichEditor(opts: {
    element: HTMLElement
    ydoc: Y.Doc
    provider: FirebaseYjsProvider
    field: string
    placeholder: string
    readOnly: boolean
    enableCarets: boolean
    awarenessUser: { name: string; color: string; uid: string }
    onFocus?: (ed: Editor) => void
    onUpdate?: (ed: Editor) => void
  }): Editor {
    const extensions: AnyExtension[] = [
      StarterKit.configure({
        undoRedo: false,
        link: {
          openOnClick: true,
          autolink: true,
        },
      }),
      TextStyle,
      FontSize,
      Color,
      Highlight.configure({ multicolor: true }),
      TaskList,
      TaskItem.configure({ nested: true }),
      DashTaskShortcut,
      ObsidianCallout,
      Image.configure({
        allowBase64: true,
      }),
      Placeholder.configure({
        placeholder: opts.placeholder,
      }),
      Collaboration.configure({
        document: opts.ydoc,
        field: opts.field,
        provider: opts.provider,
        ySyncOptions: {
          onInvalidContent: () => {
            this.setStatus("error", "Обновите страницу (новая версия редактора)")
          },
        },
      }),
    ]

    if (opts.enableCarets) {
      extensions.push(
        CollaborationCaret.configure({
          provider: opts.provider,
          user: opts.awarenessUser,
        }),
      )
    }

    let mentionState: {
      active: boolean
      from: number
      to: number
      items: SiteLinkTarget[]
      selectedIdx: number
    } = { active: false, from: 0, to: 0, items: [], selectedIdx: 0 }

    const mentionPop = document.createElement("div")
    mentionPop.className = "hd-notes-mention-pop"
    const mentionHost = this.appEl || document.body
    mentionHost.appendChild(mentionPop)
    if (!this.mentionPopEl) {
      this.mentionPopEl = mentionPop
    }

    const closeMention = () => {
      mentionState.active = false
      mentionPop.classList.remove("is-open")
      mentionPop.innerHTML = ""
    }

    const pickMentionTarget = (target: SiteLinkTarget) => {
      const { from, to } = mentionState
      closeMention()
      editor
        .chain()
        .focus()
        .deleteRange({ from, to })
        .insertContent([
          {
            type: "text",
            text: target.label,
            marks: [{ type: "link", attrs: { href: target.href } }],
          },
          { type: "text", text: " " },
        ])
        .run()
    }

    const renderMentionList = () => {
      mentionPop.innerHTML = ""
      const head = document.createElement("div")
      head.className = "hd-notes-mention-head"
      head.textContent = "Ссылка на страницу / персонажа (↑↓, Enter)"
      mentionPop.appendChild(head)

      if (mentionState.items.length === 0) {
        const empty = document.createElement("div")
        empty.className = "hd-notes-sitelink-sub"
        empty.style.padding = "0.35rem"
        empty.textContent = "Ничего не найдено"
        mentionPop.appendChild(empty)
        return
      }

      mentionState.items.forEach((item, idx) => {
        const btn = document.createElement("button")
        btn.type = "button"
        btn.className = `hd-notes-sitelink-item${idx === mentionState.selectedIdx ? " is-selected" : ""}`
        const t = document.createElement("span")
        t.className = "hd-notes-sitelink-title"
        t.textContent = item.label
        const s = document.createElement("span")
        s.className = "hd-notes-sitelink-sub"
        s.textContent = item.sublabel
        btn.append(t, s)
        btn.addEventListener("mousedown", (e) => {
          e.preventDefault()
          pickMentionTarget(item)
        })
        mentionPop.appendChild(btn)
      })
    }

    const updateMention = (ed: Editor) => {
      if (this.isEffectiveReadOnly() || !ed.isFocused) {
        closeMention()
        return
      }
      const { selection } = ed.state
      if (!selection.empty) {
        closeMention()
        return
      }
      const { $from } = selection
      const textBefore = $from.parent.textBetween(0, $from.parentOffset, "\n", "\ufffc")
      const match = textBefore.match(/(?:^|[\s(])\[\[([^\[\]\n]{0,40})$/)
      if (!match) {
        closeMention()
        return
      }
      const query = match[1].trim().toLowerCase()
      const from = $from.pos - match[1].length - 2
      const to = $from.pos

      void loadSiteLinkTargets().then((targets) => {
        if (this.destroyed || ed.isDestroyed || this.session.ydoc !== opts.ydoc) return
        const filtered = (
          query ? targets.filter((t) => t.searchText.includes(query)) : targets
        ).slice(0, 8)
        mentionState = {
          active: true,
          from,
          to,
          items: filtered,
          selectedIdx: 0,
        }
        try {
          const coords = ed.view.coordsAtPos($from.pos)
          const left = Math.max(10, Math.min(window.innerWidth - 325, coords.left))
          const top = Math.min(window.innerHeight - 250, coords.bottom + 6)
          mentionPop.style.left = `${left}px`
          mentionPop.style.top = `${top}px`
          mentionPop.classList.add("is-open")
          renderMentionList()
        } catch {
          closeMention()
        }
      })
    }

    const editor = new Editor({
      element: opts.element,
      editable: !opts.readOnly,
      extensions,
      editorProps: {
        handleKeyDown: (_view, event) => {
          if (!mentionState.active) return false
          if (event.key === "Escape") {
            event.preventDefault()
            closeMention()
            return true
          }
          if (event.key === "ArrowDown" && mentionState.items.length > 0) {
            event.preventDefault()
            mentionState.selectedIdx = (mentionState.selectedIdx + 1) % mentionState.items.length
            renderMentionList()
            return true
          }
          if (event.key === "ArrowUp" && mentionState.items.length > 0) {
            event.preventDefault()
            mentionState.selectedIdx =
              (mentionState.selectedIdx - 1 + mentionState.items.length) %
              mentionState.items.length
            renderMentionList()
            return true
          }
          if ((event.key === "Enter" || event.key === "Tab") && mentionState.items.length > 0) {
            event.preventDefault()
            pickMentionTarget(mentionState.items[mentionState.selectedIdx])
            return true
          }
          return false
        },
        handlePaste: (_view, event) => {
          if (this.isEffectiveReadOnly()) return false
          const files = Array.from(event.clipboardData?.files || []).filter((f) =>
            f.type.startsWith("image/"),
          )
          if (files.length === 0) return false
          event.preventDefault()
          void this.insertImageFiles(editor, files)
          return true
        },
        handleDrop: (view, event) => {
          if (this.isEffectiveReadOnly()) return false
          const files = Array.from(event.dataTransfer?.files || []).filter((f) =>
            f.type.startsWith("image/"),
          )
          if (files.length === 0) return false
          event.preventDefault()
          const coords = view.posAtCoords({ left: event.clientX, top: event.clientY })
          if (coords) {
            editor.chain().focus().setTextSelection(coords.pos).run()
          }
          void this.insertImageFiles(editor, files)
          return true
        },
      },
      onFocus: ({ editor: ed }) => {
        opts.onFocus?.(ed)
        this.scheduleRefreshToolbar(ed)
      },
      onSelectionUpdate: ({ editor: ed }) => {
        this.scheduleRefreshToolbar(ed)
        updateMention(ed)
        opts.onUpdate?.(ed)
      },
      onTransaction: ({ editor: ed }) => {
        this.scheduleRefreshToolbar(ed)
        opts.onUpdate?.(ed)
      },
      onBlur: () => {
        window.setTimeout(closeMention, 140)
      },
      onDestroy: () => {
        mentionPop.remove()
      },
    })

    opts.element.addEventListener("click", (e) => {
      const targetEl = e.target as HTMLElement | null
      const anchor = targetEl?.closest("a[href]") as HTMLAnchorElement | null
      if (anchor && !e.altKey) {
        try {
          const url = new URL(anchor.href, window.location.href)
          const basePath = getBasePath()
          if (url.origin === window.location.origin && url.pathname.startsWith(basePath)) {
            e.preventDefault()
            this.setFullscreen(false)
            const spaNav = (window as unknown as { spaNavigate?: (u: URL) => void }).spaNavigate
            if (typeof spaNav === "function") {
              spaNav(url)
            } else {
              window.location.assign(url.href)
            }
            return
          }
        } catch {
          // Ignore malformed href
        }
      }
      if (e.target === opts.element && !this.isEffectiveReadOnly()) {
        editor.commands.focus("end")
      }
    })

    return editor
  }

  private async insertImageFiles(editor: Editor | null, files: File[]): Promise<void> {
    if (!editor || editor.isDestroyed) return
    for (const file of files) {
      if (!file.type.startsWith("image/")) continue
      try {
        this.setStatus("saving")
        const src = await compressImageToDataUrl(file)
        if (!this.destroyed && !editor.isDestroyed) {
          editor.chain().focus().setImage({ src, alt: file.name }).run()
        }
      } catch (err) {
        window.alert(err instanceof Error ? err.message : "Не удалось вставить изображение.")
      }
    }
  }

  private closeToolbarPopovers(): void {
    this.toolbarEl?.querySelectorAll<HTMLElement>(".hd-notes-color-pop.is-open").forEach((el) => {
      el.classList.remove("is-open")
      el.style.position = ""
      el.style.top = ""
      el.style.left = ""
      el.style.right = ""
      el.style.maxWidth = ""
      el.style.maxHeight = ""
      el.style.overflowY = ""
      el.style.zIndex = ""
    })
  }

  private openToolbarPopover(trigger: HTMLElement, pop: HTMLElement): void {
    const wasOpen = pop.classList.contains("is-open")
    this.closeToolbarPopovers()
    if (wasOpen) return

    pop.classList.add("is-open")
    pop.style.position = "fixed"
    pop.style.right = "auto"
    pop.style.maxWidth = "calc(100vw - 16px)"
    pop.style.overflowY = "auto"
    pop.style.zIndex = "9900"

    const triggerRect = trigger.getBoundingClientRect()
    const popRect = pop.getBoundingClientRect()
    const margin = 8
    const spaceBelow = window.innerHeight - triggerRect.bottom - margin
    const spaceAbove = triggerRect.top - margin

    let top = triggerRect.bottom + 6
    let maxH = Math.max(140, Math.min(window.innerHeight * 0.62, spaceBelow))
    if (spaceBelow < 180 && spaceAbove > spaceBelow) {
      maxH = Math.max(140, Math.min(window.innerHeight * 0.62, spaceAbove))
      top = Math.max(margin, triggerRect.top - Math.min(popRect.height, maxH) - 6)
    }

    const maxLeft = Math.max(margin, window.innerWidth - popRect.width - margin)
    const left = Math.min(maxLeft, Math.max(margin, triggerRect.left))

    pop.style.top = `${Math.round(top)}px`
    pop.style.left = `${Math.round(left)}px`
    pop.style.maxHeight = `${Math.round(maxH)}px`
  }

  private buildImageMenu(): HTMLElement {
    const wrap = document.createElement("div")
    wrap.className = "hd-notes-color-wrap"

    const btn = document.createElement("button")
    btn.type = "button"
    btn.className = "hd-notes-tool-btn"
    btn.innerHTML = `${IMAGE_ICON_SVG}<span>Изображение</span>`
    btn.title = "Вставить изображение (или Ctrl+V / перетаскивание)"

    const pop = document.createElement("div")
    pop.className = "hd-notes-color-pop hd-notes-img-pop"

    const fileInput = document.createElement("input")
    fileInput.type = "file"
    fileInput.accept = "image/*"
    fileInput.multiple = true
    fileInput.style.display = "none"
    fileInput.addEventListener("change", () => {
      const files = Array.from(fileInput.files || [])
      fileInput.value = ""
      if (files.length > 0) {
        void this.insertImageFiles(this.getActiveEditor(), files)
      }
    })

    const uploadBtn = document.createElement("button")
    uploadBtn.type = "button"
    uploadBtn.className = "hd-notes-btn hd-notes-btn--sm"
    uploadBtn.textContent = "Загрузить с устройства"
    uploadBtn.addEventListener("click", (e) => {
      e.stopPropagation()
      pop.classList.remove("is-open")
      fileInput.click()
    })

    const urlBtn = document.createElement("button")
    urlBtn.type = "button"
    urlBtn.className = "hd-notes-btn hd-notes-btn--sm"
    urlBtn.textContent = "Вставить по ссылке (URL)"
    urlBtn.addEventListener("click", (e) => {
      e.stopPropagation()
      pop.classList.remove("is-open")
      const editor = this.getActiveEditor()
      if (!editor) return
      const url = window.prompt("URL изображения:", "https://")
      if (!url) return
      const trimmed = url.trim()
      if (!trimmed) return
      if (!isSafeUrl(trimmed, true)) {
        window.alert("Недопустимый протокол ссылки. Используйте http:// или https://.")
        return
      }
      editor.chain().focus().setImage({ src: trimmed }).run()
    })

    pop.append(uploadBtn, urlBtn, fileInput)

    btn.addEventListener("mousedown", (e) => e.preventDefault())
    btn.addEventListener("click", (e) => {
      e.stopPropagation()
      this.openToolbarPopover(btn, pop)
    })

    wrap.append(btn, pop)
    return wrap
  }

  private buildCalloutMenu(): HTMLElement {
    const wrap = document.createElement("div")
    wrap.className = "hd-notes-color-wrap"

    const btn = document.createElement("button")
    btn.type = "button"
    btn.className = "hd-notes-tool-btn"
    btn.innerHTML = `${CALLOUT_ICON_SVG}<span>Выноска</span>`
    btn.title = "Вставить callout как в Obsidian (или наберите > [!note] + пробел)"
    ;(btn as unknown as { __isActive?: () => boolean }).__isActive = () =>
      this.getActiveEditor()?.isActive("callout") ?? false

    const pop = document.createElement("div")
    pop.className = "hd-notes-color-pop hd-notes-callout-pop"

    const renderOptions = () => {
      pop.innerHTML = ""
      const editor = this.getActiveEditor()
      const inCallout = editor?.isActive("callout") ?? false
      const attrs = inCallout && editor
        ? (editor.getAttributes("callout") as { type?: string; fold?: string })
        : {}
      const activeType = inCallout ? String(attrs.type || "note") : ""
      let selectedFold: CalloutFold =
        attrs.fold === "open" || attrs.fold === "closed" ? attrs.fold : ""

      const foldBar = document.createElement("div")
      foldBar.className = "hd-notes-callout-fold-bar"
      const foldChoices: Array<{ value: CalloutFold; label: string; title: string }> = [
        { value: "", label: "Обычная", title: "Без сворачивания ([!type])" },
        { value: "open", label: "+ Открыта", title: "Сворачиваемая, открыта ([!type]+)" },
        { value: "closed", label: "- Свёрнута", title: "Сворачиваемая, свёрнута ([!type]-)" },
      ]

      const updateFoldButtons = () => {
        foldBar.querySelectorAll<HTMLButtonElement>("button").forEach((b) => {
          b.classList.toggle("is-active", (b.dataset.fold || "") === selectedFold)
        })
      }

      for (const ch of foldChoices) {
        const fb = document.createElement("button")
        fb.type = "button"
        fb.className = "hd-notes-callout-fold-chip"
        fb.dataset.fold = ch.value
        fb.textContent = ch.label
        fb.title = ch.title
        fb.addEventListener("mousedown", (e) => e.preventDefault())
        fb.addEventListener("click", (e) => {
          e.stopPropagation()
          selectedFold = ch.value
          updateFoldButtons()
          const targetEditor = this.getActiveEditor()
          if (inCallout && targetEditor) {
            targetEditor.chain().focus().setCallout({ type: activeType, fold: ch.value }).run()
          }
        })
        foldBar.appendChild(fb)
      }
      updateFoldButtons()
      pop.appendChild(foldBar)

      for (const preset of CALLOUT_PRESETS) {
        const item = document.createElement("button")
        item.type = "button"
        item.className = `hd-notes-callout-opt${activeType === preset.type ? " is-active" : ""}`
        item.dataset.callout = preset.type
        item.innerHTML = `${preset.iconSvg}<span>${preset.label}</span><code class="hd-notes-callout-code">[!${preset.type}]</code>`
        item.addEventListener("mousedown", (e) => e.preventDefault())
        item.addEventListener("click", (e) => {
          e.stopPropagation()
          pop.classList.remove("is-open")
          this.getActiveEditor()?.chain().focus().setCallout({ type: preset.type, fold: selectedFold }).run()
        })
        pop.appendChild(item)
      }

      if (inCallout) {
        const sep = document.createElement("div")
        sep.className = "hd-notes-callout-sep"
        const unwrapBtn = document.createElement("button")
        unwrapBtn.type = "button"
        unwrapBtn.className = "hd-notes-callout-opt hd-notes-callout-opt--remove"
        unwrapBtn.textContent = "Убрать выноску"
        unwrapBtn.addEventListener("mousedown", (e) => e.preventDefault())
        unwrapBtn.addEventListener("click", (e) => {
          e.stopPropagation()
          pop.classList.remove("is-open")
          this.getActiveEditor()?.chain().focus().unsetCallout().run()
        })
        pop.append(sep, unwrapBtn)
      }
    }

    btn.addEventListener("mousedown", (e) => e.preventDefault())
    btn.addEventListener("click", (e) => {
      e.stopPropagation()
      const wasOpen = pop.classList.contains("is-open")
      if (!wasOpen) {
        renderOptions()
      }
      this.openToolbarPopover(btn, pop)
    })

    wrap.append(btn, pop)
    return wrap
  }

  private buildSiteLinkMenu(): HTMLElement {
    const wrap = document.createElement("div")
    wrap.className = "hd-notes-color-wrap"

    const btn = document.createElement("button")
    btn.type = "button"
    btn.className = "hd-notes-tool-btn"
    btn.innerHTML = `${CODEX_ICON_SVG}<span>Из справочника</span>`
    btn.title = "Вставить ссылку на статью или NPC из справочника (или наберите [[ в тексте)"

    const pop = document.createElement("div")
    pop.className = "hd-notes-color-pop hd-notes-sitelink-pop"
    pop.addEventListener("click", (e) => e.stopPropagation())

    const input = document.createElement("input")
    input.type = "text"
    input.className = "hd-notes-sitelink-input"
    input.placeholder = "Поиск: крин, npc#, homebrew..."

    const list = document.createElement("div")
    list.className = "hd-notes-sitelink-results"

    const renderResults = (targets: SiteLinkTarget[]) => {
      const q = input.value.trim().toLowerCase()
      const filtered = (q ? targets.filter((t) => t.searchText.includes(q)) : targets).slice(0, 12)
      list.innerHTML = ""
      if (filtered.length === 0) {
        const empty = document.createElement("div")
        empty.className = "hd-notes-sitelink-sub"
        empty.style.padding = "0.35rem"
        empty.textContent = "Ничего не найдено"
        list.appendChild(empty)
        return
      }
      for (const item of filtered) {
        const row = document.createElement("button")
        row.type = "button"
        row.className = "hd-notes-sitelink-item"
        const t = document.createElement("span")
        t.className = "hd-notes-sitelink-title"
        t.textContent = item.label
        const s = document.createElement("span")
        s.className = "hd-notes-sitelink-sub"
        s.textContent = item.sublabel
        row.append(t, s)
        row.addEventListener("click", (e) => {
          e.stopPropagation()
          pop.classList.remove("is-open")
          const editor = this.getActiveEditor()
          if (!editor) return
          const { empty } = editor.state.selection
          if (empty) {
            editor
              .chain()
              .focus()
              .insertContent([
                {
                  type: "text",
                  text: item.label,
                  marks: [{ type: "link", attrs: { href: item.href } }],
                },
                { type: "text", text: " " },
              ])
              .run()
          } else {
            editor.chain().focus().extendMarkRange("link").setLink({ href: item.href }).run()
          }
        })
        list.appendChild(row)
      }
    }

    input.addEventListener("input", () => {
      void loadSiteLinkTargets().then(renderResults)
    })

    pop.append(input, list)

    btn.addEventListener("mousedown", (e) => e.preventDefault())
    btn.addEventListener("click", (e) => {
      e.stopPropagation()
      const wasOpen = pop.classList.contains("is-open")
      this.openToolbarPopover(btn, pop)
      if (!wasOpen) {
        input.value = ""
        void loadSiteLinkTargets().then((targets) => {
          renderResults(targets)
          input.focus()
        })
      }
    })

    wrap.append(btn, pop)
    return wrap
  }

  private buildColorDropdown(opts: {
    label: string
    title: string
    presets: Array<{ label: string; value: string }>
    allowCustomPicker: boolean
    onPick: (val: string) => void
  }): { wrap: HTMLElement; indicator: HTMLElement; pop: HTMLElement } {
    const wrap = document.createElement("div")
    wrap.className = "hd-notes-color-wrap"

    const btn = document.createElement("button")
    btn.type = "button"
    btn.className = "hd-notes-tool-btn"
    btn.title = opts.title
    btn.style.flexDirection = "column"
    btn.style.gap = "1px"

    const txt = document.createElement("span")
    txt.textContent = opts.label
    txt.style.lineHeight = "1"

    const indicator = document.createElement("span")
    indicator.className = "hd-notes-color-indicator"

    btn.append(txt, indicator)

    const pop = document.createElement("div")
    pop.className = "hd-notes-color-pop"

    const grid = document.createElement("div")
    grid.className = "hd-notes-color-grid"

    for (const p of opts.presets) {
      const sw = document.createElement("button")
      sw.type = "button"
      sw.className = "hd-notes-swatch-btn"
      sw.title = p.label
      if (p.value) {
        sw.style.backgroundColor = p.value
      } else {
        sw.textContent = "∅"
      }
      sw.addEventListener("mousedown", (e) => e.preventDefault())
      sw.addEventListener("click", (e) => {
        e.stopPropagation()
        opts.onPick(p.value)
        pop.classList.remove("is-open")
      })
      grid.appendChild(sw)
    }

    pop.appendChild(grid)

    if (opts.allowCustomPicker) {
      const customRow = document.createElement("label")
      customRow.style.display = "flex"
      customRow.style.alignItems = "center"
      customRow.style.justifyContent = "space-between"
      customRow.style.fontSize = "0.76rem"
      customRow.style.gap = "0.4rem"
      customRow.textContent = "Свой цвет:"

      const picker = document.createElement("input")
      picker.type = "color"
      picker.value = "#8f2429"
      picker.style.width = "36px"
      picker.style.height = "22px"
      picker.style.border = "none"
      picker.style.padding = "0"
      picker.style.background = "transparent"
      picker.style.cursor = "pointer"
      picker.addEventListener("input", () => {
        opts.onPick(picker.value)
      })
      customRow.appendChild(picker)
      pop.appendChild(customRow)
    }

    btn.addEventListener("mousedown", (e) => e.preventDefault())
    btn.addEventListener("click", (e) => {
      e.stopPropagation()
      this.openToolbarPopover(btn, pop)
    })

    wrap.append(btn, pop)
    return { wrap, indicator, pop }
  }

  private buildToolbar(readOnly: boolean): void {
    if (!this.toolbarEl) return
    if (this.toolbarDocClickCleanup) {
      this.toolbarDocClickCleanup()
      this.toolbarDocClickCleanup = null
    }

    this.toolbarEl.innerHTML = ""
    this.fontSizeSelectEl = null
    this.textColorIndicatorEl = null
    this.highlightIndicatorEl = null

    if (readOnly) {
      this.toolbarEl.style.display = "none"
      return
    }

    const closeAllPops = () => this.closeToolbarPopovers()
    const onToolbarScroll = () => this.closeToolbarPopovers()
    document.addEventListener("click", closeAllPops)
    this.toolbarEl.addEventListener("scroll", onToolbarScroll, { passive: true })
    this.toolbarDocClickCleanup = () => {
      document.removeEventListener("click", closeAllPops)
      this.toolbarEl?.removeEventListener("scroll", onToolbarScroll)
    }

    const withEditor = (fn: (ed: Editor) => void) => {
      const ed = this.getActiveEditor()
      if (ed && !ed.isDestroyed) {
        fn(ed)
      }
    }

    const addButtons = (
      items: Array<{
        label: string
        iconSvg?: string
        title: string
        isActive?: () => boolean
        run: () => void
      }>,
    ) => {
      for (const item of items) {
        const btn = document.createElement("button")
        btn.type = "button"
        btn.className = "hd-notes-tool-btn"
        if (item.iconSvg) {
          btn.innerHTML = `${item.iconSvg}<span>${item.label}</span>`
        } else {
          btn.textContent = item.label
        }
        btn.title = item.title
        ;(btn as unknown as { __isActive?: () => boolean }).__isActive = item.isActive
        btn.addEventListener("mousedown", (e) => e.preventDefault())
        btn.addEventListener("click", item.run)
        this.toolbarEl!.appendChild(btn)
      }
    }

    const addSep = () => {
      const sep = document.createElement("span")
      sep.className = "hd-notes-tool-sep"
      this.toolbarEl!.appendChild(sep)
    }

    addButtons([
      {
        label: "H1",
        title: "Заголовок 1 (# + пробел)",
        isActive: () => this.getActiveEditor()?.isActive("heading", { level: 1 }) ?? false,
        run: () => withEditor((ed) => ed.chain().focus().toggleHeading({ level: 1 }).run()),
      },
      {
        label: "H2",
        title: "Заголовок 2 (## + пробел)",
        isActive: () => this.getActiveEditor()?.isActive("heading", { level: 2 }) ?? false,
        run: () => withEditor((ed) => ed.chain().focus().toggleHeading({ level: 2 }).run()),
      },
      {
        label: "H3",
        title: "Заголовок 3 (### + пробел)",
        isActive: () => this.getActiveEditor()?.isActive("heading", { level: 3 }) ?? false,
        run: () => withEditor((ed) => ed.chain().focus().toggleHeading({ level: 3 }).run()),
      },
    ])

    addSep()

    const sizeSelect = document.createElement("select")
    sizeSelect.className = "hd-notes-tool-select"
    sizeSelect.title = "Размер выделенного текста"
    for (const opt of FONT_SIZE_OPTIONS) {
      const o = document.createElement("option")
      o.value = opt.value
      o.textContent = opt.label
      sizeSelect.appendChild(o)
    }
    sizeSelect.addEventListener("change", () => {
      const val = sizeSelect.value
      withEditor((ed) => {
        if (!val) {
          ed.chain().focus().unsetFontSize().run()
        } else {
          ed.chain().focus().setFontSize(val).run()
        }
      })
    })
    this.fontSizeSelectEl = sizeSelect
    this.toolbarEl.appendChild(sizeSelect)

    addSep()

    addButtons([
      {
        label: "Ж",
        title: "Жирный (Ctrl+B или **текст**)",
        isActive: () => this.getActiveEditor()?.isActive("bold") ?? false,
        run: () => withEditor((ed) => ed.chain().focus().toggleBold().run()),
      },
      {
        label: "К",
        title: "Курсив (Ctrl+I или *текст*)",
        isActive: () => this.getActiveEditor()?.isActive("italic") ?? false,
        run: () => withEditor((ed) => ed.chain().focus().toggleItalic().run()),
      },
      {
        label: "S",
        title: "Зачёркнутый (~~текст~~)",
        isActive: () => this.getActiveEditor()?.isActive("strike") ?? false,
        run: () => withEditor((ed) => ed.chain().focus().toggleStrike().run()),
      },
    ])

    const textColor = this.buildColorDropdown({
      label: "A",
      title: "Цвет выделенного текста",
      presets: TEXT_COLOR_PRESETS,
      allowCustomPicker: true,
      onPick: (val) => {
        withEditor((ed) => {
          if (!val) {
            ed.chain().focus().unsetColor().run()
          } else {
            ed.chain().focus().setColor(val).run()
          }
        })
      },
    })
    this.textColorIndicatorEl = textColor.indicator
    this.toolbarEl.appendChild(textColor.wrap)

    const highlightColor = this.buildColorDropdown({
      label: "Маркер",
      title: "Выделение цветом фона",
      presets: HIGHLIGHT_COLOR_PRESETS,
      allowCustomPicker: false,
      onPick: (val) => {
        withEditor((ed) => {
          if (!val) {
            ed.chain().focus().unsetHighlight().run()
          } else {
            ed.chain().focus().setHighlight({ color: val }).run()
          }
        })
      },
    })
    this.highlightIndicatorEl = highlightColor.indicator
    this.toolbarEl.appendChild(highlightColor.wrap)

    addSep()

    addButtons([
      {
        label: "• Список",
        title: "Маркированный список (- + пробел)",
        isActive: () => this.getActiveEditor()?.isActive("bulletList") ?? false,
        run: () => withEditor((ed) => ed.chain().focus().toggleBulletList().run()),
      },
      {
        label: "1. Список",
        title: "Нумерованный список (1. + пробел)",
        isActive: () => this.getActiveEditor()?.isActive("orderedList") ?? false,
        run: () => withEditor((ed) => ed.chain().focus().toggleOrderedList().run()),
      },
      {
        label: "☑ Чеклист",
        title: "Чеклист ([ ] + пробел или - [ ] + пробел)",
        isActive: () => this.getActiveEditor()?.isActive("taskList") ?? false,
        run: () => withEditor((ed) => ed.chain().focus().toggleTaskList().run()),
      },
    ])

    addSep()

    addButtons([
      {
        label: "«» Цитата",
        title: "Цитата (> + пробел)",
        isActive: () => this.getActiveEditor()?.isActive("blockquote") ?? false,
        run: () => withEditor((ed) => ed.chain().focus().toggleBlockquote().run()),
      },
    ])

    this.toolbarEl.appendChild(this.buildCalloutMenu())

    addButtons([
      {
        label: "Ссылка",
        iconSvg: LINK_ICON_SVG,
        title: "Добавить или изменить внешнюю ссылку (URL)",
        isActive: () => this.getActiveEditor()?.isActive("link") ?? false,
        run: () => {
          withEditor((ed) => {
            const prev = ed.getAttributes("link").href as string | undefined
            const url = window.prompt("URL ссылки (пусто — удалить):", prev || "https://")
            if (url === null) return
            const trimmed = url.trim()
            if (!trimmed) {
              ed.chain().focus().unsetLink().run()
              return
            }
            if (!isSafeUrl(trimmed, false)) {
              window.alert("Недопустимый протокол ссылки. Используйте http://, https:// или mailto:.")
              return
            }
            ed.chain().focus().extendMarkRange("link").setLink({ href: trimmed }).run()
          })
        },
      },
    ])

    this.toolbarEl.appendChild(this.buildSiteLinkMenu())
    this.toolbarEl.appendChild(this.buildImageMenu())

    addSep()

    addButtons([
      {
        label: "↶",
        title: "Отменить (Ctrl+Z)",
        run: () => withEditor((ed) => ed.chain().focus().undo().run()),
      },
      {
        label: "↷",
        title: "Повторить (Ctrl+Y)",
        run: () => withEditor((ed) => ed.chain().focus().redo().run()),
      },
    ])
  }

  private scheduleRefreshToolbar(editor?: Editor): void {
    this.pendingToolbarEditor = editor
    if (this.toolbarRafId !== null) return
    this.toolbarRafId = window.requestAnimationFrame(() => {
      this.toolbarRafId = null
      if (this.destroyed) return
      const ed = this.pendingToolbarEditor
      this.pendingToolbarEditor = undefined
      this.refreshToolbar(ed)
    })
  }

  private refreshToolbar(editor?: Editor): void {
    if (!this.toolbarEl) return
    const target = editor ?? this.getActiveEditor() ?? undefined
    const buttons = this.toolbarEl.querySelectorAll<HTMLButtonElement>(".hd-notes-tool-btn")
    buttons.forEach((btn) => {
      const check = (btn as unknown as { __isActive?: () => boolean }).__isActive
      if (check) {
        btn.classList.toggle("is-active", check())
      }
    })

    if (!target) return
    const textAttrs = target.getAttributes("textStyle") as {
      fontSize?: string
      color?: string
    }
    if (this.fontSizeSelectEl) {
      const fs = textAttrs.fontSize || ""
      this.fontSizeSelectEl.value = FONT_SIZE_OPTIONS.some((o) => o.value === fs) ? fs : ""
    }
    if (this.textColorIndicatorEl) {
      this.textColorIndicatorEl.style.backgroundColor = textAttrs.color || "currentColor"
    }
    if (this.highlightIndicatorEl) {
      const hl = target.getAttributes("highlight") as { color?: string }
      this.highlightIndicatorEl.style.backgroundColor = hl.color || "transparent"
    }
  }

  private setStatus(status: SyncStatus, detail?: string): void {
    if (!this.statusEl || !this.statusTextEl) return
    const labels: Record<SyncStatus, string> = {
      connecting: "Подключение...",
      synced: "Сохранено",
      saving: "Сохранение...",
      error: detail || "Ошибка сети",
    }
    const text = detail && status === "error" ? detail : labels[status]
    const statusKey = `${status}:${text}`
    if (this.lastStatusKey === statusKey) return
    this.lastStatusKey = statusKey

    this.statusEl.dataset.status = status
    this.statusEl.title = text
    this.statusTextEl.textContent = text
  }

  private renderPeers(peers: PeerPresence[]): void {
    if (!this.peersEl) return
    const localClientId = this.session.ydoc?.clientID
    const seen = new Set<string>()
    const visible: PeerPresence[] = []

    for (const p of peers) {
      if (localClientId !== undefined && p.clientId === localClientId) continue
      if (p.uid && this.currentUser && p.uid === this.currentUser.uid) continue
      const key = p.uid || String(p.clientId)
      if (seen.has(key)) continue
      seen.add(key)
      visible.push(p)
    }

    const signature = visible.map((p) => `${p.uid || p.clientId}:${p.name}:${p.color}`).join("|")
    if (signature === this.lastPeersSignature) return
    this.lastPeersSignature = signature

    this.peersEl.innerHTML = ""
    for (const p of visible) {
      const pill = document.createElement("span")
      pill.className = "hd-notes-peer-pill"
      pill.title = "Сейчас редактирует эту заметку"

      const dot = document.createElement("span")
      dot.className = "hd-notes-peer-dot"
      dot.style.backgroundColor = p.color

      const label = document.createElement("span")
      label.textContent = p.name

      pill.append(dot, label)
      this.peersEl.appendChild(pill)
    }
  }

  private teardownNicknamesSub(): void {
    if (this.nicknamesUnsub) {
      this.nicknamesUnsub()
      this.nicknamesUnsub = null
    }
  }

  private teardownPlayersSub(): void {
    if (this.playersUnsub) {
      this.playersUnsub()
      this.playersUnsub = null
    }
  }

  private teardownPersonalMeta(): void {
    if (this.dragCleanup) {
      this.dragCleanup()
      this.dragCleanup = null
    }
    if (this.personalMetaUnsub) {
      this.personalMetaUnsub()
      this.personalMetaUnsub = null
    }
  }

  private teardownSession(): void {
    if (this.toolbarRafId !== null) {
      window.cancelAnimationFrame(this.toolbarRafId)
      this.toolbarRafId = null
    }
    this.pendingToolbarEditor = undefined
    if (this.mentionPopEl) {
      this.mentionPopEl.remove()
      this.mentionPopEl = null
    }
    if (this.toolbarDocClickCleanup) {
      this.toolbarDocClickCleanup()
      this.toolbarDocClickCleanup = null
    }
    if (this.session.board) {
      this.session.board.destroy()
      this.session.board = null
    }
    if (this.session.sheet) {
      this.session.sheet.destroy()
      this.session.sheet = null
    }
    if (this.session.editor) {
      this.session.editor.destroy()
      this.session.editor = null
    }
    if (this.session.provider) {
      this.session.provider.destroy()
      this.session.provider = null
    }
    if (this.session.ydoc) {
      this.session.ydoc.destroy()
      this.session.ydoc = null
    }
    this.session.noteId = null
    this.session.ownerUid = null
    this.session.kind = null
    this.lastPeersSignature = ""
    if (this.peersEl) {
      this.peersEl.innerHTML = ""
      this.peersEl = null
    }
    this.viewModeBtnEl = null
    this.docTitleInputEl = null
    this.docDeleteBtnEl = null
    this.toolbarEl = null
    if (this.appEl) {
      delete this.appEl.dataset.viewMode
    }
  }

  public destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    if (this.dragCleanup) {
      this.dragCleanup()
      this.dragCleanup = null
    }
    if (this.resizeCleanup) {
      this.resizeCleanup()
      this.resizeCleanup = null
    }
    if (this.hashChangeCleanup) {
      this.hashChangeCleanup()
      this.hashChangeCleanup = null
    }
    if (this.authUnsub) {
      this.authUnsub()
      this.authUnsub = null
    }
    this.closeNicknamesModal()
    this.closeStorageModal()
    this.teardownNicknamesSub()
    this.teardownPlayersSub()
    this.teardownPersonalMeta()
    this.teardownSession()
  }
}

let activeController: CollabNotesController | null = null

export function mountCollabNotes(): () => void {
  if (activeController) {
    activeController.destroy()
    activeController = null
  }

  const article = document.querySelector<HTMLElement>("article.collab-notes-page")
  if (!article) return () => undefined

  let root = article.querySelector<HTMLElement>("[data-collab-notes]")
  if (!root) {
    root = document.createElement("div")
    root.dataset.collabNotes = "true"
    root.dataset.mode = article.classList.contains("collab-notes-shared") ? "shared" : "personal"
    article.appendChild(root)
  }

  activeController = new CollabNotesController(root)
  return () => {
    if (activeController) {
      activeController.destroy()
      activeController = null
    }
  }
}

;(window as unknown as { __hdCollabNotesMount?: () => () => void }).__hdCollabNotesMount =
  mountCollabNotes
