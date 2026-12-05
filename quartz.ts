import { loadQuartzConfig, loadQuartzLayout } from "./quartz/plugins/loader/config-loader"
import { CharacterGallery, CharacterGalleryEmitter } from "./local-plugins/character-gallery"
import { NoIndex, RobotsTxt } from "./local-plugins/no-index"

const config = await loadQuartzConfig()
config.plugins.transformers.push(CharacterGallery(), NoIndex())
config.plugins.emitters.push(CharacterGalleryEmitter(), RobotsTxt())
export default config
export const layout = await loadQuartzLayout()
