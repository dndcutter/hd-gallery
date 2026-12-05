import React from "react"
import { createRoot, Root } from "react-dom/client"
import * as Y from "yjs"
import {
  CaptureUpdateAction,
  Excalidraw,
  THEME,
  reconcileElements,
} from "@excalidraw/excalidraw"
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

import { FirebaseYjsProvider } from "./firebase-yjs"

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
  return document.documentElement.getAttribute("saved-theme") === "dark"
    ? THEME.DARK
    : THEME.LIGHT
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
    ;(window as unknown as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = `${staticUrl}excalidraw/`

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
          onChange: (elements: readonly OrderedExcalidrawElement[], appState: AppState, files: BinaryFiles) => {
            if (this.destroyed || this.readOnly || this.isApplyingRemote) return
            this.pushLocalChanges(elements, files)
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
          onPointerUpdate: this.enableAwareness && !this.readOnly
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
        if (fileData && !this.yFiles.has(fileId)) {
          newFiles.push(fileData)
        }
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
    if (remoteList.length === 0) return

    remoteList.sort(compareFractionalIndex)
    const localElements = this.api.getSceneElementsIncludingDeleted()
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
        excalidrawPointer?: { x: number; y: number; button?: "up" | "down"; tool?: "pointer" | "laser" }
        selectedElementIds?: Record<string, boolean>
      }
      if (!s.user?.name) return
      const color = s.user.color || "#8a6a00"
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
        selectedElementIds: s.selectedElementIds,
      })
    })
    this.api.updateScene({ collaborators })
  }

  public destroy(): void {
    if (this.destroyed) return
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
