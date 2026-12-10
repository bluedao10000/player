import { httpsOrigin } from '../../lib/https-origin'

export type GlobalBindings = Partial<Record<
  'SITE_URL' | 'KNOWLEDGE_API_URL' | 'GLOBAL_CONTENT_API_URL' | 'GLOBAL_IMAGE_ORIGIN' |
  'FOLIO_GLOBAL_PUBLIC_ONLY' | 'FOLIO_GLOBAL_READER' | 'WALLET_CHAIN_ID' | 'GLOBAL_TEST_PAYMENT_ENABLED' |
  'FOLIO_WORKER_FULL_SITE' | 'FOLIO_WORKER_WECHAT' | 'FOLIO_LOCALE_ROUTING' | 'FOLIO_TRANSLATION_OVERLAY' |
  'FOLIO_SITEMAP_SUBREQUEST_BUDGET' | 'GLOBAL_RELAY_SECRET' | 'GOOGLE_CLIENT_ID' | 'GOOGLE_REDIRECT_URI',
  string
>>

function parseOrigin(value: string, setting: string) {
  const url = new URL(value)
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) {
    throw new Error(setting + ' must be an HTTP(S) origin')
  }
  return url.origin
}

export function parseFullSiteSettings(bindings: GlobalBindings) {
  if (bindings.FOLIO_GLOBAL_PUBLIC_ONLY === 'true' || bindings.FOLIO_GLOBAL_READER === 'true') {
    throw new Error('Full-site Worker mode conflicts with Global public and Global reader modes')
  }
  if (bindings.FOLIO_WORKER_WECHAT !== 'false') {
    throw new Error('Full-site Worker requires FOLIO_WORKER_WECHAT=false')
  }
  const siteOrigin = httpsOrigin(bindings.SITE_URL, 'SITE_URL')
  const businessOrigin = httpsOrigin(bindings.KNOWLEDGE_API_URL, 'KNOWLEDGE_API_URL')
  const contentOrigin = bindings.GLOBAL_CONTENT_API_URL === undefined
    ? businessOrigin : httpsOrigin(bindings.GLOBAL_CONTENT_API_URL, 'GLOBAL_CONTENT_API_URL')
  const imageOrigin = httpsOrigin(bindings.GLOBAL_IMAGE_ORIGIN, 'GLOBAL_IMAGE_ORIGIN')
  const hostname = new URL(siteOrigin).hostname.replace(/\.$/, '')
  for (const origin of [businessOrigin, contentOrigin, imageOrigin]) {
    const host = new URL(origin).hostname.replace(/\.$/, '')
    if (host === hostname || host === 'www.' + hostname) {
      throw new Error('Full-site upstreams must use a different host from SITE_URL and its www alias')
    }
  }
  const budget = bindings.FOLIO_SITEMAP_SUBREQUEST_BUDGET ?? '50'
  if (!/^[1-9]\d*$/.test(budget) || !Number.isSafeInteger(Number(budget))) {
    throw new Error('FOLIO_SITEMAP_SUBREQUEST_BUDGET must be a positive safe integer')
  }
  return {
    siteOrigin, contentOrigin, businessOrigin, imageOrigin,
    sitePolicy: 'global' as const,
    relaySecret: bindings.GLOBAL_RELAY_SECRET,
    googleClientId: bindings.GOOGLE_CLIENT_ID ?? '',
    googleRedirectUri: bindings.GOOGLE_REDIRECT_URI ?? '',
    localeRouting: bindings.FOLIO_LOCALE_ROUTING === 'true',
    translationOverlay: bindings.FOLIO_TRANSLATION_OVERLAY === 'true',
    sitemapSubrequestBudget: Number(budget),
  }
}

export type FullSiteSettings = ReturnType<typeof parseFullSiteSettings>

export function globalSiteOrigin({ SITE_URL }: GlobalBindings = process.env) {
  return parseOrigin(SITE_URL ?? 'https://global.folio.example', 'SITE_URL')
}

export function globalImageOrigin({ GLOBAL_IMAGE_ORIGIN }: GlobalBindings = process.env) {
  return GLOBAL_IMAGE_ORIGIN ? parseOrigin(GLOBAL_IMAGE_ORIGIN, 'GLOBAL_IMAGE_ORIGIN') : undefined
}

// The standalone route helpers retain their own validation timing.
export function globalSettings({
  SITE_URL, KNOWLEDGE_API_URL, GLOBAL_CONTENT_API_URL, GLOBAL_IMAGE_ORIGIN,
  FOLIO_GLOBAL_PUBLIC_ONLY, FOLIO_GLOBAL_READER, WALLET_CHAIN_ID, GLOBAL_TEST_PAYMENT_ENABLED,
}: GlobalBindings = process.env) {
  const businessOrigin = KNOWLEDGE_API_URL ?? 'http://127.0.0.1:4322'
  const walletEnabled = WALLET_CHAIN_ID === '84532'
  return Object.freeze({
    globalEnabled: Boolean(SITE_URL),
    globalOnly: FOLIO_GLOBAL_PUBLIC_ONLY === 'true',
    globalReader: FOLIO_GLOBAL_READER === 'true',
    walletEnabled,
    testPaymentEnabled: walletEnabled && GLOBAL_TEST_PAYMENT_ENABLED === 'true',
    get siteOrigin() { return globalSiteOrigin({ SITE_URL }) },
    get imageOrigin() { return globalImageOrigin({ GLOBAL_IMAGE_ORIGIN }) },
    businessOrigin,
    contentOrigin: GLOBAL_CONTENT_API_URL ?? businessOrigin,
  })
}

export type GlobalSettings = ReturnType<typeof globalSettings>

export function parseReaderApiSettings(bindings: GlobalBindings, { requireHttpsKnowledgeOrigin = false } = {}): GlobalSettings {
  const settings = globalSettings(bindings)
  if (settings.globalOnly && !settings.globalEnabled) throw new Error('SITE_URL is required in Global public mode')
  const siteOrigin = settings.globalEnabled ? settings.siteOrigin : undefined
  const imageOrigin = settings.globalEnabled ? settings.imageOrigin : undefined
  if (settings.globalReader && (!settings.globalOnly || !siteOrigin?.startsWith('https://'))) {
    throw new Error('Global reader authentication requires Global public mode and an HTTPS SITE_URL')
  }
  let { businessOrigin, contentOrigin } = settings
  if (requireHttpsKnowledgeOrigin) {
    businessOrigin = bindings.KNOWLEDGE_API_URL ? parseOrigin(businessOrigin, 'KNOWLEDGE_API_URL') : ''
    if (!businessOrigin.startsWith('https://')) {
      throw new Error('An explicit HTTPS KNOWLEDGE_API_URL is required')
    }
    contentOrigin = bindings.GLOBAL_CONTENT_API_URL === undefined
      ? businessOrigin : parseOrigin(contentOrigin, 'GLOBAL_CONTENT_API_URL')
  }
  return Object.freeze({
    globalEnabled: settings.globalEnabled,
    globalOnly: settings.globalOnly,
    globalReader: settings.globalReader,
    walletEnabled: settings.walletEnabled,
    testPaymentEnabled: settings.testPaymentEnabled,
    siteOrigin: siteOrigin ?? globalSiteOrigin({}),
    imageOrigin,
    businessOrigin,
    contentOrigin,
  })
}
