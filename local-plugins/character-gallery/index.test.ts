import assert from "node:assert/strict"
import { describe, it } from "node:test"
import type { Element, ElementContent, Root } from "hast"
import {
  applyGalleryPortraitPositions,
  buildAliasPattern,
  buildMatchPattern,
  buildPhrasePattern,
  declineToken,
  declineWord,
  extractAliasesFromMarkdown,
  extractCharactersFromGallery,
  parsePortraitPosition,
  transformCharacterGalleryTree,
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

describe("character-gallery inflections & patterns", () => {
  it("declines feminine, masculine, soft-sign, and uninflected Russian words", () => {
    const maryRe = new RegExp(`^${declineWord("мария")}$`, "i")
    assert.ok(maryRe.test("Марии"))
    assert.ok(maryRe.test("Марией"))

    const masterRe = new RegExp(`^${declineWord("каин")}$`, "i")
    assert.ok(masterRe.test("Каину"))
    assert.ok(masterRe.test("Каином"))

    const foxRe = new RegExp(`^${declineWord("лисья")}$`, "i")
    assert.ok(foxRe.test("лисьей"))

    assert.equal(declineWord("отис") !== "отис", true)
    assert.equal(declineWord("кио"), "кио")
  })

  it("handles hyphenated tokens and exact aliases", () => {
    const hyphenRe = new RegExp(`^${declineToken("аль-кадат")}$`, "i")
    assert.ok(hyphenRe.test("аль"))
    assert.ok(hyphenRe.test("аль-кадату"))

    const phrase = buildPhrasePattern("Азимар Аль Кадат")
    assert.ok(phrase)
    const phraseRe = new RegExp(`^${phrase}$`, "i")
    assert.ok(phraseRe.test("Азимара Аль Кадата"))

    assert.equal(buildAliasPattern("Серый Ворон!"), "серый\\s+ворон")
    const match = buildMatchPattern("Каин Нод💀", ["Странник!"])
    assert.ok(match)
    assert.ok(new RegExp(`^(?:${match})$`, "i").test("странник"))
    assert.equal(buildMatchPattern("Духи"), null)
  })

  it("extracts %%aliases:...%% comments per heading while skipping code blocks", () => {
    const md = [
      "### [[Каин Нод]]",
      "%% aliases: Слепой; Резчик! %%",
      "",
      "```md",
      "### Игнорируемый",
      "%% aliases: Фейк %%",
      "```",
      "",
      "## Отис",
      "%% aliases: Часовой %%",
    ].join("\n")

    const npcAliases = extractAliasesFromMarkdown(md, false)
    assert.deepEqual(npcAliases.get("каин нод"), ["Слепой", "Резчик!"])
    assert.equal(npcAliases.has("отис"), false)
    assert.equal(npcAliases.has("игнорируемый"), false)

    const pcAliases = extractAliasesFromMarkdown(md, true)
    assert.deepEqual(pcAliases.get("отис"), ["Часовой"])
  })
})

describe("transformCharacterGalleryTree", () => {
  it("builds NPC grids, carousels, and dead-card markers in HAST", () => {
    const tree: Root = {
      type: "root",
      children: [
        h("h3", { id: "вдова" }, [h("del", {}, [txt("Вдова")])]),
        h("p", {}, [h("img", { src: "../cache/widow-1.webp", alt: "w1" })]),
        h("p", {}, [h("img", { src: "../cache/widow-2.webp", alt: "w2" })]),
        h("p", {}, [txt("Призрак башни")]),
      ],
    }

    transformCharacterGalleryTree(tree, false)
    assert.equal(tree.children.length, 1)
    const grid = tree.children[0] as Element
    assert.deepEqual(grid.properties?.className, ["npc-grid"])
    assert.equal(grid.children.length, 1)

    const card = grid.children[0] as Element
    assert.deepEqual(card.properties?.className, ["npc-card", "is-dead"])
    assert.equal(card.properties?.["data-target-card"], "true")
    assert.equal(card.properties?.["data-anchor-id"], "вдова")

    const carousel = card.children[0] as Element
    assert.deepEqual(carousel.properties?.className, ["npc-carousel"])
    const slides = carousel.children.filter(
      (c): c is Element =>
        c.type === "element" &&
        Array.isArray(c.properties?.className) &&
        c.properties.className.includes("carousel-slide"),
    )
    assert.equal(slides.length, 2)
  })

  it("applies PC companion-grid and pc-resting classes based on section headings", () => {
    const tree: Root = {
      type: "root",
      children: [
        h("h1", { id: "спутники" }, [txt("Спутники")]),
        h("h2", { id: "аргос" }, [txt("Аргос")]),
        h("p", {}, [h("img", { src: "../cache/argus-portrait.webp" })]),
        h("h1", { id: "персонажи-в-запасе" }, [txt("Персонажи в запасе")]),
        h("h2", { id: "отис" }, [txt("Отис")]),
        h("p", {}, [h("img", { src: "../cache/otis-portrait.webp" })]),
      ],
    }

    transformCharacterGalleryTree(tree, true)
    const grids = tree.children.filter(
      (c): c is Element => c.type === "element" && c.tagName === "div",
    )
    assert.equal(grids.length, 2)
    assert.deepEqual(grids[0].properties?.className, ["npc-grid", "companion-grid"])
    assert.deepEqual(grids[1].properties?.className, ["npc-grid"])

    const restingCard = grids[1].children[0] as Element
    assert.deepEqual(restingCard.properties?.className, ["npc-card", "pc-resting"])
  })

  it("parses numeric portrait crop focal positions and applies --portrait-pos to cards, carousels, and character entries", () => {
    assert.deepEqual(parsePortraitPosition("0%"), { objectPosition: "50% 0%", cleanAlt: "" })
    assert.deepEqual(parsePortraitPosition("85%"), { objectPosition: "50% 85%", cleanAlt: "" })
    assert.deepEqual(parsePortraitPosition("100%"), { objectPosition: "50% 100%", cleanAlt: "" })
    assert.deepEqual(parsePortraitPosition("8h"), { objectPosition: "50% 80%", cleanAlt: "" })
    assert.deepEqual(parsePortraitPosition("8.5h"), { objectPosition: "50% 85%", cleanAlt: "" })
    assert.deepEqual(parsePortraitPosition("10h"), { objectPosition: "50% 100%", cleanAlt: "" })
    assert.deepEqual(parsePortraitPosition("30% 85%"), { objectPosition: "30% 85%", cleanAlt: "" })
    assert.deepEqual(parsePortraitPosition("3w 8h"), { objectPosition: "30% 80%", cleanAlt: "" })
    assert.deepEqual(parsePortraitPosition("Великая тенепасть|90%"), {
      objectPosition: "50% 90%",
      cleanAlt: "Великая тенепасть",
    })
    assert.equal(parsePortraitPosition("низ"), null)
    assert.equal(parsePortraitPosition("bottom"), null)
    assert.equal(parsePortraitPosition("центр"), null)
    assert.equal(parsePortraitPosition("верх"), null)
    assert.equal(parsePortraitPosition("лево низ"), null)
    assert.equal(parsePortraitPosition("cache/great-shadowmaw.webp"), null)
    assert.equal(parsePortraitPosition("Портрет леди Вивесны"), null)
    assert.equal(parsePortraitPosition("24h"), null)

    const imgEl = h("img", {
      src: "../cache/great-shadowmaw.webp",
      alt: "90%",
      "data-alt": "90%",
    })
    const tree: Root = {
      type: "root",
      children: [
        h("h3", { id: "великая-тенепасть" }, [txt("Великая тенепасть")]),
        h("p", {}, [
          h(
            "span",
            {
              className: ["internal-embed", "image-embed"],
              src: "great-shadowmaw.png",
              alt: "90%",
            },
            [h("div", { className: ["lightbox-wrapper"] }, [imgEl])],
          ),
        ]),
      ],
    }

    const chars = extractCharactersFromGallery(tree, "персонажи/npc", false)
    assert.equal(chars.length, 1)
    assert.equal(chars[0].img, "cache/great-shadowmaw.webp")
    assert.equal(chars[0].imgPos, "50% 90%")

    // Idempotent when transformCharacterGalleryTree runs after extractCharactersFromGallery
    applyGalleryPortraitPositions(tree)
    transformCharacterGalleryTree(tree, false)

    assert.equal(imgEl.properties?.style, "--portrait-pos: 50% 90%;")
    assert.equal(imgEl.properties?.["data-portrait-pos"], "50% 90%")
    assert.equal(imgEl.properties?.alt, "")
    assert.equal(imgEl.properties?.["data-alt"], "")
  })
})
