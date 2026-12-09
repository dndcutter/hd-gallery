import fs from "fs"
import path from "path"
import { build as esbuild } from "esbuild"
import { QuartzEmitterPlugin, QuartzTransformerPlugin } from "../../quartz/plugins/types"
import { write } from "../../quartz/plugins/emitters/helpers"
import { FilePath, FullSlug, joinSegments } from "../../quartz/util/path"

const pluginDir = path.resolve(process.cwd(), "local-plugins", "collab-notes")
const buildVersion = Date.now().toString(36)

function getLatestSourceMtimeMs(dirPath: string): number {
  let latest = 0
  if (!fs.existsSync(dirPath)) return latest
  const entries = fs.readdirSync(dirPath, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue
    const full = path.join(dirPath, entry.name)
    if (entry.isDirectory()) {
      const nested = getLatestSourceMtimeMs(full)
      if (nested > latest) latest = nested
    } else if (entry.isFile() && /\.(ts|tsx|css)$/i.test(entry.name)) {
      const mtime = fs.statSync(full).mtimeMs
      if (mtime > latest) latest = mtime
    }
  }
  return latest
}

const collabNotesLoaderScript = `
(function () {
  if (typeof window === "undefined" || typeof document === "undefined") return;

  const BUNDLE_VERSION = "${buildVersion}";
  window.__hdCollabBundleVersion = BUNDLE_VERSION;
  let loadPromise = null;
  let activeCleanup = null;

  function cleanupCurrent() {
    if (typeof activeCleanup === "function") {
      try {
        activeCleanup();
      } catch {}
      activeCleanup = null;
    }
  }

  function ensureStylesLoaded(staticUrl) {
    return new Promise((resolve) => {
      const existing = document.querySelector('link[data-hd-collab-css="true"]');
      if (existing) {
        existing.setAttribute("data-persist", "true");
        resolve();
        return;
      }
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = staticUrl + "collab-notes.css?v=" + BUNDLE_VERSION;
      link.dataset.hdCollabCss = "true";
      link.setAttribute("data-persist", "true");
      link.onload = () => resolve();
      link.onerror = () => resolve();
      document.head.appendChild(link);
    });
  }

  function ensureBundleLoaded() {
    const staticUrl = String(window.quartzStaticUrl || "/static/").replace(/\\/?$/, "/");
    window.EXCALIDRAW_ASSET_PATH = staticUrl + "excalidraw/";
    const cssPromise = ensureStylesLoaded(staticUrl);

    if (typeof window.__hdCollabNotesMount === "function") {
      return cssPromise;
    }
    if (loadPromise) return Promise.all([cssPromise, loadPromise]);

    const jsPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = staticUrl + "collab-notes.js?v=" + BUNDLE_VERSION;
      script.async = true;
      script.setAttribute("data-persist", "true");
      script.onload = () => resolve();
      script.onerror = (err) => reject(err);
      document.head.appendChild(script);
    });

    loadPromise = Promise.all([cssPromise, jsPromise]).catch((err) => {
      loadPromise = null;
      throw err;
    });
    return loadPromise;
  }

  function resolveNotesHref() {
    try {
      if (window.quartzStaticUrl) {
        return new URL("../" + encodeURIComponent("Заметки"), window.quartzStaticUrl).href;
      }
    } catch {}
    return "/" + encodeURIComponent("Заметки");
  }

  function ensureBookmarkButton() {
    if (!document.body) return;
    const isNotesPage = Boolean(document.querySelector("article.collab-notes-page"));
    const notesHref = resolveNotesHref();
    const sidebarLeft = document.querySelector(".page > #quartz-body > .sidebar.left");
    let btn = document.querySelector("a.hd-notes-bookmark");
    if (!btn) {
      btn = document.createElement("a");
      btn.className = "hd-notes-bookmark";
      btn.innerHTML =
        '<span class="hd-notes-bookmark-icon" aria-hidden="true">' +
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
        '<path d="M4.2 2.2h7.6a1 1 0 0 1 1 1v10.6L8 10.7l-4.8 3.1V3.2a1 1 0 0 1 1-1z"/>' +
        "</svg>" +
        "</span>" +
        '<span class="hd-notes-bookmark-label">Заметки</span>';
      btn.addEventListener("click", function (e) {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        const onNotes = Boolean(document.querySelector("article.collab-notes-page"));
        if (onNotes) {
          e.preventDefault();
          window.scrollTo({ top: 0, behavior: "smooth" });
          return;
        }
        if (typeof window.spaNavigate === "function") {
          e.preventDefault();
          try {
            window.spaNavigate(new URL(btn.href, window.location.href));
          } catch {
            window.location.assign(btn.href);
          }
        }
      });
    }

    if (sidebarLeft) {
      let slot = sidebarLeft.querySelector(":scope > .hd-notes-bookmark-slot");
      if (!slot) {
        slot = document.createElement("div");
        slot.className = "hd-notes-bookmark-slot";
        const explorer = sidebarLeft.querySelector(":scope > .explorer");
        if (explorer) {
          sidebarLeft.insertBefore(slot, explorer);
        } else {
          sidebarLeft.appendChild(slot);
        }
      }
      if (btn.parentElement !== slot) {
        slot.appendChild(btn);
      }
      btn.classList.remove("is-floating");
    } else {
      if (btn.parentElement !== document.body) {
        document.body.appendChild(btn);
      }
      btn.classList.add("is-floating");
    }

    btn.setAttribute("href", notesHref);
    btn.title = isNotesPage ? "Вы в разделе заметок" : "Открыть заметки партии";
    btn.setAttribute("aria-label", btn.title);
    btn.classList.toggle("is-current", isNotesPage);
  }

  function initCollabNotesPage() {
    cleanupCurrent();
    ensureBookmarkButton();

    const article = document.querySelector("article.collab-notes-page");
    if (!article) {
      document.body.classList.remove("hd-notes-fullscreen-open");
      try {
        window.sessionStorage.removeItem("hd-notes-fullscreen");
      } catch {}
      return;
    }

    let cancelled = false;
    const registerCancel = () => {
      cancelled = true;
      cleanupCurrent();
    };
    if (typeof window.addCleanup === "function") {
      window.addCleanup(registerCancel);
    }

    ensureBundleLoaded()
      .then(() => {
        if (cancelled) return;
        if (!document.body.contains(article)) return;
        if (typeof window.__hdCollabNotesMount === "function") {
          activeCleanup = window.__hdCollabNotesMount();
        }
      })
      .catch(() => {
        if (cancelled || !document.body.contains(article)) return;
        article.insertAdjacentHTML(
          "beforeend",
          '<p style="color:var(--manor-red)">Не удалось загрузить модуль совместных заметок.</p>'
        );
      });
  }

  if (!window.__hdCollabNotesBound) {
    window.__hdCollabNotesBound = true;
    document.addEventListener("DOMContentLoaded", initCollabNotesPage);
    document.addEventListener("nav", initCollabNotesPage);
  }

  if (document.readyState !== "loading") {
    initCollabNotesPage();
  }
})();
`

async function copyDirRecursive(srcDir: string, destDir: string): Promise<FilePath[]> {
  const emitted: FilePath[] = []
  await fs.promises.mkdir(destDir, { recursive: true })
  const entries = await fs.promises.readdir(srcDir, { withFileTypes: true })
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name)
    const destPath = path.join(destDir, entry.name)
    if (entry.isDirectory()) {
      const nested = await copyDirRecursive(srcPath, destPath)
      emitted.push(...nested)
    } else if (entry.isFile()) {
      await fs.promises.copyFile(srcPath, destPath)
      emitted.push(destPath as FilePath)
    }
  }
  return emitted
}

export const CollabNotes: QuartzTransformerPlugin = () => {
  return {
    name: "CollabNotes",
    externalResources() {
      const bookmarkCSS = fs.readFileSync(path.join(pluginDir, "bookmark.css"), "utf8")
      return {
        css: [
          {
            inline: true,
            content: bookmarkCSS,
          },
        ],
        js: [
          {
            script: collabNotesLoaderScript,
            loadTime: "afterDOMReady",
            contentType: "inline",
          },
        ],
      }
    },
  }
}

async function bundleEntry(
  entryFile: string,
  outBaseName: string,
): Promise<{ js: string; css: string }> {
  const entryPoint = path.join(pluginDir, entryFile)
  const virtualOutDir = path.join(pluginDir, `.esbuild-out-${outBaseName}`)
  const result = await esbuild({
    entryPoints: [entryPoint],
    outdir: virtualOutDir,
    bundle: true,
    write: false,
    minify: true,
    format: "iife",
    platform: "browser",
    target: ["es2020"],
    conditions: ["production", "browser", "module", "import"],
    define: {
      "process.env.NODE_ENV": '"production"',
    },
    loader: {
      ".woff2": "dataurl",
      ".woff": "dataurl",
      ".ttf": "dataurl",
      ".svg": "dataurl",
      ".png": "dataurl",
    },
    logLevel: "silent",
  })

  const jsOutput = result.outputFiles?.find((f) => f.path.endsWith(".js"))?.text
  if (!jsOutput) {
    throw new Error(`CollabNotesEmitter failed to bundle ${entryFile}`)
  }
  const cssOutput = result.outputFiles?.find((f) => f.path.endsWith(".css"))?.text ?? ""
  return { js: jsOutput, css: cssOutput }
}

export const CollabNotesEmitter: QuartzEmitterPlugin = () => {
  const bundleClient = async (
    ctx: Parameters<QuartzEmitterPlugin>[0] extends never ? never : any,
  ): Promise<FilePath[]> => {
    const [notesBundle, excalidrawBundle] = await Promise.all([
      bundleEntry("client.ts", "notes"),
      bundleEntry("excalidraw-entry.ts", "excalidraw"),
    ])

    const emitted: FilePath[] = []
    emitted.push(
      await write({
        ctx,
        slug: "static/collab-notes" as FullSlug,
        ext: ".js",
        content: notesBundle.js,
      }),
      await write({
        ctx,
        slug: "static/collab-notes" as FullSlug,
        ext: ".css",
        content: notesBundle.css,
      }),
      await write({
        ctx,
        slug: "static/collab-excalidraw" as FullSlug,
        ext: ".js",
        content: excalidrawBundle.js,
      }),
      await write({
        ctx,
        slug: "static/collab-excalidraw" as FullSlug,
        ext: ".css",
        content: excalidrawBundle.css,
      }),
    )

    const excalidrawFontsSrc = path.resolve(
      process.cwd(),
      "node_modules",
      "@excalidraw",
      "excalidraw",
      "dist",
      "prod",
      "fonts",
    )
    if (fs.existsSync(excalidrawFontsSrc)) {
      const excalidrawFontsDest = path.join(ctx.argv.output, "static", "excalidraw", "fonts")
      const fontFiles = await copyDirRecursive(excalidrawFontsSrc, excalidrawFontsDest)
      emitted.push(...fontFiles)
    }

    return emitted
  }

  return {
    name: "CollabNotesEmitter",
    emit: (ctx) => bundleClient(ctx),
    partialEmit: async (ctx) => {
      const targets = [
        joinSegments(ctx.argv.output, "static/collab-notes.js"),
        joinSegments(ctx.argv.output, "static/collab-notes.css"),
        joinSegments(ctx.argv.output, "static/collab-excalidraw.js"),
        joinSegments(ctx.argv.output, "static/collab-excalidraw.css"),
      ]
      if (targets.some((t) => !fs.existsSync(t))) {
        return bundleClient(ctx)
      }
      const oldestTargetMtime = Math.min(...targets.map((t) => fs.statSync(t).mtimeMs))
      const latestSourceMtime = getLatestSourceMtimeMs(pluginDir)
      if (latestSourceMtime > oldestTargetMtime) {
        return bundleClient(ctx)
      }
      return []
    },
  }
}
