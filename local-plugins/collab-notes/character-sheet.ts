import * as Y from "yjs"
import { Editor } from "@tiptap/core"
import { FirebaseYjsProvider } from "./firebase-yjs"

export interface SheetInlineFieldDef {
  key: string
  label: string
  placeholder: string
}

export interface SheetBlockFieldDef {
  key: string
  label: string
  iconSvg: string
  placeholder: string
}

const SPROUT_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 14V7.2"/><path d="M8 8.2C8 5.4 10.2 3.4 13.4 3.4 13.4 6.6 11.4 8.6 8 8.2Z"/><path d="M8 9.6C8 7.2 6.1 5.4 3.2 5.4 3.2 8.2 5.1 10 8 9.6Z"/></svg>`
const CHAIN_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.6 9.4a3 3 0 0 0 4.2.2l2-2a3 3 0 0 0-4.2-4.2L7.5 4.5"/><path d="M9.4 6.6a3 3 0 0 0-4.2-.2l-2 2a3 3 0 1 0 4.2 4.2l1.1-1.1"/></svg>`
const BROKEN_HEART_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 13.6S2.2 10.1 2.2 5.9A3.2 3.2 0 0 1 8 4a3.2 3.2 0 0 1 5.8 1.9c0 4.2-5.8 7.7-5.8 7.7Z"/><path d="M8.3 4.2 6.9 6.9l1.8 1.4-1.3 2.7"/></svg>`
const PUZZLE_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.5h3a1.4 1.4 0 1 1 2.6 0H12v3a1.4 1.4 0 1 1 0 2.6V13H8.8a1.4 1.4 0 1 0-2.6 0H3V9.9a1.4 1.4 0 1 1 0-2.6V4.5Z"/></svg>`
const APPEARANCE_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="2.2" width="10" height="11.6" rx="1.6"/><circle cx="8" cy="6.6" r="1.7"/><path d="M5.2 11.8c.5-1.5 1.6-2.2 2.8-2.2s2.3.7 2.8 2.2"/></svg>`
const INKWELL_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2.5h4v1.8H6z"/><path d="M5.2 4.3h5.6l1.7 2.8v5.5a1.2 1.2 0 0 1-1.2 1.2H4.7a1.2 1.2 0 0 1-1.2-1.2V7.1l1.7-2.8z"/><path d="M5.5 8.8h5"/></svg>`
const QUILL_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.5 2.5C9.5 2.7 6 5.2 4.4 9.2L3 13l3.8-1.4c4-1.6 6.5-5.1 6.7-9.1Z"/><path d="M3 13l6.5-6.5"/></svg>`

export const CHARACTER_TOP_FIELDS: SheetInlineFieldDef[] = [
  { key: "alignment", label: "МИРОВОЗЗРЕНИЕ", placeholder: "Напр. ХД" },
  { key: "eyes", label: "ГЛАЗА", placeholder: "Цвет глаз" },
  { key: "height", label: "РОСТ", placeholder: "N см/M фт" },
  { key: "faith", label: "ВЕРА", placeholder: "Несколько божеств" },
  { key: "hair", label: "ВОЛОСЫ", placeholder: "Цвет и длина" },
  { key: "weight", label: "ВЕС", placeholder: "N кг/M фнт" },
  { key: "gender", label: "ПОЛ", placeholder: "М/Ж" },
  { key: "skin", label: "КОЖА", placeholder: "Оттенок, особые приметы" },
  { key: "age", label: "ВОЗРАСТ", placeholder: "Напр. 25 лет" },
]

export const CHARACTER_LEFT_TRAITS: SheetBlockFieldDef[] = [
  {
    key: "ideals",
    label: "ИДЕАЛЫ",
    iconSvg: SPROUT_ICON_SVG,
    placeholder: "Принципы и убеждения, которыми руководствуется персонаж",
  },
  {
    key: "bonds",
    label: "УЗЫ",
    iconSvg: CHAIN_ICON_SVG,
    placeholder: "Люди, места, клятвы и события, связывающие персонажа с миром",
  },
  {
    key: "flaws",
    label: "ИЗЪЯНЫ",
    iconSvg: BROKEN_HEART_ICON_SVG,
    placeholder: "Слабости, страхи, пороки и уязвимые места",
  },
]

export const CHARACTER_RIGHT_TRAITS: SheetBlockFieldDef[] = [
  {
    key: "personalityTraits",
    label: "СВОЙСТВА ЛИЧНОСТИ",
    iconSvg: PUZZLE_ICON_SVG,
    placeholder: "Характер, привычки, манера речи и поведения",
  },
  {
    key: "appearance",
    label: "ВНЕШНОСТЬ",
    iconSvg: APPEARANCE_ICON_SVG,
    placeholder: "Особые приметы, одежда, манера держаться",
  },
]

export const CHARACTER_BIO_FIELD: SheetBlockFieldDef = {
  key: "biography",
  label: "БИОГРАФИЯ",
  iconSvg: INKWELL_ICON_SVG,
  placeholder: "Предыстория персонажа, важные события прошлого и путь в поместье",
}

export function characterSheetToMarkdown(
  ydoc: Y.Doc,
  title: string,
  renderRichField?: (fieldKey: string) => string,
): string {
  const yFields = ydoc.getMap<string>("sheetFields")
  const inlineVal = (key: string): string => String(yFields.get(key) || "").trim()
  const blockVal = (key: string): string => {
    const rich = renderRichField?.(key)?.trim()
    if (rich) return rich
    return inlineVal(key)
  }

  const lines: string[] = [`# ${title}`, "", "## Характеристики и внешние данные", ""]
  for (const field of CHARACTER_TOP_FIELDS) {
    lines.push(`- **${field.label}:** ${inlineVal(field.key) || "—"}`)
  }
  lines.push("")

  for (const block of [
    ...CHARACTER_LEFT_TRAITS,
    ...CHARACTER_RIGHT_TRAITS,
    CHARACTER_BIO_FIELD,
  ]) {
    lines.push(`## ${block.label}`, "", blockVal(block.key) || "_(пусто)_", "")
  }

  return lines.join("\n").trimEnd() + "\n"
}

export interface CharacterSheetBlockEditorFactory {
  element: HTMLElement
  field: string
  placeholder: string
  onFocus: (editor: Editor) => void
  onUpdate: (editor: Editor) => void
}

export interface CharacterSheetOptions {
  container: HTMLElement
  ydoc: Y.Doc
  provider: FirebaseYjsProvider
  readOnly: boolean
  createEditor: (opts: CharacterSheetBlockEditorFactory) => Editor
  onActiveEditorChange?: (editor: Editor | null) => void
}

export class CharacterSheetController {
  private readonly ydoc: Y.Doc
  private readonly yFields: Y.Map<string>
  private readonly inputs = new Map<string, HTMLInputElement>()
  private readonly editors: Editor[] = []
  private readonly unobserve: () => void
  private readonly onActiveEditorChange?: (editor: Editor | null) => void
  private activeEditor: Editor | null = null
  private readOnly: boolean
  private destroyed = false

  constructor(opts: CharacterSheetOptions) {
    this.ydoc = opts.ydoc
    this.readOnly = opts.readOnly
    this.onActiveEditorChange = opts.onActiveEditorChange
    this.yFields = this.ydoc.getMap<string>("sheetFields")

    const host = document.createElement("div")
    host.className = "hd-sheet-surface"

    const topGrid = document.createElement("div")
    topGrid.className = "hd-sheet-top-grid"

    for (const def of CHARACTER_TOP_FIELDS) {
      const row = document.createElement("label")
      row.className = "hd-sheet-inline-field"

      const lbl = document.createElement("span")
      lbl.className = "hd-sheet-inline-label"
      lbl.textContent = def.label

      const input = document.createElement("input")
      input.type = "text"
      input.className = "hd-sheet-inline-input"
      input.dataset.placeholder = def.placeholder
      input.value = String(this.yFields.get(def.key) || "")
      this.syncInputReadOnlyState(input, def.placeholder)

      input.addEventListener("input", () => {
        if (this.destroyed || this.readOnly) return
        this.ydoc.transact(() => {
          this.yFields.set(def.key, input.value)
        }, "local")
      })

      this.inputs.set(def.key, input)
      row.append(lbl, input)
      topGrid.appendChild(row)
    }

    const traitsGrid = document.createElement("div")
    traitsGrid.className = "hd-sheet-traits-grid"

    const leftCol = document.createElement("div")
    leftCol.className = "hd-sheet-col hd-sheet-col--left"
    for (const def of CHARACTER_LEFT_TRAITS) {
      leftCol.appendChild(this.createBlock(def, false, opts.createEditor))
    }

    const rightCol = document.createElement("div")
    rightCol.className = "hd-sheet-col hd-sheet-col--right"
    for (const def of CHARACTER_RIGHT_TRAITS) {
      rightCol.appendChild(this.createBlock(def, false, opts.createEditor))
    }

    traitsGrid.append(leftCol, rightCol)

    const bioWrap = document.createElement("div")
    bioWrap.className = "hd-sheet-bio"
    bioWrap.appendChild(this.createBlock(CHARACTER_BIO_FIELD, true, opts.createEditor))

    host.append(topGrid, traitsGrid, bioWrap)
    opts.container.appendChild(host)

    this.activeEditor = this.editors[0] || null

    const observer = (event: Y.YMapEvent<string>) => {
      if (this.destroyed || event.transaction.origin === "local") return
      event.keysChanged.forEach((key) => {
        const input = this.inputs.get(key)
        if (!input) return
        const nextVal = String(this.yFields.get(key) || "")
        if (input.value !== nextVal) {
          input.value = nextVal
        }
      })
    }
    this.yFields.observe(observer)
    this.unobserve = () => this.yFields.unobserve(observer)

    void opts.provider
  }

  private createBlock(
    def: SheetBlockFieldDef,
    isBio: boolean,
    createEditor: CharacterSheetOptions["createEditor"],
  ): HTMLElement {
    const block = document.createElement("div")
    block.className = `hd-sheet-block${isBio ? " is-bio" : ""}`

    const head = document.createElement("div")
    head.className = "hd-sheet-block-head"

    const icon = document.createElement("span")
    icon.className = "hd-sheet-block-icon"
    icon.innerHTML = def.iconSvg

    const title = document.createElement("span")
    title.className = "hd-sheet-block-title"
    title.textContent = def.label

    head.append(icon, title)

    if (isBio) {
      const quill = document.createElement("span")
      quill.className = "hd-sheet-block-quill"
      quill.innerHTML = QUILL_ICON_SVG
      head.appendChild(quill)
    }

    const editorEl = document.createElement("div")
    editorEl.className = `hd-notes-editor-surface hd-sheet-editor${isBio ? " hd-sheet-editor--bio" : ""}`

    const ed = createEditor({
      element: editorEl,
      field: def.key,
      placeholder: def.placeholder,
      onFocus: (focusedEditor) => {
        this.activeEditor = focusedEditor
        this.onActiveEditorChange?.(focusedEditor)
      },
      onUpdate: (updatedEditor) => {
        if (this.activeEditor === updatedEditor || updatedEditor.isFocused) {
          this.activeEditor = updatedEditor
          this.onActiveEditorChange?.(updatedEditor)
        }
      },
    })

    this.editors.push(ed)
    block.append(head, editorEl)
    return block
  }

  public getActiveEditor(): Editor | null {
    return this.activeEditor || this.editors[0] || null
  }

  private syncInputReadOnlyState(input: HTMLInputElement, placeholder: string): void {
    input.readOnly = this.readOnly
    input.disabled = this.readOnly
    input.tabIndex = this.readOnly ? -1 : 0
    input.placeholder = this.readOnly ? "" : placeholder
  }

  public setReadOnly(next: boolean): void {
    if (this.readOnly === next) return
    this.readOnly = next
    this.inputs.forEach((ctrl) => {
      this.syncInputReadOnlyState(ctrl, ctrl.dataset.placeholder || "")
    })
    for (const ed of this.editors) {
      if (ed.isEditable !== !next) {
        ed.setEditable(!next)
      }
    }
  }

  public destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.unobserve()
    for (const ed of this.editors) {
      ed.destroy()
    }
    this.editors.length = 0
    this.inputs.clear()
    this.activeEditor = null
  }
}
