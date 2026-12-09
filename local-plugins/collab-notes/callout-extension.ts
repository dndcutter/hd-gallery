import { InputRule, Node, mergeAttributes } from "@tiptap/core"
import { Node as PMNode } from "@tiptap/pm/model"
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state"

export type CalloutFold = "" | "open" | "closed"

export interface CalloutPreset {
  type: string
  label: string
  iconSvg: string
}

export const CALLOUT_PRESETS: CalloutPreset[] = [
  {
    type: "note",
    label: "Заметка",
    iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.8 2.4a1.6 1.6 0 0 1 2.2 2.2L6.2 12.4l-3.2.8.8-3.2 8-7.6z"/></svg>`,
  },
  {
    type: "info",
    label: "Инфо",
    iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M8 7.2v3.6M8 4.9h.01"/></svg>`,
  },
  {
    type: "tip",
    label: "Совет",
    iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.2a3.8 3.8 0 0 0-2.4 6.7c.5.4.8 1 .9 1.6h3c.1-.6.4-1.2.9-1.6A3.8 3.8 0 0 0 8 2.2zM6.5 12.6h3M7 14.3h2"/></svg>`,
  },
  {
    type: "important",
    label: "Важно",
    iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2l1.8 3.8L14 6.4l-3 2.9.7 4.2L8 11.5l-3.7 2 .7-4.2-3-2.9 4.2-.6L8 2z"/></svg>`,
  },
  {
    type: "warning",
    label: "Внимание",
    iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.3L14.3 13H1.7L8 2.3zM8 6.4v3.2M8 11.4h.01"/></svg>`,
  },
  {
    type: "danger",
    label: "Опасность",
    iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="5.5,2 10.5,2 14,5.5 14,10.5 10.5,14 5.5,14 2,10.5 2,5.5"/><path d="M8 5.4v3.4M8 11h.01"/></svg>`,
  },
  {
    type: "question",
    label: "Вопрос",
    iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M6.2 6.3a1.9 1.9 0 0 1 3.6.6c0 1.3-1.8 1.6-1.8 2.8M8 11.7h.01"/></svg>`,
  },
  {
    type: "quote",
    label: "Цитата",
    iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5h3v4h-3v-4zm0 0c0-2.5 1.2-4 3-4.5M9.5 8.5h3v4h-3v-4zm0 0c0-2.5 1.2-4 3-4.5"/></svg>`,
  },
]

const CHEVRON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 6l3.5 4 3.5-4"/></svg>`
const PENCIL_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.6 2.5a1.5 1.5 0 0 1 2.1 2.1L6 12.3l-3 .7.7-3 7.9-7.5z"/></svg>`

const CALLOUT_ALIASES: Record<string, string> = {
  note: "note",
  info: "info",
  abstract: "info",
  summary: "info",
  tldr: "info",
  tip: "tip",
  hint: "tip",
  success: "tip",
  check: "tip",
  done: "tip",
  todo: "tip",
  important: "important",
  example: "important",
  warning: "warning",
  caution: "warning",
  attention: "warning",
  danger: "danger",
  error: "danger",
  fail: "danger",
  failure: "danger",
  bug: "danger",
  question: "question",
  help: "question",
  faq: "question",
  quote: "quote",
  cite: "quote",
}

export function resolveCalloutPreset(rawType?: string | null): CalloutPreset {
  const normalized = (rawType || "note").trim().toLowerCase()
  const mapped = CALLOUT_ALIASES[normalized] || "note"
  return CALLOUT_PRESETS.find((p) => p.type === mapped) || CALLOUT_PRESETS[0]
}

export function foldSymbolToAttr(sym?: string | null): CalloutFold {
  if (sym === "+") return "open"
  if (sym === "-") return "closed"
  return ""
}

export function normalizeFoldAttr(val?: unknown): CalloutFold {
  if (val === "open" || val === "closed") return val
  return ""
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    callout: {
      setCallout: (attrs?: { type?: string; title?: string; fold?: CalloutFold }) => ReturnType
      toggleCallout: (attrs?: { type?: string; title?: string; fold?: CalloutFold }) => ReturnType
      unsetCallout: () => ReturnType
    }
  }
}

export const ObsidianCallout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,

  addAttributes() {
    return {
      type: {
        default: "note",
        parseHTML: (el) => el.getAttribute("data-callout") || "note",
        renderHTML: (attrs) => ({ "data-callout": String(attrs.type || "note") }),
      },
      title: {
        default: "",
        parseHTML: (el) => el.getAttribute("data-callout-title") || "",
        renderHTML: (attrs) => (attrs.title ? { "data-callout-title": String(attrs.title) } : {}),
      },
      fold: {
        default: "",
        parseHTML: (el) => normalizeFoldAttr(el.getAttribute("data-callout-fold")),
        renderHTML: (attrs) => {
          const fold = normalizeFoldAttr(attrs.fold)
          return fold ? { "data-callout-fold": fold } : {}
        },
      },
    }
  },

  parseHTML() {
    return [
      {
        tag: "div[data-callout]",
        contentElement: ".hd-callout-content",
      },
    ]
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, { class: "hd-callout" }),
      ["div", { class: "hd-callout-content" }, 0],
    ]
  },

  addNodeView() {
    return ({ node, editor, getPos }) => {
      let currentNode = node
      // "+" / "-" задают изначальное состояние при открытии заметки;
      // клик по шапке меняет только локальное отображение (localCollapsed), не перезаписывая +/- в документе.
      let localCollapsed: boolean | null = null
      let tempRevealUntilLeave =
        normalizeFoldAttr(node.attrs.fold) === "closed" &&
        (() => {
          const pos = typeof getPos === "function" ? getPos() : undefined
          if (typeof pos !== "number") return false
          const { from, to } = editor.state.selection
          return from >= pos && to <= pos + node.nodeSize
        })()

      const dom = document.createElement("div")
      dom.className = "hd-callout"

      const header = document.createElement("div")
      header.className = "hd-callout-header"
      header.contentEditable = "false"
      header.title = "Нажмите, чтобы свернуть или развернуть"

      const iconBtn = document.createElement("button")
      iconBtn.type = "button"
      iconBtn.className = "hd-callout-icon-btn"
      iconBtn.title = "Сменить тип выноски"

      const titleWrap = document.createElement("div")
      titleWrap.className = "hd-callout-title-wrap"

      const titleSpan = document.createElement("span")
      titleSpan.className = "hd-callout-title"

      const titleInput = document.createElement("input")
      titleInput.type = "text"
      titleInput.className = "hd-callout-title-input"
      titleInput.maxLength = 120
      titleInput.style.display = "none"

      titleWrap.append(titleSpan, titleInput)

      const editTitleBtn = document.createElement("button")
      editTitleBtn.type = "button"
      editTitleBtn.className = "hd-callout-edit-btn"
      editTitleBtn.innerHTML = PENCIL_SVG
      editTitleBtn.title = "Изменить заголовок выноски"

      const foldIndicator = document.createElement("span")
      foldIndicator.className = "hd-callout-fold-btn"
      foldIndicator.innerHTML = CHEVRON_SVG
      foldIndicator.setAttribute("aria-hidden", "true")

      const removeBtn = document.createElement("button")
      removeBtn.type = "button"
      removeBtn.className = "hd-callout-unwrap-btn"
      removeBtn.textContent = "×"
      removeBtn.title = "Убрать оформление выноски (оставить текст)"

      header.append(iconBtn, titleWrap, editTitleBtn, foldIndicator, removeBtn)

      const contentDOM = document.createElement("div")
      contentDOM.className = "hd-callout-content"

      dom.append(header, contentDOM)

      let lastType = ""
      let lastTitleText = ""
      let lastCollapsed: boolean | null = null
      let lastFold: CalloutFold | null = null
      let lastEditable: boolean | null = null

      const getEffectiveCollapsed = (): boolean => {
        if (localCollapsed !== null) return localCollapsed
        const fold = normalizeFoldAttr(currentNode.attrs.fold)
        return fold === "closed" && !tempRevealUntilLeave
      }

      const syncUi = () => {
        const preset = resolveCalloutPreset(String(currentNode.attrs.type || "note"))
        const fold = normalizeFoldAttr(currentNode.attrs.fold)
        const collapsed = getEffectiveCollapsed()
        const customTitle = String(currentNode.attrs.title || "").trim()
        const displayTitle = customTitle || preset.label
        const editable = editor.isEditable

        if (lastType !== preset.type) {
          lastType = preset.type
          dom.dataset.callout = preset.type
          iconBtn.innerHTML = preset.iconSvg
        }
        if (lastTitleText !== displayTitle) {
          lastTitleText = displayTitle
          titleSpan.textContent = displayTitle
        }
        if (lastCollapsed !== collapsed || lastFold !== fold) {
          lastCollapsed = collapsed
          lastFold = fold
          dom.dataset.collapsed = collapsed ? "true" : "false"
          if (fold) {
            dom.dataset.calloutFold = fold
          } else {
            delete dom.dataset.calloutFold
          }
          header.setAttribute("aria-expanded", collapsed ? "false" : "true")
        }
        if (lastEditable !== editable) {
          lastEditable = editable
          iconBtn.disabled = !editable
          editTitleBtn.style.display = editable ? "" : "none"
          removeBtn.style.display = editable ? "" : "none"
        }
      }

      const updateAttrs = (patch: Partial<{ type: string; title: string; fold: CalloutFold }>) => {
        if (!editor.isEditable) return
        const pos = typeof getPos === "function" ? getPos() : undefined
        if (typeof pos !== "number") return
        const tr = editor.state.tr.setNodeMarkup(pos, undefined, {
          ...currentNode.attrs,
          ...patch,
        })
        editor.view.dispatch(tr)
      }

      const onSelectionUpdate = () => {
        if (!tempRevealUntilLeave) return
        const pos = typeof getPos === "function" ? getPos() : undefined
        if (typeof pos !== "number") return
        const { from, to } = editor.state.selection
        const inside = from >= pos && to <= pos + currentNode.nodeSize
        if (!inside) {
          tempRevealUntilLeave = false
          syncUi()
        }
      }
      editor.on("selectionUpdate", onSelectionUpdate)

      const toggleCollapseUi = () => {
        const currentlyCollapsed = getEffectiveCollapsed()
        tempRevealUntilLeave = false
        localCollapsed = !currentlyCollapsed

        if (!currentlyCollapsed) {
          // При сворачивании убираем курсор наружу, чтобы он не оказался в скрытом contentDOM
          const pos = typeof getPos === "function" ? getPos() : undefined
          if (typeof pos === "number") {
            const { from, to } = editor.state.selection
            if (from >= pos && to <= pos + currentNode.nodeSize) {
              const afterPos = pos + currentNode.nodeSize
              const tr = editor.state.tr
              if (afterPos < tr.doc.content.size) {
                tr.setSelection(TextSelection.near(tr.doc.resolve(afterPos)))
                editor.view.dispatch(tr)
              } else {
                editor.view.dom.blur()
              }
            }
          }
        }
        syncUi()
      }

      header.addEventListener("mousedown", (e) => {
        if (titleInput.style.display !== "none") return
        e.preventDefault()
      })
      header.addEventListener("click", (e) => {
        if (titleInput.style.display !== "none") return
        const target = e.target as HTMLElement | null
        if (
          target?.closest(".hd-callout-icon-btn") ||
          target?.closest(".hd-callout-edit-btn") ||
          target?.closest(".hd-callout-unwrap-btn") ||
          target?.closest(".hd-callout-title-input")
        ) {
          return
        }
        e.preventDefault()
        e.stopPropagation()
        toggleCollapseUi()
      })

      iconBtn.addEventListener("mousedown", (e) => e.preventDefault())
      iconBtn.addEventListener("click", (e) => {
        e.preventDefault()
        e.stopPropagation()
        if (!editor.isEditable) return
        const cur = resolveCalloutPreset(String(currentNode.attrs.type || "note"))
        const idx = CALLOUT_PRESETS.findIndex((p) => p.type === cur.type)
        const next = CALLOUT_PRESETS[(idx + 1) % CALLOUT_PRESETS.length]
        updateAttrs({ type: next.type })
      })

      const startTitleEdit = (e: Event) => {
        if (!editor.isEditable) return
        e.preventDefault()
        e.stopPropagation()
        const preset = resolveCalloutPreset(String(currentNode.attrs.type || "note"))
        titleInput.value = String(currentNode.attrs.title || "")
        titleInput.placeholder = preset.label
        titleSpan.style.display = "none"
        titleInput.style.display = "block"
        titleInput.focus()
        titleInput.select()
      }

      const finishTitleEdit = (commit: boolean) => {
        titleInput.style.display = "none"
        titleSpan.style.display = ""
        if (commit) {
          const nextTitle = titleInput.value.trim()
          if (nextTitle !== String(currentNode.attrs.title || "").trim()) {
            updateAttrs({ title: nextTitle })
          }
        }
      }

      editTitleBtn.addEventListener("mousedown", (e) => e.preventDefault())
      editTitleBtn.addEventListener("click", startTitleEdit)
      titleSpan.addEventListener("dblclick", startTitleEdit)

      titleInput.addEventListener("keydown", (e) => {
        e.stopPropagation()
        if (e.key === "Enter") {
          e.preventDefault()
          finishTitleEdit(true)
          editor.commands.focus()
        } else if (e.key === "Escape") {
          e.preventDefault()
          finishTitleEdit(false)
          editor.commands.focus()
        }
      })

      titleInput.addEventListener("blur", () => finishTitleEdit(true))

      removeBtn.addEventListener("mousedown", (e) => e.preventDefault())
      removeBtn.addEventListener("click", (e) => {
        e.preventDefault()
        e.stopPropagation()
        if (!editor.isEditable) return
        const pos = typeof getPos === "function" ? getPos() : undefined
        if (typeof pos !== "number") return
        editor
          .chain()
          .focus()
          .setTextSelection(pos + 1)
          .unsetCallout()
          .run()
      })

      syncUi()

      return {
        dom,
        contentDOM,
        update(updatedNode) {
          if (updatedNode.type.name !== currentNode.type.name) return false
          const prevFold = normalizeFoldAttr(currentNode.attrs.fold)
          const nextFold = normalizeFoldAttr(updatedNode.attrs.fold)
          currentNode = updatedNode
          if (prevFold !== nextFold) {
            localCollapsed = null
          }
          syncUi()
          return true
        },
        stopEvent(event) {
          const target = event.target as HTMLElement | null
          return Boolean(target && header.contains(target))
        },
        ignoreMutation(mutation) {
          // Игнорируем любые мутации на обёртке dom и в шапке header;
          // отслеживаем только реальные изменения внутри редактируемого contentDOM.
          return !contentDOM.contains(mutation.target)
        },
        destroy() {
          editor.off("selectionUpdate", onSelectionUpdate)
        },
      }
    }
  },

  addCommands() {
    return {
      setCallout:
        (attrs) =>
        ({ state, commands }) => {
          const preset = resolveCalloutPreset(attrs?.type)
          const fold = attrs?.fold !== undefined ? normalizeFoldAttr(attrs.fold) : undefined
          const { $from } = state.selection

          for (let depth = $from.depth; depth > 0; depth--) {
            if ($from.node(depth).type.name === this.name) {
              return commands.updateAttributes(this.name, {
                type: preset.type,
                ...(attrs?.title !== undefined ? { title: attrs.title } : {}),
                ...(fold !== undefined ? { fold } : {}),
              })
            }
          }

          return commands.wrapIn(this.name, {
            type: preset.type,
            title: attrs?.title || "",
            fold: fold ?? "",
          })
        },
      toggleCallout:
        (attrs) =>
        ({ editor, commands }) => {
          if (editor.isActive(this.name)) {
            if (attrs?.type) {
              const preset = resolveCalloutPreset(attrs.type)
              const cur = resolveCalloutPreset(
                String(editor.getAttributes(this.name).type || "note"),
              )
              if (cur.type !== preset.type) {
                return commands.updateAttributes(this.name, { type: preset.type })
              }
            }
            return commands.lift(this.name)
          }
          return commands.setCallout(attrs)
        },
      unsetCallout:
        () =>
        ({ commands }) => {
          return commands.lift(this.name)
        },
    }
  },

  addInputRules() {
    return [
      new InputRule({
        find: /^(?:>\s*)?\[!([a-zA-Z-]+)\]([+-])?\s$/,
        handler: ({ state, range, match }) => {
          const preset = resolveCalloutPreset(match[1])
          const fold = foldSymbolToAttr(match[2])
          const { $from } = state.selection
          const tr = state.tr.delete(range.from, range.to)

          for (let depth = $from.depth; depth > 0; depth--) {
            if ($from.node(depth).type.name === "blockquote") {
              const bqStart = $from.before(depth)
              const bqEnd = $from.after(depth)
              const mappedStart = tr.mapping.map(bqStart)
              const mappedEnd = tr.mapping.map(bqEnd)
              const innerDoc = tr.doc.slice(mappedStart + 1, mappedEnd - 1)
              const calloutNode = this.type.create(
                { type: preset.type, title: "", fold },
                innerDoc.content,
              )
              tr.replaceWith(mappedStart, mappedEnd, calloutNode)
              tr.setSelection(TextSelection.near(tr.doc.resolve(mappedStart + 2)))
              return
            }
          }

          const mappedFrom = tr.mapping.map(range.from)
          const blockRange = tr.doc.resolve(mappedFrom).blockRange()
          if (blockRange) {
            tr.wrap(blockRange, [
              { type: this.type, attrs: { type: preset.type, title: "", fold } },
            ])
          }
        },
      }),
    ]
  },

  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => {
        const { state } = editor
        const { selection } = state
        if (!selection.empty) return false

        const { $from } = selection
        const parentText = $from.parent.textContent
        const syntaxMatch = parentText.match(/^(?:>\s*)?\[!([a-zA-Z-]+)\]([+-])?(?:\s+(.+))?$/)

        // Поддержка ввода `[!tip]- Заголовок` или `>[!tip]- Заголовок` + Enter
        if (
          syntaxMatch &&
          $from.parentOffset === parentText.length &&
          $from.parent.type.name === "paragraph"
        ) {
          const preset = resolveCalloutPreset(syntaxMatch[1])
          const fold = foldSymbolToAttr(syntaxMatch[2])
          const customTitle = (syntaxMatch[3] || "").trim()
          const tr = state.tr
          const paragraphStart = $from.before()
          const paragraphEnd = $from.after()
          const emptyParagraph = state.schema.nodes.paragraph.create()

          let replacedBq = false
          for (let depth = $from.depth; depth > 0; depth--) {
            if ($from.node(depth).type.name === "blockquote") {
              const bqStart = $from.before(depth)
              const bqEnd = $from.after(depth)
              const bqNode = $from.node(depth)
              if (bqNode.childCount === 1) {
                const calloutNode = this.type.create(
                  { type: preset.type, title: customTitle, fold },
                  emptyParagraph,
                )
                tr.replaceWith(bqStart, bqEnd, calloutNode)
                tr.setSelection(TextSelection.near(tr.doc.resolve(bqStart + 2)))
                editor.view.dispatch(tr)
                replacedBq = true
              }
              break
            }
          }

          if (!replacedBq) {
            const calloutNode = this.type.create(
              { type: preset.type, title: customTitle, fold },
              emptyParagraph,
            )
            tr.replaceWith(paragraphStart, paragraphEnd, calloutNode)
            tr.setSelection(TextSelection.near(tr.doc.resolve(paragraphStart + 2)))
            editor.view.dispatch(tr)
          }
          return true
        }

        // Выход из callout при повторном Enter на пустом последнем абзаце
        for (let depth = $from.depth; depth > 0; depth--) {
          if ($from.node(depth).type.name === this.name) {
            const calloutNode = $from.node(depth)
            const isAtLastChild = $from.index(depth) === calloutNode.childCount - 1
            const isParagraphEmpty =
              $from.parent.type.name === "paragraph" &&
              $from.parent.content.size === 0 &&
              calloutNode.childCount > 1

            if (isAtLastChild && isParagraphEmpty) {
              const afterPos = $from.after(depth)
              const tr = state.tr.delete($from.before(), $from.after())
              const mappedAfter = tr.mapping.map(afterPos)
              const p = state.schema.nodes.paragraph.create()
              tr.insert(mappedAfter, p)
              tr.setSelection(TextSelection.near(tr.doc.resolve(mappedAfter + 1)))
              editor.view.dispatch(tr)
              return true
            }
            break
          }
        }

        return false
      },

      Backspace: ({ editor }) => {
        const { state } = editor
        const { selection } = state
        if (!selection.empty || selection instanceof NodeSelection) return false
        const { $from } = selection
        if ($from.parentOffset !== 0) return false

        for (let depth = $from.depth; depth > 0; depth--) {
          if ($from.node(depth).type.name === this.name) {
            if ($from.index(depth) === 0 && $from.parent.content.size === 0) {
              return editor.commands.unsetCallout()
            }
            break
          }
        }
        return false
      },

      "Mod-Enter": ({ editor }) => {
        const { state } = editor
        const { $from } = state.selection
        for (let depth = $from.depth; depth > 0; depth--) {
          if ($from.node(depth).type.name === this.name) {
            const afterPos = $from.after(depth)
            const tr = state.tr.insert(afterPos, state.schema.nodes.paragraph.create())
            tr.setSelection(TextSelection.near(tr.doc.resolve(afterPos + 1)))
            editor.view.dispatch(tr)
            return true
          }
        }
        return false
      },
    }
  },

  addProseMirrorPlugins() {
    const calloutType = this.type
    return [
      new Plugin({
        key: new PluginKey("obsidianCalloutPaste"),
        props: {
          handlePaste: (view, event) => {
            if (!view.editable) return false
            const text = event.clipboardData?.getData("text/plain")
            const html = event.clipboardData?.getData("text/html")
            if (!text || (html && !/^\s*>\s*\[![a-zA-Z-]+\]/m.test(text))) return false

            const normalizedLines = text.replace(/\r\n?/g, "\n").split("\n")
            const hasCallout = normalizedLines.some((line) =>
              /^\s*>\s*\[!([a-zA-Z-]+)\]([+-])?(?:\s+(.*))?$/.test(line),
            )
            if (!hasCallout) return false

            const schema = view.state.schema
            const blocks: PMNode[] = []
            let i = 0

            while (i < normalizedLines.length) {
              const line = normalizedLines[i]
              const m = line.match(/^\s*>\s*\[!([a-zA-Z-]+)\]([+-])?(?:\s+(.*))?$/)
              if (m) {
                const preset = resolveCalloutPreset(m[1])
                const fold = foldSymbolToAttr(m[2])
                const title = (m[3] || "").trim()
                const innerParagraphs: PMNode[] = []
                i += 1

                while (i < normalizedLines.length && /^\s*>/.test(normalizedLines[i])) {
                  const stripped = normalizedLines[i].replace(/^\s*>\s?/, "")
                  if (/^\s*\[!([a-zA-Z-]+)\]([+-])?/.test(stripped)) break
                  innerParagraphs.push(
                    schema.nodes.paragraph.create(
                      null,
                      stripped ? schema.text(stripped) : undefined,
                    ),
                  )
                  i += 1
                }

                if (innerParagraphs.length === 0) {
                  innerParagraphs.push(schema.nodes.paragraph.create())
                }
                blocks.push(calloutType.create({ type: preset.type, title, fold }, innerParagraphs))
              } else {
                const trimmed = line.replace(/^\s*>\s?/, "")
                blocks.push(
                  schema.nodes.paragraph.create(null, trimmed ? schema.text(trimmed) : undefined),
                )
                i += 1
              }
            }

            if (blocks.length === 0) return false
            event.preventDefault()
            const tr = view.state.tr.replaceSelectionWith(blocks[0])
            let insertAt = tr.selection.to
            for (let k = 1; k < blocks.length; k++) {
              tr.insert(insertAt, blocks[k])
              insertAt += blocks[k].nodeSize
            }
            view.dispatch(tr.scrollIntoView())
            return true
          },
        },
      }),
    ]
  },
})
