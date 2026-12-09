import React from "react"
import { createRoot, Root } from "react-dom/client"
import type * as Y from "yjs"
import { CaptureUpdateAction, Excalidraw, THEME, reconcileElements } from "@excalidraw/excalidraw"
import type { RemoteExcalidrawElement } from "@excalidraw/excalidraw/data/reconcile"
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types"
import type {
  AppState,
  BinaryFileData,
  BinaryFiles,
  Collaborator,
  ExcalidrawImperativeAPI,
  SocketId,
} from "@excalidraw/excalidraw/types"

import type { FirebaseYjsProvider } from "./firebase-yjs"

const LOCAL_PUSH_THROTTLE_MS = 160
const EXCALIDRAW_COMPRESS_THRESHOLD_CHARS = 350_000
const EXCALIDRAW_MAX_FILE_DATAURL_CHARS = 1_500_000

async function compressExcalidrawImage(fileData: BinaryFileData): Promise<BinaryFileData | null> {
  if (typeof fileData.dataURL !== "string") return null
  return new Promise((resolve) => {
    const img = new window.Image()
    img.onload = () => {
      try {
        const encode = (
          maxDim: number,
          quality: number,
          mime: "image/webp" | "image/jpeg",
        ): string => {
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
          if (!ctx) throw new Error("Canvas 2D context unavailable")
          ctx.drawImage(img, 0, 0, w, h)
          return canvas.toDataURL(mime, quality)
        }

        let mime: "image/webp" | "image/jpeg" = "image/webp"
        let nextUrl = encode(1600, 0.8, mime)
        if (!nextUrl.startsWith("data:image/webp")) {
          mime = "image/jpeg"
          nextUrl = encode(1600, 0.8, mime)
        }
        if (nextUrl.length > EXCALIDRAW_MAX_FILE_DATAURL_CHARS) {
          nextUrl = encode(1100, 0.7, mime)
        }
        if (nextUrl.length > EXCALIDRAW_MAX_FILE_DATAURL_CHARS) {
          resolve(null)
          return
        }
        const cloned = JSON.parse(JSON.stringify(fileData)) as BinaryFileData
        cloned.dataURL = nextUrl as BinaryFileData["dataURL"]
        cloned.mimeType = mime as BinaryFileData["mimeType"]
        resolve(cloned)
      } catch {
        resolve(null)
      }
    }
    img.onerror = () => resolve(null)
    img.src = fileData.dataURL
  })
}

export interface ExcalidrawBoardOptions {
  container: HTMLElement
  ydoc: Y.Doc
  provider: FirebaseYjsProvider
  readOnly: boolean
  title: string
  enableAwareness: boolean
  theme?: "light" | "dark"
}

function resolveThemeValue(mode?: "light" | "dark"): (typeof THEME)[keyof typeof THEME] {
  if (mode === "dark") return THEME.DARK
  if (mode === "light") return THEME.LIGHT
  return document.documentElement.getAttribute("saved-theme") === "dark" ? THEME.DARK : THEME.LIGHT
}

function elementSignature(el: OrderedExcalidrawElement): string {
  return `${el.version}:${el.versionNonce}:${el.index ?? ""}:${el.isDeleted ? 1 : 0}`
}

function compareFractionalIndex(a: OrderedExcalidrawElement, b: OrderedExcalidrawElement): number {
  const ia = a.index ?? ""
  const ib = b.index ?? ""
  if (ia < ib) return -1
  if (ia > ib) return 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

export class ExcalidrawBoardController {
  private readonly container: HTMLElement
  private readonly ydoc: Y.Doc
  private readonly provider: FirebaseYjsProvider
  private readOnly: boolean
  private readonly title: string
  private readonly enableAwareness: boolean

  private readonly yElements: Y.Map<OrderedExcalidrawElement>
  private readonly yFiles: Y.Map<BinaryFileData>
  private readonly lastSyncedSigs = new Map<string, string>()

  private reactRoot: Root | null = null
  private api: ExcalidrawImperativeAPI | null = null
  private currentTheme: (typeof THEME)[keyof typeof THEME]
  private renderFn: ((theme: (typeof THEME)[keyof typeof THEME]) => void) | null = null
  private isApplyingRemote = false
  private pointerThrottleTimer: number | null = null
  private pushThrottleTimer: number | null = null
  private pendingLocalPush: {
    elements: readonly OrderedExcalidrawElement[]
    files: BinaryFiles
  } | null = null
  private fileCompressionInFlight = new Set<string>()
  private pruneFilesTimer: number | null = null
  private pendingPointer: {
    x: number
    y: number
    button: "up" | "down"
    tool: "pointer" | "laser"
  } | null = null
  private lastSelectedKey = ""
  private resizeObserver: ResizeObserver | null = null
  private cleanups: Array<() => void> = []
  private destroyed = false

  constructor(opts: ExcalidrawBoardOptions) {
    this.container = opts.container
    this.ydoc = opts.ydoc
    this.provider = opts.provider
    this.readOnly = opts.readOnly
    this.title = opts.title
    this.enableAwareness = opts.enableAwareness
    this.currentTheme = resolveThemeValue(opts.theme)

    const staticUrl = String(
      (window as unknown as { quartzStaticUrl?: string }).quartzStaticUrl || "/static/",
    ).replace(/\/?$/, "/")
    ;(window as unknown as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH =
      `${staticUrl}excalidraw/`

    this.yElements = this.ydoc.getMap<OrderedExcalidrawElement>("excalidrawElements")
    this.yFiles = this.ydoc.getMap<BinaryFileData>("excalidrawFiles")

    this.bindYjs()
    this.mountReact()
  }

  private bindYjs(): void {
    const onElementsChange = (event: Y.YMapEvent<OrderedExcalidrawElement>) => {
      if (this.destroyed || event.transaction.origin === "local-excalidraw") return
      this.applyRemoteElements()
    }
    const onFilesChange = (event: Y.YMapEvent<BinaryFileData>) => {
      if (this.destroyed || event.transaction.origin === "local-excalidraw") return
      this.applyRemoteFiles()
    }

    this.yElements.observe(onElementsChange)
    this.yFiles.observe(onFilesChange)
    this.cleanups.push(() => {
      this.yElements.unobserve(onElementsChange)
      this.yFiles.unobserve(onFilesChange)
    })

    if (this.enableAwareness) {
      const onAwareness = () => {
        if (!this.destroyed) this.syncCollaborators()
      }
      this.provider.awareness.on("update", onAwareness)
      this.cleanups.push(() => this.provider.awareness.off("update", onAwareness))
    }
  }

  private mountReact(): void {
    this.container.innerHTML = ""
    const host = document.createElement("div")
    host.className = "hd-excalidraw-host"
    this.container.appendChild(host)

    const root = createRoot(host)
    this.reactRoot = root

    const renderExcalidraw = (theme: (typeof THEME)[keyof typeof THEME]) => {
      if (this.destroyed) return
      root.render(
        React.createElement(Excalidraw, {
          langCode: "ru-RU",
          name: this.title,
          theme,
          viewModeEnabled: this.readOnly,
          isCollaborating: this.enableAwareness,
          UIOptions: {
            canvasActions: {
              loadScene: !this.readOnly,
              clearCanvas: !this.readOnly,
              changeViewBackgroundColor: !this.readOnly,
              toggleTheme: false,
            },
          },
          excalidrawAPI: (api: ExcalidrawImperativeAPI) => {
            if (this.destroyed) return
            this.api = api
            this.applyRemoteFiles()
            this.applyRemoteElements()
            if (this.enableAwareness) {
              this.syncCollaborators()
            }
            window.requestAnimationFrame(() => {
              if (!this.destroyed) {
                api.refresh()
              }
            })
          },
          onChange: (
            elements: readonly OrderedExcalidrawElement[],
            appState: AppState,
            files: BinaryFiles,
          ) => {
            if (this.destroyed || this.readOnly || this.isApplyingRemote) return
            this.scheduleLocalPush(elements, files)
            if (this.enableAwareness) {
              const selected = appState.selectedElementIds || {}
              const selectedKey = Object.keys(selected)
                .filter((id) => selected[id])
                .sort()
                .join(",")
              if (selectedKey !== this.lastSelectedKey) {
                this.lastSelectedKey = selectedKey
                this.provider.awareness.setLocalStateField("selectedElementIds", selected)
              }
            }
          },
          onPointerUpdate:
            this.enableAwareness && !this.readOnly
              ? (payload) => {
                  this.pendingPointer = {
                    x: payload.pointer.x,
                    y: payload.pointer.y,
                    button: payload.button,
                    tool: payload.pointer.tool === "laser" ? "laser" : "pointer",
                  }
                  if (this.pointerThrottleTimer === null) {
                    this.pointerThrottleTimer = window.setTimeout(() => {
                      this.pointerThrottleTimer = null
                      if (!this.destroyed && this.pendingPointer) {
                        this.provider.awareness.setLocalStateField(
                          "excalidrawPointer",
                          this.pendingPointer,
                        )
                      }
                    }, 90)
                  }
                }
              : undefined,
        }),
      )
    }

    this.renderFn = renderExcalidraw
    renderExcalidraw(this.currentTheme)

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        if (!this.destroyed && this.api) {
          this.api.refresh()
        }
      })
      this.resizeObserver.observe(host)
    }
  }

  public setTheme(mode: "light" | "dark"): void {
    const next = resolveThemeValue(mode)
    this.currentTheme = next
    if (this.renderFn && !this.destroyed) {
      this.renderFn(next)
    }
  }

  public setReadOnly(next: boolean): void {
    if (this.readOnly === next) return
    this.readOnly = next
    if (this.renderFn && !this.destroyed) {
      this.renderFn(this.currentTheme)
    }
    if (this.api && !this.destroyed) {
      this.api.updateScene({
        appState: { viewModeEnabled: next },
        captureUpdate: CaptureUpdateAction.NEVER,
      })
    }
  }

  private scheduleLocalPush(
    elements: readonly OrderedExcalidrawElement[],
    files: BinaryFiles,
  ): void {
    this.pendingLocalPush = { elements, files }
    if (this.pushThrottleTimer !== null) return
    this.pushThrottleTimer = window.setTimeout(() => {
      this.pushThrottleTimer = null
      this.flushLocalChanges()
    }, LOCAL_PUSH_THROTTLE_MS)
  }

  private flushLocalChanges(): void {
    if (this.pushThrottleTimer !== null) {
      window.clearTimeout(this.pushThrottleTimer)
      this.pushThrottleTimer = null
    }
    const pending = this.pendingLocalPush
    this.pendingLocalPush = null
    if (!pending) return
    this.pushLocalChanges(pending.elements, pending.files)
  }

  private pushLocalChanges(
    elements: readonly OrderedExcalidrawElement[],
    files: BinaryFiles,
  ): void {
    const changedElements: OrderedExcalidrawElement[] = []
    for (const el of elements) {
      const sig = elementSignature(el)
      if (this.lastSyncedSigs.get(el.id) !== sig) {
        changedElements.push(el)
      }
    }

    const newFiles: BinaryFileData[] = []
    if (files) {
      for (const [fileId, fileData] of Object.entries(files)) {
        if (!fileData || this.yFiles.has(fileId)) continue
        const dataUrl = typeof fileData.dataURL === "string" ? fileData.dataURL : ""
        if (
          dataUrl.length > EXCALIDRAW_COMPRESS_THRESHOLD_CHARS &&
          /^data:image\/(png|jpeg|jpg|webp);base64,/i.test(dataUrl)
        ) {
          if (!this.fileCompressionInFlight.has(fileId)) {
            this.fileCompressionInFlight.add(fileId)
            void compressExcalidrawImage(fileData)
              .then((compressed) => {
                if (this.destroyed || this.readOnly || this.yFiles.has(fileId)) return
                if (!compressed) {
                  console.warn(
                    `[Excalidraw] Skipping oversized image ${fileId} (> ${EXCALIDRAW_MAX_FILE_DATAURL_CHARS} chars)`,
                  )
                  return
                }
                this.ydoc.transact(() => {
                  this.yFiles.set(fileId, compressed)
                }, "local-excalidraw")
              })
              .finally(() => {
                this.fileCompressionInFlight.delete(fileId)
              })
          }
          continue
        }
        if (dataUrl.length > EXCALIDRAW_MAX_FILE_DATAURL_CHARS) {
          console.warn(
            `[Excalidraw] Skipping oversized asset ${fileId} (${dataUrl.length} chars > limit)`,
          )
          continue
        }
        newFiles.push(fileData)
      }
    }

    if (changedElements.length === 0 && newFiles.length === 0) return

    this.ydoc.transact(() => {
      for (const el of changedElements) {
        const cloned = JSON.parse(JSON.stringify(el)) as OrderedExcalidrawElement
        this.lastSyncedSigs.set(el.id, elementSignature(cloned))
        this.yElements.set(el.id, cloned)
      }
      for (const f of newFiles) {
        this.yFiles.set(f.id, JSON.parse(JSON.stringify(f)) as BinaryFileData)
      }
    }, "local-excalidraw")

    if (changedElements.some((el) => el.type === "image" && el.isDeleted)) {
      this.scheduleUnusedFilesPrune()
    }
  }

  private scheduleUnusedFilesPrune(): void {
    if (this.pruneFilesTimer !== null) {
      window.clearTimeout(this.pruneFilesTimer)
    }
    this.pruneFilesTimer = window.setTimeout(() => {
      this.pruneFilesTimer = null
      this.pruneUnusedFiles()
    }, 2500)
  }

  private pruneUnusedFiles(): void {
    if (this.readOnly || this.yFiles.size === 0) return
    const activeFileIds = new Set<string>()
    const deletedFileIds = new Set<string>()

    this.yElements.forEach((el) => {
      if (el && el.type === "image" && "fileId" in el && typeof el.fileId === "string") {
        if (el.isDeleted) {
          deletedFileIds.add(el.fileId)
        } else {
          activeFileIds.add(el.fileId)
        }
      }
    })

    const toDelete: string[] = []
    deletedFileIds.forEach((fid) => {
      if (!activeFileIds.has(fid) && this.yFiles.has(fid)) {
        toDelete.push(fid)
      }
    })

    if (toDelete.length === 0) return
    this.ydoc.transact(() => {
      for (const fid of toDelete) {
        this.yFiles.delete(fid)
      }
    }, "local-excalidraw")
  }

  private applyRemoteFiles(): void {
    if (!this.api || this.yFiles.size === 0) return
    const list: BinaryFileData[] = []
    this.yFiles.forEach((f) => {
      if (f) list.push(f)
    })
    if (list.length > 0) {
      this.api.addFiles(list)
    }
  }

  private applyRemoteElements(): void {
    if (!this.api) return
    const remoteList: OrderedExcalidrawElement[] = []
    this.yElements.forEach((el) => {
      if (el) {
        this.lastSyncedSigs.set(el.id, elementSignature(el))
        remoteList.push(el)
      }
    })
    const localElements = this.api.getSceneElementsIncludingDeleted()
    if (remoteList.length === 0) {
      if (!localElements.some((el) => !el.isDeleted)) return
      this.lastSyncedSigs.clear()
      this.isApplyingRemote = true
      try {
        this.api.updateScene({
          elements: [],
          captureUpdate: CaptureUpdateAction.NEVER,
        })
      } finally {
        this.isApplyingRemote = false
      }
      return
    }

    remoteList.sort(compareFractionalIndex)
    const reconciled = reconcileElements(
      localElements,
      remoteList as unknown as readonly RemoteExcalidrawElement[],
      this.api.getAppState(),
    )

    this.isApplyingRemote = true
    try {
      this.api.updateScene({
        elements: reconciled,
        captureUpdate: CaptureUpdateAction.NEVER,
      })
    } finally {
      this.isApplyingRemote = false
    }
  }

  private syncCollaborators(): void {
    if (!this.api) return
    const collaborators = new Map<SocketId, Collaborator>()
    this.provider.awareness.getStates().forEach((state, clientId) => {
      if (clientId === this.ydoc.clientID) return
      const s = state as {
        user?: { name?: string; color?: string; uid?: string }
        excalidrawPointer?: {
          x: number
          y: number
          button?: "up" | "down"
          tool?: "pointer" | "laser"
        }
        selectedElementIds?: Record<string, boolean>
      }
      if (!s.user?.name) return
      const color = s.user.color || "#8a6a00"
      let selectedElementIds: Readonly<Record<string, true>> | undefined
      if (s.selectedElementIds) {
        const normalized: Record<string, true> = {}
        for (const [elId, isSelected] of Object.entries(s.selectedElementIds)) {
          if (isSelected) normalized[elId] = true
        }
        selectedElementIds = normalized
      }
      collaborators.set(String(clientId) as SocketId, {
        username: s.user.name,
        id: s.user.uid || String(clientId),
        color: { background: color, stroke: color },
        pointer: s.excalidrawPointer
          ? {
              x: s.excalidrawPointer.x,
              y: s.excalidrawPointer.y,
              tool: s.excalidrawPointer.tool === "laser" ? "laser" : "pointer",
            }
          : undefined,
        button: s.excalidrawPointer?.button || "up",
        selectedElementIds,
      })
    })
    this.api.updateScene({ collaborators })
  }

  public destroy(): void {
    if (this.destroyed) return
    if (this.pendingLocalPush && !this.readOnly) {
      this.flushLocalChanges()
    } else if (this.pushThrottleTimer !== null) {
      window.clearTimeout(this.pushThrottleTimer)
      this.pushThrottleTimer = null
    }
    this.destroyed = true

    if (this.pointerThrottleTimer !== null) {
      window.clearTimeout(this.pointerThrottleTimer)
      this.pointerThrottleTimer = null
    }
    if (this.pruneFilesTimer !== null) {
      window.clearTimeout(this.pruneFilesTimer)
      this.pruneFilesTimer = null
      this.pruneUnusedFiles()
    }
    this.renderFn = null
    if (this.resizeObserver) {
      this.resizeObserver.disconnect()
      this.resizeObserver = null
    }
    for (const fn of this.cleanups) {
      try {
        fn()
      } catch {
        // Ignore
      }
    }
    this.cleanups = []
    if (this.reactRoot) {
      try {
        this.reactRoot.unmount()
      } catch {
        // Ignore
      }
      this.reactRoot = null
    }
    this.api = null
  }
}
