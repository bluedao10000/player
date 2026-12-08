function parseOrigin(value: string, setting: string) {
  const url = new URL(value)
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) {
    throw new Error(setting + ' must be an HTTP(S) origin')
  }
  return url.origin
}

export function globalSiteOrigin() {
  return parseOrigin(process.env.SITE_URL ?? 'https://global.folio.example', 'SITE_URL')
}

export function globalImageOrigin() {
  const value = process.env.GLOBAL_IMAGE_ORIGIN
  return value ? parseOrigin(value, 'GLOBAL_IMAGE_ORIGIN') : undefined
}
