import assert from "node:assert/strict"
import { describe, it } from "node:test"
import * as Y from "yjs"
import { buildZipBlob, encodeMarkdownPath, yDocToMarkdown } from "./backup-export"

describe("collab-notes backup export", () => {
  it("encodes spaces, non-ASCII segments, and parentheses in Markdown paths", () => {
    assert.equal(
      encodeMarkdownPath("assets/board (v1)/рис 1.png"),
      "assets/board%20(v1)/%D1%80%D0%B8%D1%81%201.png",
    )
  })

  it("renders headings, lists, callouts, and code blocks with dynamic backtick fences", () => {
    const ydoc = new Y.Doc()
    const frag = ydoc.getXmlFragment("default")

    const heading = new Y.XmlElement("heading")
    heading.setAttribute("level", 2 as unknown as string)
    heading.insert(0, [new Y.XmlText("Раздел")])

    const callout = new Y.XmlElement("callout")
    callout.setAttribute("type", "warning")
    callout.setAttribute("title", "Осторожно")
    callout.setAttribute("fold", "closed")
    const calloutPara = new Y.XmlElement("paragraph")
    calloutPara.insert(0, [new Y.XmlText("Тайная угроза")])
    callout.insert(0, [calloutPara])

    const bullets = new Y.XmlElement("bulletList")
    const li = new Y.XmlElement("listItem")
    const liPara = new Y.XmlElement("paragraph")
    liPara.insert(0, [new Y.XmlText("Улика 1")])
    li.insert(0, [liPara])
    bullets.insert(0, [li])

    const codeBlock = new Y.XmlElement("codeBlock")
    codeBlock.setAttribute("language", "md")
    codeBlock.insert(0, [new Y.XmlText("```ts\nconst x = 1\n```")])

    frag.insert(0, [heading, callout, bullets, codeBlock])

    const md = yDocToMarkdown(ydoc, "Заголовок", "note", "../assets", {
      nextAssetPath: () => "assets/test.png",
    })

    assert.match(md, /^# Заголовок\n/)
    assert.match(md, /## Раздел/)
    assert.match(md, /> \[!warning\]- Осторожно\n> Тайная угроза/)
    assert.match(md, /- Улика 1/)
    assert.match(md, /````md\n```ts\nconst x = 1\n```\n````/)
  })

  it("builds a valid stored ZIP blob with UTF-8 filenames and EOCD trailer", async () => {
    const blob = buildZipBlob([
      { path: "общие/заметка.md", data: "# Привет\nТекст\n" },
      { path: "bin/raw.bin", data: new Uint8Array([1, 2, 3, 4]) },
    ])

    const bytes = new Uint8Array(await blob.arrayBuffer())
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

    // Local file header signature PK\x03\x04
    assert.equal(dv.getUint32(0, true), 0x04034b50)
    // EOCD signature PK\x05\x06 at the end (no archive comment => last 22 bytes)
    assert.equal(dv.getUint32(bytes.length - 22, true), 0x06054b50)
    // Total entries count == 2
    assert.equal(dv.getUint16(bytes.length - 12, true), 2)

    const text = new TextDecoder().decode(bytes)
    assert.ok(text.includes("общие/заметка.md"))
    assert.ok(text.includes("# Привет\nТекст\n"))
  })
})
