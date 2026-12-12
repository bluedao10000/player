import { createHash, timingSafeEqual } from 'node:crypto'
import { explorationRequestAllowed, roleplayRequest } from '@anime/shared/exploration'

export const readerAuthPrefix = '/reader-auth/'
export const globalRelayHeader = 'X-Global-Relay-Secret'
export const globalVersionHeader = 'X-Global-Reader-Version'
export const globalVersion = '1'
export const googleAuthorization = 'https://accounts.google.com/o/oauth2/v2/auth'
export const googleCallbackPath = '/api/auth/google/callback'

const globalReads = new Set(['google/start', 'google/callback', 'payment-orders', 'paypal/orders'])
const globalWrites = new Set([
  'google/confirm-email', 'wallet/challenge', 'wallet/verify', 'wallet/link/challenge',
  'wallet/link/verify', 'wallet/unlink', 'payment-orders', 'paypal/orders',
])
const globalOnly = /^(?:google|wallet|payment-orders|paypal)(?:\/|$)/
const paymentOrder = /^payment-orders\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const paypalCapture = /^paypal\/orders\/[A-Z0-9]{1,36}\/capture$/
const sharedReads = new Set(['methods', 'state', 'membership', 'weekly-watches', 'weekly-follows'])
const sharedWrites = new Set(['analytics', 'companion-exposure', 'code', 'verify', 'logout', 'merge', 'bookmark', 'progress', 'email/link', 'weekly-follows'])

export function readerAuthAction(pathname: string) {
  if (!pathname.startsWith(readerAuthPrefix)) return ''
  const path = pathname.slice(readerAuthPrefix.length)
  return /[%\\\x00-\x1f\x7f]/.test(path) || path.split('/').some(p => !p || p === '.' || p === '..') ? '' : path
}

export function globalActionOnly(path: string) {
  return globalOnly.test(path)
}

export function globalReaderActionAllowed(path: string, post: boolean) {
  return (post ? globalWrites.has(path) || paypalCapture.test(path) || (path.endsWith('/transactions') && paymentOrder.test(path.slice(0, -13)))
    : globalReads.has(path) || paymentOrder.test(path)) ||
    (post ? sharedWrites : sharedReads).has(path) || explorationRequestAllowed(path, post) || Boolean(roleplayRequest(path, post))
}

export function trustedGlobalRelay(headers: Headers) {
  const supplied = headers.get(globalRelayHeader)
  if (!supplied || supplied.includes(',') || supplied.length > 512) return false
  const digest = (secret: string) => createHash('sha256').update(secret).digest()
  const valid = [process.env.GLOBAL_RELAY_SECRET, process.env.GLOBAL_RELAY_PREVIOUS_SECRET]
    .map(secret => timingSafeEqual(digest(supplied), digest(secret ?? '')) && !!secret)
  return valid.includes(true)
}

const localePrefix = /^\/(en|zh|ja|ko)(?=\/|$)/
const slug = '[a-z0-9]+(?:-[a-z0-9]+)*'
const readerPath = new RegExp(`^/(?:|me|shelf|works|characters|stories|play/[a-z0-9][a-z0-9-]*|knowledge(?:/[A-Fa-f0-9]{8}(?:-[A-Fa-f0-9]{4}){3}-[A-Fa-f0-9]{12})?|anime/${slug}(?:/(?:character|chapter|scene)/${slug})?)$`)
const legacyStory = new RegExp(`^/story/(${slug})$`)

export function readerLocale(value: unknown) {
  return value === 'zh' || value === 'ja' || value === 'ko' ? value : 'en'
}

export function globalReturnPath(raw: unknown, locale: string) {
  const fallback = `/${locale}/me`
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > 2048 || !raw.startsWith('/') ||
    /[\\\x00-\x1f\x7f]|%(?:2f|5c|0[0-9a-f]|1[0-9a-f]|7f|25)/i.test(raw)) return fallback
  const boundary = raw.search(/[?#]/)
  const suffix = boundary < 0 ? '' : raw.slice(boundary)
  let path = boundary < 0 ? raw : raw.slice(0, boundary)
  if (path.includes('//') || path.includes('%')) return fallback
  const localized = localePrefix.test(path)
  path = path.replace(localePrefix, '').replace(/\/$/, '') || '/'
  if (localized && path === '/account') path = '/me'
  if (path === '/character/mio') path = '/anime/tidepost/character/mio'
  path = path.replace(/^\/work\//, '/anime/').replace(legacyStory, '/anime/tidepost/chapter/$1')
  return readerPath.test(path) ? `/${locale}${path}${suffix}` : fallback
}

export function googleCallbackUrl(siteOrigin: string, redirectUri?: string) {
  try {
    const site = new URL(siteOrigin)
    if (site.protocol !== 'https:' || site.pathname !== '/' || site.username || site.password || site.search || site.hash) {
      return ''
    }
    const raw = redirectUri?.trim()
    if (raw) {
      const target = new URL(raw)
      if (target.protocol !== 'https:' || target.pathname !== googleCallbackPath || target.username || target.password || target.search || target.hash) {
        return ''
      }
      if (target.host !== site.host && target.host !== 'www.' + site.host) return ''
      return target.origin + googleCallbackPath
    }
    const host = site.host.startsWith('www.') ? site.host : 'www.' + site.host
    return `https://${host}${googleCallbackPath}`
  } catch {
    return ''
  }
}

export function validGoogleAuthorization(raw: unknown) {
  if (typeof raw !== 'string') return false
  try {
    const url = new URL(raw)
    const expected = googleCallbackUrl(process.env.GLOBAL_SITE_URL || process.env.SITE_URL || '', process.env.GOOGLE_REDIRECT_URI)
    return !!expected && url.origin + url.pathname === googleAuthorization && !url.username && !url.password && !url.hash &&
      url.searchParams.getAll('redirect_uri').length === 1 &&
      url.searchParams.get('redirect_uri') === expected
  } catch {
    return false
  }
}
