import { createReaderApiHandler } from './reader-api-handler'
import { parseReaderApiSettings, type GlobalBindings } from './features/global/site.server'

type Env = GlobalBindings & { ASSETS: { fetch(request: Request): Promise<Response> } }

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const settings = parseReaderApiSettings(env, { requireHttpsKnowledgeOrigin: true })
    const url = new URL(request.url)
    const canonical = new URL(settings.siteOrigin)
    if (url.hostname === 'www.' + canonical.hostname) {
      url.protocol = canonical.protocol
      url.host = canonical.host
      // A host assignment without a port leaves the incoming port in place.
      url.port = canonical.port
      return new Response(null, { status: 308, headers: { Location: url.href } })
    }
    return createReaderApiHandler({ settings, bundledAsset: request => env.ASSETS.fetch(request) })(request)
  },
}
