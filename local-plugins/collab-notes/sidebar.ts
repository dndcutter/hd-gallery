import { SHARED_NOTES, SharedNoteDefinition } from "./notes-config"
import { DRAG_GRIP_SVG } from "./icons"
import type { PersonalNoteMeta } from "./types"
import { formatDateShort } from "./utils"

export function renderSharedNotesList(opts: {
  listEl: HTMLElement
  selectedId: string | null
  onSelect: (note: SharedNoteDefinition) => void
}): void {
  const { listEl, selectedId, onSelect } = opts
  listEl.innerHTML = ""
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
    btn.addEventListener("click", () => onSelect(note))
    listEl.appendChild(btn)
  }
}

export function renderPersonalNotesList(opts: {
  listEl: HTMLElement
  notes: PersonalNoteMeta[]
  activeNoteId: string | null
  isViewingOtherPlayer: boolean
  canReorder: boolean
  onSelect: (note: PersonalNoteMeta) => void
  onReorder: (fromIndex: number, toIndex: number) => void
}): () => void {
  const { listEl, notes, activeNoteId, isViewingOtherPlayer, canReorder, onSelect, onReorder } =
    opts
  listEl.innerHTML = ""

  if (notes.length === 0) {
    const empty = document.createElement("div")
    empty.className = "hd-notes-empty-list"
    empty.textContent = isViewingOtherPlayer
      ? "У этого игрока пока нет личных заметок."
      : "Пока нет заметок. Создайте текстовую заметку или доску Excalidraw."
    listEl.appendChild(empty)
    return () => undefined
  }

  let activeDragCleanup: (() => void) | null = null
  const wraps: HTMLElement[] = []

  const computeDropTarget = (
    fromIndex: number,
    clientX: number,
    clientY: number,
  ): { wrapIndex: number; after: boolean; toIndex: number } | null => {
    if (wraps.length === 0) return null
    const horizontal = window.getComputedStyle(listEl).flexDirection === "row"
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

  notes.forEach((note, index) => {
    const wrap = document.createElement("div")
    wrap.className = `hd-notes-item-wrap${note.id === activeNoteId ? " is-active" : ""}`
    wraps.push(wrap)

    if (canReorder && notes.length > 1) {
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
        activeDragCleanup?.()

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
          if (activeDragCleanup === cleanup) {
            activeDragCleanup = null
          }
        }

        const onUp = (ev: PointerEvent) => {
          updateAt(ev.clientX, ev.clientY)
          const drop = activeDrop
          cleanup()
          if (drop && drop.toIndex !== index) {
            onReorder(index, drop.toIndex)
          }
        }

        const onCancel = () => cleanup()

        activeDragCleanup = cleanup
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
    sub.textContent =
      formatDateShort(note.updatedAt || note.createdAt) ||
      (note.kind === "sheet" ? "" : "Личная заметка")
    if (sub.textContent) {
      btn.append(row, sub)
    } else {
      btn.append(row)
    }
    btn.addEventListener("click", () => onSelect(note))
    wrap.appendChild(btn)

    listEl.appendChild(wrap)
  })

  return () => {
    activeDragCleanup?.()
    activeDragCleanup = null
  }
}
