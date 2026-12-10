import { siteOrigin } from '../../site'

const configuredOrigin = process.env.READER_PUBLIC_ORIGIN
const fallbackOrigin = process.env.NODE_ENV === 'production' ? undefined : siteOrigin

function publicOrigin(value: string) {
  // Check the input before URL parsing can normalize away path components.
  const url = /^https:\/\/[^/?#@\\\s\u0000-\u001f\u007f]+\/?$/i.test(value)
    ? URL.parse(value)
    : null
  if (!url) throw new Error('READER_PUBLIC_ORIGIN must be a bare HTTPS origin')
  return url.origin
}

export const readerPublicOrigin = configuredOrigin === undefined
  ? fallbackOrigin
  : publicOrigin(configuredOrigin)
