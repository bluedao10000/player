import { createReaderApiHandler } from './reader-api-handler'
import { parseFullSiteSettings, parseReaderApiSettings, type GlobalBindings } from './features/global/site.server'
import { fullSite, type WorkerAssets } from './full-site-worker'
import { imageOrigin } from './lib/images'
import { siteOrigin } from './site'

type Env = GlobalBindings & { ASSETS: WorkerAssets }

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const settings = env.FOLIO_WORKER_FULL_SITE === 'true'
      ? parseFullSiteSettings(env) : parseReaderApiSettings(env, { requireHttpsKnowledgeOrigin: true })
    const url = new URL(request.url)
    const canonical = new URL(settings.siteOrigin)
    if (url.hostname === 'www.' + canonical.hostname) {
      url.protocol = canonical.protocol
      url.host = canonical.host
      // A host assignment without a port leaves the incoming port in place.
      url.port = canonical.port
      return new Response(null, { status: 308, headers: { Location: url.href } })
    }
    if ('wechatEnabled' in settings) {
      if (settings.siteOrigin !== siteOrigin || settings.imageOrigin !== imageOrigin) {
        throw new Error('Full-site SITE_URL and GLOBAL_IMAGE_ORIGIN must match the SPA and Worker build origins')
      }
      return fullSite(request, url, settings, env.ASSETS)
    }
    return createReaderApiHandler({ settings, bundledAsset: request => env.ASSETS.fetch(request) })(request)
  },
}
