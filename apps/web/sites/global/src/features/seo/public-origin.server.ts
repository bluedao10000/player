import { siteOrigin } from '../../site'

const { READER_PUBLIC_ORIGIN: configuredOrigin, NODE_ENV: environment } = process.env

function publicOrigin(value: string) {
  // Check the input before URL parsing can normalize away path components.
  const url = /^https:\/\/[^/?#@\\\s\u0000-\u001f\u007f]+\/?$/i.test(value)
    ? URL.parse(value)
    : null
  if (!url) throw new Error('READER_PUBLIC_ORIGIN must be a bare HTTPS origin')
  return url.origin
}

const localOrigin = environment === 'production' ? undefined : siteOrigin
export const readerPublicOrigin = configuredOrigin === undefined ? localOrigin : publicOrigin(configuredOrigin)
