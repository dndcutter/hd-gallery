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

interface CardEntryData {
  isMystery: boolean
  majorRaw: string
  minorRaw: string
  majorInfo: EmblemEntry | null
  minorInfo: EmblemEntry | null
}

interface PopoverState {
  hideTimer: number | null
  pinnedCardEl: HTMLElement | null
  pinnedStartRectTop: number
  closePop: () => void
  scheduleClosePop: () => void
}

const COPY_ICON_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>'
const CHECK_ICON_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>'

interface DivinationWindow extends Window {
  quartzStaticUrl?: string
  addCleanup?: (fn: () => void) => void
  __hdDivinationIndexPromise?: Promise<DivinationIndex | null>
  __hdDivinationRunSeq?: number
  __hdDivinationPopState?: PopoverState
  __hdDivinationInit?: () => Promise<void>
}

function getWin(): DivinationWindow {
  return window as unknown as DivinationWindow
}

function loadDivinationIndex(): Promise<DivinationIndex | null> {
  const w = getWin()
  if (typeof fetch !== "function") return Promise.resolve(null)
  if (w.__hdDivinationIndexPromise) return w.__hdDivinationIndexPromise
  const staticUrl = w.quartzStaticUrl || "/static/"
  const url = `${staticUrl.replace(/\/?$/, "/")}divination-index.json`
  w.__hdDivinationIndexPromise = fetch(url)
    .then((r) => (r.ok ? (r.json() as Promise<DivinationIndex>) : null))
    .catch(() => null)
  return w.__hdDivinationIndexPromise
}

function positionPopover(pop: HTMLElement, anchorRect: DOMRect): void {
  const pad = 10
  const vw = window.innerWidth
  const vh = window.innerHeight
  const r = pop.getBoundingClientRect()
  const left = Math.max(pad, Math.min(vw - r.width - pad, anchorRect.left))
  const below = vh - anchorRect.bottom - pad
  const rawTop = below >= r.height + 8 ? anchorRect.bottom + 8 : anchorRect.top - r.height - 8
  const top = Math.max(pad, Math.min(vh - r.height - pad, rawTop))
  pop.style.left = `${Math.round(left)}px`
  pop.style.top = `${Math.round(top)}px`
}

function getSharedPopover(): { pop: HTMLElement; state: PopoverState } {
  const w = getWin()
  let pop = document.querySelector<HTMLElement>(".divination-popover")
  if (!pop) {
    pop = document.createElement("div")
    pop.className = "divination-popover"
    document.body.appendChild(pop)
  }

  if (!w.__hdDivinationPopState) {
    const state: PopoverState = {
      hideTimer: null,
      pinnedCardEl: null,
      pinnedStartRectTop: 0,
      closePop: () => {
        if (state.hideTimer !== null) {
          window.clearTimeout(state.hideTimer)
          state.hideTimer = null
        }
        pop!.classList.remove("is-open", "is-pinned")
        if (state.pinnedCardEl) {
          state.pinnedCardEl.classList.remove("is-pinned")
          state.pinnedCardEl.setAttribute("aria-pressed", "false")
          state.pinnedCardEl = null
        }
      },
      scheduleClosePop: () => {
        if (state.pinnedCardEl) return
        if (state.hideTimer !== null) {
          window.clearTimeout(state.hideTimer)
        }
        state.hideTimer = window.setTimeout(() => state.closePop(), 120)
      },
    }
    w.__hdDivinationPopState = state
  }

  const state = w.__hdDivinationPopState
  if (pop.dataset.hdPopBound !== "true") {
    pop.dataset.hdPopBound = "true"
    pop.addEventListener("mouseenter", () => {
      if (state.hideTimer !== null) {
        window.clearTimeout(state.hideTimer)
        state.hideTimer = null
      }
    })
    pop.addEventListener("mouseleave", () => state.scheduleClosePop())
  }

  return { pop, state }
}

function renderPopContent(pop: HTMLElement, state: PopoverState, entry: CardEntryData): void {
  pop.innerHTML = ""
  const closeBtn = document.createElement("button")
  closeBtn.type = "button"
  closeBtn.className = "divination-pop-close"
  closeBtn.title = "Закрыть"
  closeBtn.setAttribute("aria-label", "Закрыть")
  closeBtn.textContent = "×"
  closeBtn.addEventListener("click", (e) => {
    e.stopPropagation()
    state.closePop()
  })
  pop.appendChild(closeBtn)

  if (entry.isMystery) {
    const block = document.createElement("div")
    block.className = "divination-pop-block"
    const title = document.createElement("div")
    title.className = "divination-pop-title"
    title.textContent = "Карта тайны"
    const sub = document.createElement("span")
    sub.className = "divination-pop-sub"
    sub.textContent = "(чёрная карта)"
    title.appendChild(sub)
    const desc = document.createElement("div")
    desc.className = "divination-pop-meaning"
    desc.textContent =
      "Полностью чёрная карта из колоды без эмблемы — скрытая часть расклада (недостающая до 4 карт)."
    block.append(title, desc)
    pop.appendChild(block)
    return
  }

  const majorBlock = document.createElement("div")
  majorBlock.className = "divination-pop-block"
  const mTitle = document.createElement("div")
  mTitle.className = "divination-pop-title"
  mTitle.textContent = entry.majorInfo ? entry.majorInfo.name : entry.majorRaw
  if (entry.majorInfo?.color) {
    const sub = document.createElement("span")
    sub.className = "divination-pop-sub"
    sub.textContent = `(${entry.majorInfo.color})`
    mTitle.appendChild(sub)
  }
  const mDesc = document.createElement("div")
  mDesc.className = "divination-pop-meaning"
  mDesc.textContent = entry.majorInfo ? entry.majorInfo.meaning : "Старшая эмблема"
  majorBlock.append(mTitle, mDesc)
  pop.appendChild(majorBlock)

  if (entry.minorRaw) {
    const minorBlock = document.createElement("div")
    minorBlock.className = "divination-pop-block"
    const minTitle = document.createElement("div")
    minTitle.className = "divination-pop-title"
    minTitle.textContent = entry.minorInfo ? entry.minorInfo.name : entry.minorRaw
    const minDesc = document.createElement("div")
    minDesc.className = "divination-pop-meaning"
    minDesc.textContent = entry.minorInfo ? entry.minorInfo.meaning : "Младшая эмблема"
    minorBlock.append(minTitle, minDesc)
    pop.appendChild(minorBlock)
  }
}

async function copyPlainText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fallback below
  }
  const ta = document.createElement("textarea")
  ta.value = text
  ta.style.position = "fixed"
  ta.style.opacity = "0"
  document.body.appendChild(ta)
  ta.select()
  let ok = false
  try {
    ok = document.execCommand("copy")
  } catch {
    ok = false
  }
  ta.remove()
  return ok
}

export async function initDivinationPage(): Promise<void> {
  if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return
  const articles = document.querySelectorAll<HTMLElement>("article.divination-page")
  if (articles.length === 0) return

  const w = getWin()
  const runSeq = (w.__hdDivinationRunSeq = (w.__hdDivinationRunSeq || 0) + 1)
  const indexData = await loadDivinationIndex()
  if (runSeq !== w.__hdDivinationRunSeq) return

  const majorMap = new Map<string, EmblemEntry>()
  const minorMap = new Map<string, EmblemEntry>()
  if (indexData) {
    for (const e of indexData.major || []) {
      majorMap.set(e.name.toLowerCase(), e)
    }
    for (const e of indexData.minor || []) {
      minorMap.set(e.name.toLowerCase(), e)
    }
  }

  const hasHover =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(hover: hover) and (pointer: fine)").matches
  const { pop, state } = getSharedPopover()

  const openHoverPop = (cardEl: HTMLElement, entry: CardEntryData) => {
    if (!hasHover || state.pinnedCardEl) return
    if (state.hideTimer !== null) {
      window.clearTimeout(state.hideTimer)
      state.hideTimer = null
    }
    renderPopContent(pop, state, entry)
    pop.classList.remove("is-pinned")
    pop.classList.add("is-open")
    positionPopover(pop, cardEl.getBoundingClientRect())
  }

  const togglePinnedPop = (cardEl: HTMLElement, entry: CardEntryData) => {
    if (state.hideTimer !== null) {
      window.clearTimeout(state.hideTimer)
      state.hideTimer = null
    }
    if (state.pinnedCardEl === cardEl && pop.classList.contains("is-open")) {
      state.closePop()
      return
    }
    if (state.pinnedCardEl) {
      state.pinnedCardEl.classList.remove("is-pinned")
      state.pinnedCardEl.setAttribute("aria-pressed", "false")
    }
    state.pinnedCardEl = cardEl
    state.pinnedStartRectTop = cardEl.getBoundingClientRect().top
    cardEl.classList.add("is-pinned")
    cardEl.setAttribute("aria-pressed", "true")
    renderPopContent(pop, state, entry)
    pop.classList.add("is-open", "is-pinned")
    positionPopover(pop, cardEl.getBoundingClientRect())
  }

  articles.forEach((article) => {
    article.querySelectorAll<HTMLElement>(".tarot-emblem-card").forEach((tCard) => {
      if (tCard.dataset.divBound === "true") return
      tCard.dataset.divBound = "true"

      const isMystery = tCard.dataset.mystery === "true"
      const majorRaw = tCard.dataset.majorRaw || ""
      const minorRaw = tCard.dataset.minorRaw || ""
      const entry: CardEntryData = {
        isMystery,
        majorRaw,
        minorRaw,
        majorInfo: majorRaw ? majorMap.get(majorRaw.toLowerCase()) || null : null,
        minorInfo: minorRaw ? minorMap.get(minorRaw.toLowerCase()) || null : null,
      }

      if (hasHover) {
        tCard.addEventListener("mouseenter", () => openHoverPop(tCard, entry))
        tCard.addEventListener("mouseleave", () => state.scheduleClosePop())
      }
      tCard.addEventListener("click", (e) => {
        e.stopPropagation()
        togglePinnedPop(tCard, entry)
      })
      tCard.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault()
          togglePinnedPop(tCard, entry)
        }
      })
    })

    article.querySelectorAll<HTMLButtonElement>(".divination-copy-btn").forEach((copyBtn) => {
      if (copyBtn.dataset.divBound === "true") return
      copyBtn.dataset.divBound = "true"
      const readingCard = copyBtn.closest<HTMLElement>(".divination-reading-card")
      const copyText = readingCard?.dataset.copyText || ""
      if (!copyText) return

      let copyResetTimer: number | null = null
      copyBtn.addEventListener("click", async (e) => {
        e.stopPropagation()
        const ok = await copyPlainText(copyText)
        if (!ok) return
        if (copyResetTimer !== null) window.clearTimeout(copyResetTimer)
        copyBtn.classList.add("is-copied")
        copyBtn.innerHTML = CHECK_ICON_SVG
        copyResetTimer = window.setTimeout(() => {
          copyBtn.classList.remove("is-copied")
          copyBtn.innerHTML = COPY_ICON_SVG
        }, 1600)
      })
    })
  })

  const onDocClick = (e: MouseEvent) => {
    if (!pop.classList.contains("is-open")) return
    const target = e.target as HTMLElement | null
    if (pop.contains(target) || target?.closest(".tarot-emblem-card")) return
    state.closePop()
  }
  document.addEventListener("click", onDocClick)

  const onDocKeydown = (e: KeyboardEvent) => {
    if (e.key === "Escape") state.closePop()
  }
  document.addEventListener("keydown", onDocKeydown)

  const onRepositionPop = () => {
    if (!state.pinnedCardEl || !pop.classList.contains("is-open")) return
    const rect = state.pinnedCardEl.getBoundingClientRect()
    const vh = window.innerHeight
    const scrolledDist = Math.abs(rect.top - state.pinnedStartRectTop)
    const maxDrift = Math.max(180, vh * 0.32)
    if (rect.bottom < 90 || rect.top > vh - 40 || scrolledDist > maxDrift) {
      state.closePop()
      return
    }
    positionPopover(pop, rect)
  }
  document.addEventListener("scroll", onRepositionPop, { passive: true, capture: true })
  window.addEventListener("resize", onRepositionPop)

  const onDocCopy = (e: ClipboardEvent) => {
    if (!e.clipboardData || typeof window.getSelection !== "function") return
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return
    const range = sel.getRangeAt(0)
    const cards = Array.from(
      document.querySelectorAll<HTMLElement>("article.divination-page .divination-reading-card"),
    )
    const selectedCards = cards.filter((card) => {
      if (!card.dataset.copyText || !range.intersectsNode(card)) return false
      const spread = card.querySelector(".divination-spread")
      return Boolean(spread && range.intersectsNode(spread))
    })
    if (selectedCards.length === 0) return

    e.preventDefault()
    e.clipboardData.setData("text/plain", selectedCards.map((c) => c.dataset.copyText).join("\n\n"))
  }
  document.addEventListener("copy", onDocCopy)

  if (typeof w.addCleanup === "function") {
    w.addCleanup(() => {
      document.removeEventListener("click", onDocClick)
      document.removeEventListener("keydown", onDocKeydown)
      document.removeEventListener("scroll", onRepositionPop, true)
      window.removeEventListener("resize", onRepositionPop)
      document.removeEventListener("copy", onDocCopy)
      state.closePop()
    })
  }
}

getWin().__hdDivinationInit = initDivinationPage
