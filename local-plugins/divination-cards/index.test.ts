import assert from "node:assert/strict"
import { describe, it } from "node:test"
import type { Element, ElementContent, Root } from "hast"
import {
  detectMajorMeta,
  extractDeckFromTree,
  parseEmblemBullet,
  parseEmblemDescription,
  transformDivinationTree,
} from "./index"

function h(
  tagName: string,
  properties: Record<string, unknown> = {},
  children: ElementContent[] = [],
): Element {
  return { type: "element", tagName, properties: properties as Element["properties"], children }
}

function txt(value: string): ElementContent {
  return { type: "text", value }
}

describe("divination-cards parsing helpers", () => {
  it("detects major emblem keys and falls back cleanly", () => {
    assert.equal(detectMajorMeta("Кровь").key, "blood")
    assert.equal(detectMajorMeta("Пустота").key, "void")
    assert.equal(detectMajorMeta("Твердыня").key, "earth")
    assert.equal(detectMajorMeta("Неизвестная").key, "default")
  })

  it("parses emblem descriptions and bullets", () => {
    assert.deepEqual(parseEmblemDescription("(красная) — символ крови и страсти"), {
      color: "красная",
      meaning: "символ крови и страсти",
    })
    assert.deepEqual(parseEmblemDescription("только смысл"), {
      color: "",
      meaning: "только смысл",
    })

    assert.deepEqual(parseEmblemBullet("Ключ — открытие тайн"), {
      name: "Ключ",
      color: "",
      meaning: "открытие тайн",
    })
    assert.deepEqual(parseEmblemBullet("Луна (серебряная) — сны и иллюзии"), {
      name: "Луна",
      color: "серебряная",
      meaning: "сны и иллюзии",
    })
  })
})

describe("divination-cards HAST deck extraction & transforms", () => {
  it("transforms major/minor emblem sections into grids and extracts index entries", () => {
    const tree: Root = {
      type: "root",
      children: [
        h("h1", { id: "эмблемы" }, [txt("Эмблемы")]),
        h("h2", { id: "старшие" }, [txt("Старшие Эмблемы")]),
        h("h3", { id: "кровь" }, [txt("Кровь")]),
        h("p", {}, [txt("(красная) — жизненная сила")]),
        h("h2", { id: "младшие" }, [txt("Младшие Эмблемы")]),
        h("h3", { id: "кубок" }, [txt("Кубок")]),
        h("p", {}, [txt("сосуд судьбы")]),
      ],
    }

    const deck = extractDeckFromTree(tree)
    assert.equal(deck.major.length, 1)
    assert.equal(deck.major[0].name, "Кровь")
    assert.equal(deck.major[0].color, "красная")
    assert.equal(deck.minor.length, 1)
    assert.equal(deck.minor[0].name, "Кубок")

    const transformed = transformDivinationTree(tree, deck)
    const majorGrid = transformed.children.find(
      (c): c is Element =>
        c.type === "element" &&
        Array.isArray(c.properties?.className) &&
        c.properties.className.includes("major-emblems-grid"),
    )
    const minorGrid = transformed.children.find(
      (c): c is Element =>
        c.type === "element" &&
        Array.isArray(c.properties?.className) &&
        c.properties.className.includes("minor-emblems-grid"),
    )
    assert.ok(majorGrid)
    assert.ok(minorGrid)
    assert.equal((majorGrid.children[0] as Element).properties?.["data-major"], "blood")
  })

  it("transforms reading headings into cards padded to 4 tarot cards with mystery cards", () => {
    const readingTree: Root = {
      type: "root",
      children: [
        h("h3", { id: "кто-виновен" }, [
          txt("Кто виновен?"),
          h("a", { role: "anchor", href: "#кто-виновен" }, [txt("#")]),
        ]),
        { type: "text", value: "\n" },
        h("p", {}, [txt("Точность: высокая")]),
        { type: "text", value: "\n" },
        h("ul", {}, [h("li", {}, [txt("Кровь - Кубок")]), h("li", {}, [txt("Солнце - Корона")])]),
      ],
    }

    const deck = {
      major: [
        { id: "кровь", name: "Кровь", color: "красная", meaning: "Жизнь" },
        { id: "солнце", name: "Солнце", color: "золотая", meaning: "Свет" },
      ],
      minor: [{ id: "кубок", name: "Кубок", color: "", meaning: "Сосуд" }],
    }

    const out = transformDivinationTree(readingTree, deck)
    const listWrap = out.children.find(
      (c): c is Element =>
        c.type === "element" &&
        Array.isArray(c.properties?.className) &&
        c.properties.className.includes("divination-readings-list"),
    )
    assert.ok(listWrap)
    const readingCard = listWrap.children[0] as Element
    assert.equal(readingCard.properties?.["data-target-card"], "true")
    assert.equal(readingCard.properties?.["data-anchor-id"], "кто-виновен")
    assert.equal(
      readingCard.properties?.["data-copy-text"],
      "Кто виновен?\nТочность: высокая\n- Кровь - Кубок\n- Солнце - Корона\n- Карта тайны\n- Карта тайны",
    )

    const spread = readingCard.children.find(
      (c): c is Element =>
        c.type === "element" &&
        Array.isArray(c.properties?.className) &&
        c.properties.className.includes("divination-spread"),
    )
    assert.ok(spread)
    assert.equal(spread.children.length, 4)
    assert.equal((spread.children[0] as Element).properties?.["data-major"], "blood")
    assert.equal((spread.children[2] as Element).properties?.["data-mystery"], "true")
    assert.equal((spread.children[3] as Element).properties?.["data-mystery"], "true")
  })
})
