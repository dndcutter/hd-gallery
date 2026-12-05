import { loadQuartzConfig, loadQuartzLayout } from "./quartz/plugins/loader/config-loader"
import { CharacterGallery, CharacterGalleryEmitter } from "./local-plugins/character-gallery"
import { NoIndex, RobotsTxt } from "./local-plugins/no-index"
import { DivinationCards, DivinationEmitter } from "./local-plugins/divination-cards"
import { TargetHighlight } from "./local-plugins/target-highlight"

const config = await loadQuartzConfig()
config.plugins.transformers.push(TargetHighlight(), CharacterGallery(), NoIndex(), DivinationCards())
config.plugins.emitters.push(CharacterGalleryEmitter(), RobotsTxt(), DivinationEmitter())
export default config
export const layout = await loadQuartzLayout()
