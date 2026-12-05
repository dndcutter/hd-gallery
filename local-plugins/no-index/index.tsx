import { QuartzEmitterPlugin, QuartzTransformerPlugin } from "../../quartz/plugins/types"
import { write } from "../../quartz/plugins/emitters/helpers"
import { FilePath, FullSlug } from "../../quartz/util/path"

export const NoIndex: QuartzTransformerPlugin = () => {
  return {
    name: "NoIndex",
    externalResources() {
      return {
        additionalHead: [
          <meta
            key="robots"
            name="robots"
            content="noindex, nofollow, noarchive, noimageindex"
          />,
          <meta
            key="googlebot"
            name="googlebot"
            content="noindex, nofollow, noarchive, noimageindex"
          />,
        ],
      }
    },
  }
}

export const RobotsTxt: QuartzEmitterPlugin = () => {
  const emitRobots = async (ctx: Parameters<QuartzEmitterPlugin>[0] extends never ? never : any): Promise<FilePath[]> => {
    const out = await write({
      ctx,
      slug: "robots" as FullSlug,
      ext: ".txt",
      content: "User-agent: *\nDisallow: /\n",
    })
    return [out]
  }

  return {
    name: "RobotsTxt",
    emit: (ctx) => emitRobots(ctx),
    partialEmit: (ctx) => emitRobots(ctx),
  }
}
