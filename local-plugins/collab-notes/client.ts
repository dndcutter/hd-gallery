import "./styles.css"

import {
  Auth,
  GoogleAuthProvider,
  User,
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

import { isFirebaseConfigured } from "./firebase-config"
import {
  SHARED_NOTES,
  SPARK_STORAGE_LIMIT_BYTES,
  SPARK_TRAFFIC_LIMIT_BYTES,
  SharedNoteDefinition,
  docPathToStorageKey,
  emailToRtdbKey,
  getCurrentTrafficMonthKey,
} from "./notes-config"
import { FirebaseYjsProvider, PeerPresence, SyncStatus } from "./firebase-yjs"
import { deleteCachedDoc } from "./doc-cache"
import { CharacterSheetController } from "./character-sheet"
import { exportMasterBackupZip, exportPersonalBackupZip } from "./backup-export"
import { ObsidianCallout } from "./callout-extension"
import {
  BACKUP_ICON_SVG,
  BOOK_ICON_SVG,
  CHEVRON_DOWN_SVG,
  DAY_ICON_SVG,
  FULLSCREEN_ENTER_SVG,
  FULLSCREEN_EXIT_SVG,
  MENU_ICON_SVG,
  NIGHT_ICON_SVG,
  PENCIL_ICON_SVG,
  STORAGE_ICON_SVG,
} from "./icons"
import { createSiteMentionController, SiteMentionController } from "./mentions"
import { openNicknamesModal, openStorageModal } from "./modals"
import { renderPersonalNotesList, renderSharedNotesList } from "./sidebar"
import { buildNotesToolbar, closeToolbarPopovers, refreshNotesToolbar } from "./toolbar"
import {
  ActiveSession,
  CHARACTER_PROFILE_NOTE_ID,
  NoteKind,
  NotesMode,
  NotesTheme,
  PersonalNoteMeta,
  PlayerProfile,
  SessionMountConfig,
  StorageSummary,
} from "./types"
import {
  STORAGE_CACHE_TTL_MS,
  STORAGE_MANUAL_COOLDOWN_MS,
  compressImageToDataUrl,
  ensureExcalidrawLoaded,
  formatBytesRu,
  formatFirebaseError,
  getBasePath,
  getDisplayName,
  getFirebaseServices,
  isPermissionDeniedError,
  loadCachedStorageSummary,
  loadFullscreenFlag,
  loadNotesTheme,
  loadReadingModeFlag,
  pickUserColor,
  saveCachedStorageSummary,
  saveFullscreenFlag,
  saveNotesTheme,
  saveReadingModeFlag,
  formatUserLabel,
} from "./utils"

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
          chain()
            .deleteRange(range)
            .toggleTaskList()
            .updateAttributes("taskItem", { checked })
            .run()
        },
      }),
    ]
  },
})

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
  private mentionControllers = new Set<SiteMentionController>()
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
      closeToolbarPopovers(this.toolbarEl)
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
          this.viewModeBtnEl.title =
            "Режим чтения (защита от случайных правок). Нажмите, чтобы редактировать"
        } else {
          this.viewModeBtnEl.innerHTML = `${BOOK_ICON_SVG}<span>Чтение</span>`
          this.viewModeBtnEl.title = "Режим редактирования. Нажмите, чтобы перейти в режим чтения"
        }
      }
    }
    if (this.toolbarEl) {
      if (effectiveReadOnly) {
        closeToolbarPopovers(this.toolbarEl)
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
    if (this.session.editor && this.session.editor.isEditable !== !effectiveReadOnly) {
      this.session.editor.setEditable(!effectiveReadOnly)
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
        nextMode === "shared" ? "#mode=shared" : window.location.pathname + window.location.search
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
    heading.textContent = this.mode === "shared" ? "Общие заметки партии" : "Личная папка заметок"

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
    mobileNavTitle.addEventListener("click", () =>
      this.setMobileSidebarOpen(!this.mobileSidebarOpen),
    )
    this.mobileNavTitleEl = mobileNavTitle

    mobileNav.append(mobileNavBtn, mobileNavTitle)

    const sidebar = document.createElement("aside")
    sidebar.className = "hd-notes-sidebar"
    this.sidebarEl = sidebar

    if (this.isMaster && this.currentUser) {
      sidebar.appendChild(this.buildDmPanel())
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

  private buildDmPanel(): HTMLElement {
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
    storageBtn.addEventListener("click", () => this.openStorageModalDialog())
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
    nicksBtn.addEventListener("click", () => this.openNicknamesModalDialog())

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
          backupBtn.title = "Скачать ZIP-архив со всеми заметками в Markdown (.md) и досками"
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

    return dmPanel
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
    if (this.canEditTargetFolder(targetUid)) {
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

    const matching = this.players.find((p) => emailToRtdbKey(p.email) === key)
    if (matching && cleaned) {
      await update(ref(this.db, `notes/players/${matching.uid}`), {
        displayName: cleaned,
      })
    }
  }

  private openNicknamesModalDialog(): void {
    if (!this.isMaster || !this.appEl) return
    this.closeNicknamesModal()
    this.nicknameModalEl = openNicknamesModal({
      appEl: this.appEl,
      players: this.players,
      nicknames: this.nicknames,
      onSaveNickname: (email, nickname) => this.savePlayerNickname(email, nickname),
      onClose: () => this.closeNicknamesModal(),
    })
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

  private openStorageModalDialog(): void {
    if (!this.isMaster || !this.appEl) return
    this.closeStorageModal()
    this.storageModalEl = openStorageModal({
      appEl: this.appEl,
      getSummary: () => this.storageSummary,
      refreshSummary: (force) => this.refreshStorageSummary(force),
      isStillActive: (overlay) => !this.destroyed && this.storageModalEl === overlay,
      onClose: () => this.closeStorageModal(),
    })
  }

  private readHashNoteId(): string | null {
    const m = window.location.hash.match(/note=([^&]+)/)
    return m ? decodeURIComponent(m[1]) : null
  }

  private renderSharedList(selectedId: string | null): void {
    if (!this.listEl) return
    renderSharedNotesList({
      listEl: this.listEl,
      selectedId,
      onSelect: (note) => {
        this.setMobileSidebarOpen(false)
        if (this.activeNoteId === note.id) return
        window.history.replaceState(null, "", `#note=${encodeURIComponent(note.id)}`)
        this.renderSharedList(note.id)
        this.openSharedNote(note)
      },
    })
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

        const hasSheet = items.some((n) => n.id === CHARACTER_PROFILE_NOTE_ID || n.kind === "sheet")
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
    this.dragCleanup?.()
    const ownerUid = this.viewingUid || this.currentUser?.uid || ""
    this.dragCleanup = renderPersonalNotesList({
      listEl: this.listEl,
      notes: this.personalNotes,
      activeNoteId: this.activeNoteId,
      isViewingOtherPlayer: this.isViewingOtherPlayer(),
      canReorder: this.canEditTargetFolder(ownerUid),
      onSelect: (note) => {
        this.setMobileSidebarOpen(false)
        if (this.activeNoteId === note.id && this.session.ownerUid === ownerUid) return
        this.activeNoteId = note.id
        this.renderPersonalList()
        this.openPersonalNote(note, ownerUid)
      },
      onReorder: (fromIndex, toIndex) => {
        void this.reorderPersonalNotes(ownerUid, fromIndex, toIndex)
      },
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
      await set(ref(this.db, `notes/personal/${targetUid}/meta/${CHARACTER_PROFILE_NOTE_ID}`), {
        title: "Биография",
        kind: "sheet",
        order: -9999,
        createdAt: now,
        updatedAt: now,
      })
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
      placeholder:
        "Ваши личные записи (поддерживаются # заголовки, **жирный**, - списки, [ ] чеклист)...",
      kind: note.kind,
      editableTitle: !readOnly,
      readOnly,
      enableAwareness: true,
      onRename: readOnly
        ? undefined
        : (nextTitle) => this.renamePersonalNote(ownerUid, note.id, nextTitle),
      onDelete:
        readOnly || isPinnedSheet ? undefined : () => this.deletePersonalNote(ownerUid, note),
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
          this.scheduleRefreshToolbar(ed || undefined)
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
      this.mountToolbar(cfg.readOnly)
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

    this.mountToolbar(cfg.readOnly)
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

    const mentions = createSiteMentionController({
      hostEl: this.appEl || document.body,
      isReadOnly: () => this.isEffectiveReadOnly(),
      isActive: () => !this.destroyed && this.session.ydoc === opts.ydoc,
    })
    this.mentionControllers.add(mentions)

    const editor = new Editor({
      element: opts.element,
      editable: !opts.readOnly,
      extensions,
      editorProps: {
        handleKeyDown: (_view, event) => mentions.handleKeyDown(event),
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
        mentions.update(ed)
        opts.onUpdate?.(ed)
      },
      onTransaction: ({ editor: ed }) => {
        this.scheduleRefreshToolbar(ed)
        opts.onUpdate?.(ed)
      },
      onBlur: () => {
        mentions.scheduleClose()
      },
      onDestroy: () => {
        this.mentionControllers.delete(mentions)
        mentions.destroy()
      },
    })
    mentions.bindEditor(editor)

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

  private mountToolbar(readOnly: boolean): void {
    if (!this.toolbarEl) return
    this.toolbarDocClickCleanup?.()
    this.toolbarDocClickCleanup = null

    const refs = buildNotesToolbar({
      toolbarEl: this.toolbarEl,
      readOnly,
      getActiveEditor: () => this.getActiveEditor(),
      onInsertFiles: (ed, files) => {
        void this.insertImageFiles(ed, files)
      },
    })
    this.fontSizeSelectEl = refs.fontSizeSelectEl
    this.textColorIndicatorEl = refs.textColorIndicatorEl
    this.highlightIndicatorEl = refs.highlightIndicatorEl
    this.toolbarDocClickCleanup = refs.cleanup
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
    refreshNotesToolbar({
      toolbarEl: this.toolbarEl,
      targetEditor: editor ?? this.getActiveEditor() ?? undefined,
      fontSizeSelectEl: this.fontSizeSelectEl,
      textColorIndicatorEl: this.textColorIndicatorEl,
      highlightIndicatorEl: this.highlightIndicatorEl,
    })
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
    this.mentionControllers.forEach((ctrl) => ctrl.destroy())
    this.mentionControllers.clear()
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
    this.fontSizeSelectEl = null
    this.textColorIndicatorEl = null
    this.highlightIndicatorEl = null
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
