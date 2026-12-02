import { QuartzTransformerPlugin } from "../../quartz/plugins/types"

const characterGalleryScript = `
function initCharacterGallery() {
  if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return;
  const articles = document.querySelectorAll("article.npc-gallery, article.pc-gallery");
  if (articles.length === 0) return;

  function isHeadingEl(el) {
    if (!el) return false;
    if (["H1", "H2", "H3", "H4", "H5", "H6"].includes(el.tagName)) return true;
    if (el.matches && (el.matches("[class*='el-h1'], [class*='el-h2'], [class*='el-h3'], [class*='el-h4'], [class*='el-h5'], [class*='el-h6']") || el.querySelector("h1, h2, h3, h4, h5, h6"))) {
      return true;
    }
    return false;
  }

  function getHeadingFromEl(el) {
    if (!el) return null;
    if (["H1", "H2", "H3", "H4", "H5", "H6"].includes(el.tagName)) return el;
    return el.querySelector ? el.querySelector("h1, h2, h3, h4, h5, h6") : null;
  }

  articles.forEach(article => {
    const isPC = article.classList.contains("pc-gallery");
    const headingSelector = isPC ? "h2, h3" : "h3";
    const headings = Array.from(article.querySelectorAll(headingSelector));
    if (headings.length === 0) return;

    headings.forEach(h => {
      if (h.closest(".npc-card")) return;

      // In Obsidian/Quartz-rendered HTML, headings might be wrapped in <div class="el-h3">
      let block = h;
      if (h.parentElement && h.parentElement !== article && (h.parentElement.matches("[class*='el-h']") || h.parentElement.children.length === 1)) {
        block = h.parentElement;
      }

      const items = [];
      const elementsToRemove = [];
      const descEls = [];

      let current = block.nextElementSibling;
      while (current && !isHeadingEl(current)) {
        if (current.classList.contains("npc-grid")) break;

        // Extract any description paragraphs inside current container (e.g. <div class="el-p"><p><em>Desc</em></p>...</div>)
        const paragraphs = Array.from(current.matches("p") ? [current] : current.querySelectorAll("p"));
        paragraphs.forEach(p => {
          if (!p.querySelector(".lightbox-wrapper, img")) {
            // HTML5 parser closes <p> on <div class="lightbox-wrapper">, leaving an empty <span class="internal-embed"> inside <p>
            p.querySelectorAll(".internal-embed").forEach(span => {
              if (!span.querySelector("img")) span.remove();
            });
            while (p.lastElementChild && p.lastElementChild.tagName === "BR") {
              p.lastElementChild.remove();
            }
            const txt = p.textContent.trim();
            if (txt.length > 0) {
              descEls.push(p);
            }
          }
        });

        let imgWrappers = [];
        if (current.matches(".lightbox-wrapper, img") || (current.matches(".internal-embed") && current.querySelector("img"))) {
          imgWrappers = [current];
        } else {
          // Query actual <img> elements so empty orphan <span class="internal-embed"> nodes
          // created by HTML5 <p>/<div> auto-closing are never counted as slides.
          const seen = new Set();
          Array.from(current.querySelectorAll("img")).forEach(img => {
            const wrapper = img.closest(".lightbox-wrapper") || img.closest(".internal-embed") || img;
            if (current.contains(wrapper) && !seen.has(wrapper)) {
              seen.add(wrapper);
              imgWrappers.push(wrapper);
            }
          });
        }

        if (imgWrappers.length > 0) {
          items.push(...imgWrappers);
          elementsToRemove.push(current);
        } else {
          const text = current.textContent.trim();
          if (text.length === 0 && current.children.length === 0) {
            elementsToRemove.push(current);
          } else if (text.length > 0 && paragraphs.length === 0) {
            descEls.push(current);
          }
        }

        current = current.nextElementSibling;
      }

      if (items.length === 0) return;

      elementsToRemove.forEach(el => {
        if (el && el.parentNode) el.remove();
      });

      let grid = block.previousElementSibling;
      if (!grid || !grid.classList.contains("npc-grid")) {
        grid = document.createElement("div");
        grid.className = "npc-grid";
        block.parentNode.insertBefore(grid, block);
      }

      const card = document.createElement("div");
      card.className = "npc-card";

      // Detect if in resting section (e.g. #адыхают) or companion section (e.g. #спутники)
      let isResting = false;
      let isCompanion = false;
      if (isPC) {
        let prev = grid.previousElementSibling;
        while (prev) {
          const hEl = getHeadingFromEl(prev);
          if (hEl && (hEl.tagName === "H1" || hEl.tagName === "H2")) {
            const id = (hEl.id || "").toLowerCase();
            const txt = (hEl.textContent || "").toLowerCase();
            if (id.includes("адыха") || id.includes("отдыха") || id.includes("запас") || txt.includes("адыха") || txt.includes("отдыха") || txt.includes("запас") || id.includes("reserve") || id.includes("rest")) {
              isResting = true;
            }
            if (id.includes("спутник") || txt.includes("спутник") || id.includes("companion") || id.includes("familiar") || txt.includes("фамильяр") || txt.includes("питомец")) {
              isCompanion = true;
            }
            break;
          }
          prev = prev.previousElementSibling;
        }
      }

      if (isCompanion) {
        grid.classList.add("companion-grid");
        card.classList.add("pc-companion");
      }

      if (isResting) {
        card.classList.add("pc-resting");
      }

      // Detect dead status (strike-through ~~name~~, <del>, <s>, or death keywords)
      let isDead = false;
      if (h.querySelector("del, s") || h.textContent.includes("~~") || h.textContent.includes("💀")) {
        isDead = true;
      } else if (descEls.some(el => el.querySelector("del, s") || el.textContent.includes("~~") || el.textContent.toLowerCase().includes("погиб") || el.textContent.toLowerCase().includes("мертв") || el.textContent.toLowerCase().includes("мёртв"))) {
        isDead = true;
      }

      if (isDead) {
        card.classList.add("is-dead");
        // Remove strikethrough tags so title remains clean and not crossed out
        h.querySelectorAll("del, s").forEach(del => {
          del.replaceWith(...del.childNodes);
        });
        if (h.innerHTML.includes("~~")) {
          h.innerHTML = h.innerHTML.replace(/~~(.*?)~~/g, "$1");
        }
      }

      if (items.length === 1) {
        const portraitBox = document.createElement("div");
        portraitBox.className = "npc-portrait";
        portraitBox.appendChild(items[0]);
        card.appendChild(portraitBox);
      } else {
        const carousel = document.createElement("div");
        carousel.className = "npc-carousel";

        items.forEach((item, idx) => {
          item.classList.add("carousel-slide");
          if (idx === 0) {
            item.classList.add("active");
          } else {
            item.classList.remove("active");
          }
          carousel.appendChild(item);
        });

        let currentIdx = 0;

        const controls = document.createElement("div");
        controls.className = "carousel-controls";

        const prevBtn = document.createElement("button");
        prevBtn.className = "carousel-arrow prev";
        prevBtn.innerHTML = "&#8249;";
        prevBtn.setAttribute("type", "button");
        prevBtn.setAttribute("aria-label", "Предыдущее");

        const badge = document.createElement("span");
        badge.className = "carousel-badge";
        badge.textContent = "1 / " + items.length;

        const nextBtn = document.createElement("button");
        nextBtn.className = "carousel-arrow next";
        nextBtn.innerHTML = "&#8250;";
        nextBtn.setAttribute("type", "button");
        nextBtn.setAttribute("aria-label", "Следующее");

        function updateSlide(newIdx) {
          items[currentIdx].classList.remove("active");
          currentIdx = (newIdx + items.length) % items.length;
          items[currentIdx].classList.add("active");
          badge.textContent = (currentIdx + 1) + " / " + items.length;
        }

        prevBtn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          updateSlide(currentIdx - 1);
        });

        nextBtn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          updateSlide(currentIdx + 1);
        });

        controls.appendChild(prevBtn);
        controls.appendChild(badge);
        controls.appendChild(nextBtn);

        carousel.appendChild(controls);
        card.appendChild(carousel);
      }

      const anchor = h.querySelector("a[role='anchor']");
      if (anchor) anchor.remove();
      h.querySelectorAll(".heading-collapse-indicator, .svg-icon, .right-triangle").forEach(el => el.remove());

      card.appendChild(h);

      descEls.forEach(el => {
        el.className = "npc-desc";
        card.appendChild(el);
      });

      if (block !== h && block.parentNode) {
        block.remove();
      }

      grid.appendChild(card);
    });
  });
}

document.addEventListener("DOMContentLoaded", initCharacterGallery);
document.addEventListener("nav", initCharacterGallery);
if (document.readyState !== "loading") {
  initCharacterGallery();
}
`

export const CharacterGallery: QuartzTransformerPlugin = () => {
  return {
    name: "CharacterGallery",
    externalResources() {
      return {
        js: [
          {
            script: characterGalleryScript,
            loadTime: "afterDOMReady",
            contentType: "inline",
          },
        ],
      }
    },
  }
}
