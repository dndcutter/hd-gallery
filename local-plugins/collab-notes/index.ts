import fs from "fs"
import path from "path"
import { build as esbuild } from "esbuild"
import { QuartzEmitterPlugin, QuartzTransformerPlugin } from "../../quartz/plugins/types"
import { write } from "../../quartz/plugins/emitters/helpers"
import { FilePath, FullSlug, joinSegments } from "../../quartz/util/path"

const pluginDir = path.resolve(process.cwd(), "local-plugins", "collab-notes")
const stylesCSS = fs.readFileSync(path.join(pluginDir, "styles.css"), "utf8")
const buildVersion = Date.now().toString(36)

const collabNotesLoaderScript = `
(function () {
  if (typeof window === "undefined" || typeof document === "undefined") return;

  const BUNDLE_VERSION = "${buildVersion}";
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

  function initCollabNotesPage() {
    cleanupCurrent();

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
      return {
        css: [
          {
            inline: true,
            content: stylesCSS,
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

export const CollabNotesEmitter: QuartzEmitterPlugin = () => {
  const bundleClient = async (
    ctx: Parameters<QuartzEmitterPlugin>[0] extends never ? never : any,
  ): Promise<FilePath[]> => {
    const entryPoint = path.join(pluginDir, "client.ts")
    const virtualOutDir = path.join(pluginDir, ".esbuild-out")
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
      throw new Error("CollabNotesEmitter failed to bundle client.ts")
    }

    const cssOutput = result.outputFiles?.find((f) => f.path.endsWith(".css"))?.text ?? ""

    const emitted: FilePath[] = []
    emitted.push(
      await write({
        ctx,
        slug: "static/collab-notes" as FullSlug,
        ext: ".js",
        content: jsOutput,
      }),
    )
    emitted.push(
      await write({
        ctx,
        slug: "static/collab-notes" as FullSlug,
        ext: ".css",
        content: cssOutput,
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
      const target = joinSegments(ctx.argv.output, "static/collab-notes.js")
      if (fs.existsSync(target)) {
        return []
      }
      return bundleClient(ctx)
    },
  }
}
