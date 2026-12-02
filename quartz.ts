import { loadQuartzConfig, loadQuartzLayout } from "./quartz/plugins/loader/config-loader"
import { CharacterGallery } from "./local-plugins/character-gallery"

const config = await loadQuartzConfig()
config.plugins.transformers.push(CharacterGallery())
export default config
export const layout = await loadQuartzLayout()
