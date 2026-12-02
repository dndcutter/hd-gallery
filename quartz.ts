import { loadQuartzConfig, loadQuartzLayout } from "./quartz/plugins/loader/config-loader"
import { CharacterGallery, CharacterGalleryEmitter } from "./local-plugins/character-gallery"

const config = await loadQuartzConfig()
config.plugins.transformers.push(CharacterGallery())
config.plugins.emitters.push(CharacterGalleryEmitter())
export default config
export const layout = await loadQuartzLayout()
