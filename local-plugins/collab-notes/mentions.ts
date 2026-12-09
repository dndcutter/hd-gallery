import type { Editor } from "@tiptap/core"
import type { SiteLinkTarget } from "./types"
import { loadSiteLinkTargets } from "./utils"

export interface SiteMentionController {
  bindEditor(editor: Editor): void
  update(editor: Editor): void
  handleKeyDown(event: KeyboardEvent): boolean
  scheduleClose(): void
  close(): void
  destroy(): void
}

export function createSiteMentionController(opts: {
  hostEl: HTMLElement
  isReadOnly: () => boolean
  isActive: () => boolean
}): SiteMentionController {
  const mentionPop = document.createElement("div")
  mentionPop.className = "hd-notes-mention-pop"
  opts.hostEl.appendChild(mentionPop)

  let boundEditor: Editor | null = null
  let blurTimer: number | null = null
  let destroyed = false
  let requestSeq = 0

  let state: {
    active: boolean
    from: number
    to: number
    items: SiteLinkTarget[]
    selectedIdx: number
  } = { active: false, from: 0, to: 0, items: [], selectedIdx: 0 }

  const close = () => {
    state.active = false
    mentionPop.classList.remove("is-open")
    mentionPop.innerHTML = ""
  }

  const pickTarget = (target: SiteLinkTarget) => {
    const ed = boundEditor
    const { from, to } = state
    close()
    if (!ed || ed.isDestroyed) return
    ed.chain()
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

  const renderList = () => {
    mentionPop.innerHTML = ""
    const head = document.createElement("div")
    head.className = "hd-notes-mention-head"
    head.textContent = "Ссылка на страницу / персонажа (↑↓, Enter)"
    mentionPop.appendChild(head)

    if (state.items.length === 0) {
      const empty = document.createElement("div")
      empty.className = "hd-notes-sitelink-sub"
      empty.style.padding = "0.35rem"
      empty.textContent = "Ничего не найдено"
      mentionPop.appendChild(empty)
      return
    }

    state.items.forEach((item, idx) => {
      const btn = document.createElement("button")
      btn.type = "button"
      btn.className = `hd-notes-sitelink-item${idx === state.selectedIdx ? " is-selected" : ""}`
      const t = document.createElement("span")
      t.className = "hd-notes-sitelink-title"
      t.textContent = item.label
      const s = document.createElement("span")
      s.className = "hd-notes-sitelink-sub"
      s.textContent = item.sublabel
      btn.append(t, s)
      btn.addEventListener("mousedown", (e) => {
        e.preventDefault()
        pickTarget(item)
      })
      mentionPop.appendChild(btn)
    })
  }

  const update = (ed: Editor) => {
    if (destroyed || opts.isReadOnly() || !ed.isFocused) {
      close()
      return
    }
    const { selection } = ed.state
    if (!selection.empty) {
      close()
      return
    }
    const { $from } = selection
    const textBefore = $from.parent.textBetween(0, $from.parentOffset, "\n", "\ufffc")
    const match = textBefore.match(/(?:^|[\s(])\[\[([^\[\]\n]{0,40})$/)
    if (!match) {
      close()
      return
    }
    const query = match[1].trim().toLowerCase()
    const from = $from.pos - match[1].length - 2
    const to = $from.pos
    const seq = ++requestSeq

    void loadSiteLinkTargets().then((targets) => {
      if (destroyed || seq !== requestSeq || ed.isDestroyed || !opts.isActive()) return
      const filtered = (
        query ? targets.filter((t) => t.searchText.includes(query)) : targets
      ).slice(0, 8)
      state = {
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
        renderList()
      } catch {
        close()
      }
    })
  }

  const handleKeyDown = (event: KeyboardEvent): boolean => {
    if (!state.active) return false
    if (event.key === "Escape") {
      event.preventDefault()
      close()
      return true
    }
    if (event.key === "ArrowDown" && state.items.length > 0) {
      event.preventDefault()
      state.selectedIdx = (state.selectedIdx + 1) % state.items.length
      renderList()
      return true
    }
    if (event.key === "ArrowUp" && state.items.length > 0) {
      event.preventDefault()
      state.selectedIdx = (state.selectedIdx - 1 + state.items.length) % state.items.length
      renderList()
      return true
    }
    if ((event.key === "Enter" || event.key === "Tab") && state.items.length > 0) {
      event.preventDefault()
      pickTarget(state.items[state.selectedIdx])
      return true
    }
    return false
  }

  return {
    bindEditor(editor: Editor) {
      boundEditor = editor
    },
    update,
    handleKeyDown,
    scheduleClose() {
      if (blurTimer !== null) window.clearTimeout(blurTimer)
      blurTimer = window.setTimeout(close, 140)
    },
    close,
    destroy() {
      if (destroyed) return
      destroyed = true
      if (blurTimer !== null) {
        window.clearTimeout(blurTimer)
        blurTimer = null
      }
      close()
      mentionPop.remove()
      boundEditor = null
    },
  }
}
