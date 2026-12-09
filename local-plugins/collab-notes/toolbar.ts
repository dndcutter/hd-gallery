import type { Editor } from "@tiptap/core"
import { CALLOUT_PRESETS, CalloutFold } from "./callout-extension"
import { CALLOUT_ICON_SVG, CODEX_ICON_SVG, IMAGE_ICON_SVG, LINK_ICON_SVG } from "./icons"
import type { SiteLinkTarget } from "./types"
import {
  FONT_SIZE_OPTIONS,
  HIGHLIGHT_COLOR_PRESETS,
  TEXT_COLOR_PRESETS,
  isSafeUrl,
  loadSiteLinkTargets,
} from "./utils"

export interface ToolbarRefs {
  fontSizeSelectEl: HTMLSelectElement | null
  textColorIndicatorEl: HTMLElement | null
  highlightIndicatorEl: HTMLElement | null
  cleanup: () => void
}

export function closeToolbarPopovers(toolbarEl: HTMLElement | null): void {
  toolbarEl?.querySelectorAll<HTMLElement>(".hd-notes-color-pop.is-open").forEach((el) => {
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

function openToolbarPopover(toolbarEl: HTMLElement, trigger: HTMLElement, pop: HTMLElement): void {
  const wasOpen = pop.classList.contains("is-open")
  closeToolbarPopovers(toolbarEl)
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

function buildImageMenu(opts: {
  toolbarEl: HTMLElement
  getActiveEditor: () => Editor | null
  onInsertFiles: (editor: Editor | null, files: File[]) => void
}): HTMLElement {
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
      opts.onInsertFiles(opts.getActiveEditor(), files)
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
    const editor = opts.getActiveEditor()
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
    openToolbarPopover(opts.toolbarEl, btn, pop)
  })

  wrap.append(btn, pop)
  return wrap
}

function buildCalloutMenu(opts: {
  toolbarEl: HTMLElement
  getActiveEditor: () => Editor | null
}): HTMLElement {
  const wrap = document.createElement("div")
  wrap.className = "hd-notes-color-wrap"

  const btn = document.createElement("button")
  btn.type = "button"
  btn.className = "hd-notes-tool-btn"
  btn.innerHTML = `${CALLOUT_ICON_SVG}<span>Выноска</span>`
  btn.title = "Вставить callout как в Obsidian (или наберите > [!note] + пробел)"
  ;(btn as unknown as { __isActive?: () => boolean }).__isActive = () =>
    opts.getActiveEditor()?.isActive("callout") ?? false

  const pop = document.createElement("div")
  pop.className = "hd-notes-color-pop hd-notes-callout-pop"

  const renderOptions = () => {
    pop.innerHTML = ""
    const editor = opts.getActiveEditor()
    const inCallout = editor?.isActive("callout") ?? false
    const attrs =
      inCallout && editor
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
        const targetEditor = opts.getActiveEditor()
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
        opts
          .getActiveEditor()
          ?.chain()
          .focus()
          .setCallout({ type: preset.type, fold: selectedFold })
          .run()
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
        opts.getActiveEditor()?.chain().focus().unsetCallout().run()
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
    openToolbarPopover(opts.toolbarEl, btn, pop)
  })

  wrap.append(btn, pop)
  return wrap
}

function buildSiteLinkMenu(opts: {
  toolbarEl: HTMLElement
  getActiveEditor: () => Editor | null
}): HTMLElement {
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
        const editor = opts.getActiveEditor()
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
    openToolbarPopover(opts.toolbarEl, btn, pop)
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

function buildColorDropdown(opts: {
  toolbarEl: HTMLElement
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
    openToolbarPopover(opts.toolbarEl, btn, pop)
  })

  wrap.append(btn, pop)
  return { wrap, indicator, pop }
}

export function buildNotesToolbar(opts: {
  toolbarEl: HTMLElement
  readOnly: boolean
  getActiveEditor: () => Editor | null
  onInsertFiles: (editor: Editor | null, files: File[]) => void
}): ToolbarRefs {
  const { toolbarEl, readOnly, getActiveEditor, onInsertFiles } = opts
  toolbarEl.innerHTML = ""

  if (readOnly) {
    toolbarEl.style.display = "none"
    return {
      fontSizeSelectEl: null,
      textColorIndicatorEl: null,
      highlightIndicatorEl: null,
      cleanup: () => undefined,
    }
  }

  const closeAllPops = () => closeToolbarPopovers(toolbarEl)
  const onToolbarScroll = () => closeToolbarPopovers(toolbarEl)
  document.addEventListener("click", closeAllPops)
  toolbarEl.addEventListener("scroll", onToolbarScroll, { passive: true })
  const cleanup = () => {
    document.removeEventListener("click", closeAllPops)
    toolbarEl.removeEventListener("scroll", onToolbarScroll)
  }

  const withEditor = (fn: (ed: Editor) => void) => {
    const ed = getActiveEditor()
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
      toolbarEl.appendChild(btn)
    }
  }

  const addSep = () => {
    const sep = document.createElement("span")
    sep.className = "hd-notes-tool-sep"
    toolbarEl.appendChild(sep)
  }

  addButtons([
    {
      label: "H1",
      title: "Заголовок 1 (# + пробел)",
      isActive: () => getActiveEditor()?.isActive("heading", { level: 1 }) ?? false,
      run: () => withEditor((ed) => ed.chain().focus().toggleHeading({ level: 1 }).run()),
    },
    {
      label: "H2",
      title: "Заголовок 2 (## + пробел)",
      isActive: () => getActiveEditor()?.isActive("heading", { level: 2 }) ?? false,
      run: () => withEditor((ed) => ed.chain().focus().toggleHeading({ level: 2 }).run()),
    },
    {
      label: "H3",
      title: "Заголовок 3 (### + пробел)",
      isActive: () => getActiveEditor()?.isActive("heading", { level: 3 }) ?? false,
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
  toolbarEl.appendChild(sizeSelect)

  addSep()

  addButtons([
    {
      label: "Ж",
      title: "Жирный (Ctrl+B или **текст**)",
      isActive: () => getActiveEditor()?.isActive("bold") ?? false,
      run: () => withEditor((ed) => ed.chain().focus().toggleBold().run()),
    },
    {
      label: "К",
      title: "Курсив (Ctrl+I или *текст*)",
      isActive: () => getActiveEditor()?.isActive("italic") ?? false,
      run: () => withEditor((ed) => ed.chain().focus().toggleItalic().run()),
    },
    {
      label: "S",
      title: "Зачёркнутый (~~текст~~)",
      isActive: () => getActiveEditor()?.isActive("strike") ?? false,
      run: () => withEditor((ed) => ed.chain().focus().toggleStrike().run()),
    },
  ])

  const textColor = buildColorDropdown({
    toolbarEl,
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
  toolbarEl.appendChild(textColor.wrap)

  const highlightColor = buildColorDropdown({
    toolbarEl,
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
  toolbarEl.appendChild(highlightColor.wrap)

  addSep()

  addButtons([
    {
      label: "• Список",
      title: "Маркированный список (- + пробел)",
      isActive: () => getActiveEditor()?.isActive("bulletList") ?? false,
      run: () => withEditor((ed) => ed.chain().focus().toggleBulletList().run()),
    },
    {
      label: "1. Список",
      title: "Нумерованный список (1. + пробел)",
      isActive: () => getActiveEditor()?.isActive("orderedList") ?? false,
      run: () => withEditor((ed) => ed.chain().focus().toggleOrderedList().run()),
    },
    {
      label: "☑ Чеклист",
      title: "Чеклист ([ ] + пробел или - [ ] + пробел)",
      isActive: () => getActiveEditor()?.isActive("taskList") ?? false,
      run: () => withEditor((ed) => ed.chain().focus().toggleTaskList().run()),
    },
  ])

  addSep()

  addButtons([
    {
      label: "«» Цитата",
      title: "Цитата (> + пробел)",
      isActive: () => getActiveEditor()?.isActive("blockquote") ?? false,
      run: () => withEditor((ed) => ed.chain().focus().toggleBlockquote().run()),
    },
  ])

  toolbarEl.appendChild(buildCalloutMenu({ toolbarEl, getActiveEditor }))

  addButtons([
    {
      label: "Ссылка",
      iconSvg: LINK_ICON_SVG,
      title: "Добавить или изменить внешнюю ссылку (URL)",
      isActive: () => getActiveEditor()?.isActive("link") ?? false,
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

  toolbarEl.appendChild(buildSiteLinkMenu({ toolbarEl, getActiveEditor }))
  toolbarEl.appendChild(buildImageMenu({ toolbarEl, getActiveEditor, onInsertFiles }))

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

  return {
    fontSizeSelectEl: sizeSelect,
    textColorIndicatorEl: textColor.indicator,
    highlightIndicatorEl: highlightColor.indicator,
    cleanup,
  }
}

export function refreshNotesToolbar(opts: {
  toolbarEl: HTMLElement | null
  targetEditor: Editor | undefined
  fontSizeSelectEl: HTMLSelectElement | null
  textColorIndicatorEl: HTMLElement | null
  highlightIndicatorEl: HTMLElement | null
}): void {
  const { toolbarEl, targetEditor, fontSizeSelectEl, textColorIndicatorEl, highlightIndicatorEl } =
    opts
  if (!toolbarEl) return
  const buttons = toolbarEl.querySelectorAll<HTMLButtonElement>(".hd-notes-tool-btn")
  buttons.forEach((btn) => {
    const check = (btn as unknown as { __isActive?: () => boolean }).__isActive
    if (check) {
      btn.classList.toggle("is-active", check())
    }
  })

  if (!targetEditor) return
  const textAttrs = targetEditor.getAttributes("textStyle") as {
    fontSize?: string
    color?: string
  }
  if (fontSizeSelectEl) {
    const fs = textAttrs.fontSize || ""
    fontSizeSelectEl.value = FONT_SIZE_OPTIONS.some((o) => o.value === fs) ? fs : ""
  }
  if (textColorIndicatorEl) {
    textColorIndicatorEl.style.backgroundColor = textAttrs.color || "currentColor"
  }
  if (highlightIndicatorEl) {
    const hl = targetEditor.getAttributes("highlight") as { color?: string }
    highlightIndicatorEl.style.backgroundColor = hl.color || "transparent"
  }
}
