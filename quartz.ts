import { loadQuartzConfig, loadQuartzLayout } from "./quartz/plugins/loader/config-loader"
import { CharacterGallery, CharacterGalleryEmitter } from "./local-plugins/character-gallery"
import { NoIndex, RobotsTxt } from "./local-plugins/no-index"
import { DivinationCards, DivinationEmitter } from "./local-plugins/divination-cards"
import { TargetHighlight } from "./local-plugins/target-highlight"
import { CollabNotes, CollabNotesEmitter } from "./local-plugins/collab-notes"
import {
  ImageOptimize,
  ImageOptimizeEmitter,
  type ImageOptimizeOptions,
} from "./local-plugins/image-optimize"

// Режим полного разрешения в лайтбоксе: "webp" (WebP q95) или "original" (сырой PNG/JPG)
const imageOptimizeOptions: ImageOptimizeOptions = {
  fullMode: "webp",
}

const config = await loadQuartzConfig()
config.plugins.transformers.push(
  TargetHighlight(),
  ImageOptimize(imageOptimizeOptions),
  CharacterGallery(),
  NoIndex(),
  DivinationCards(),
  CollabNotes(),
)
const assetsIdx = config.plugins.emitters.findIndex((e) => e.name === "Assets")
const baseAssets = assetsIdx >= 0 ? config.plugins.emitters.splice(assetsIdx, 1)[0] : undefined
config.plugins.emitters.push(
  ImageOptimizeEmitter({ ...imageOptimizeOptions, baseAssets }),
  CharacterGalleryEmitter(),
  RobotsTxt(),
  DivinationEmitter(),
  CollabNotesEmitter(),
)
export default config
export const layout = await loadQuartzLayout()
