import { QuartzTransformerPlugin } from "../../quartz/plugins/types"

const targetHighlightCSS = `
@keyframes hdTargetGlow {
  0%, 100% {
    border-color: var(--manor-gold);
    box-shadow: 0 0 0 2px rgba(212, 175, 55, 0.35), 0 0 20px rgba(212, 175, 55, 0.48);
  }
  50% {
    border-color: #f6dc84;
    box-shadow: 0 0 0 3px rgba(246, 220, 132, 0.65), 0 0 32px rgba(246, 220, 132, 0.82);
  }
}

.is-target-highlight {
  position: relative !important;
  border-color: #e6c15a !important;
  border-style: solid !important;
}

.is-target-highlight::after {
  content: "";
  position: absolute;
  inset: -2px;
  border-radius: inherit;
  border: 2px solid #e6c15a;
  pointer-events: none;
  z-index: 20;
  animation: hdTargetGlow 1.6s ease-in-out infinite;
}
`

const targetHighlightScript = `
(function () {
  if (typeof window === "undefined" || typeof document === "undefined") return;

  function focusTargetFromHash(explicitHash) {
    const rawHash = typeof explicitHash === "string" ? explicitHash : window.location.hash;
    if (!rawHash || rawHash === "#") return;

    let hashId = rawHash.replace(/^#/, "");
    try {
      hashId = decodeURIComponent(hashId);
    } catch {
      // Keep raw hashId if malformed encoding
    }
    const normalized = hashId.trim().toLowerCase();
    if (!normalized) return;

    const allTargets = Array.from(document.querySelectorAll("[data-target-card]"));
    const targetCard = allTargets.find(c => {
      const aid = (c.dataset.anchorId || c.dataset.charId || "").toLowerCase();
      if (aid === normalized) return true;
      const heading = c.querySelector("h2[id], h3[id]");
      return Boolean(heading && heading.id.toLowerCase() === normalized);
    });
    if (!targetCard) return;

    clearTimeout(window.__hdTargetHighlightTimer);
    document.querySelectorAll(".is-target-highlight").forEach(el => {
      if (el !== targetCard) el.classList.remove("is-target-highlight");
    });
    targetCard.classList.add("is-target-highlight");

    requestAnimationFrame(() => {
      targetCard.scrollIntoView({ behavior: "smooth", block: "center" });
    });

    window.__hdTargetHighlightTimer = setTimeout(() => {
      targetCard.classList.remove("is-target-highlight");
    }, 5000);
  }

  window.__hdFocusTarget = focusTargetFromHash;

  if (!window.__hdTargetHashBound) {
    window.__hdTargetHashBound = true;
    window.addEventListener("hashchange", () => focusTargetFromHash());
    document.addEventListener("click", (e) => {
      const a = e.target && e.target.closest ? e.target.closest("a[href*='#']") : null;
      if (!a) return;
      try {
        const url = new URL(a.href, window.location.href);
        if (url.pathname === window.location.pathname && url.hash) {
          setTimeout(() => focusTargetFromHash(url.hash), 0);
        }
      } catch {
        // Ignore invalid URL
      }
    });
    document.addEventListener("DOMContentLoaded", () => focusTargetFromHash());
    document.addEventListener("nav", () => focusTargetFromHash());
  }

  if (document.readyState !== "loading") {
    focusTargetFromHash();
  }
})();
`

/** Shared Quartz transformer providing unified animated anchor highlighting across card plugins. */
export const TargetHighlight: QuartzTransformerPlugin = () => {
  return {
    name: "TargetHighlight",
    externalResources() {
      return {
        css: [
          {
            inline: true,
            content: targetHighlightCSS,
          },
        ],
        js: [
          {
            script: targetHighlightScript,
            loadTime: "afterDOMReady",
            contentType: "inline",
          },
        ],
      }
    },
  }
}
