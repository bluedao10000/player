import { mediaOrigin } from '../../../lib/images'
import type { CompanionTestOverrides } from './types'

export const COMPANION_HIDDEN_STORAGE_KEY = 'folio.chat-companion.hidden'
export const DEFAULT_PRODUCTION_ALLOWLIST = ['apothecary-diaries-s3-2026/maomao']
export const DEFAULT_COMPANION_MANIFEST_PATH = '/published/v1/companions/manifest.json'

declare global {
  interface Window {
    __FOLIO_COMPANION_TEST_OVERRIDES__?: CompanionTestOverrides
  }
}

export interface CompanionFeatureConfig {
  enabled: boolean
  allowlist: string[]
  manifestUrl: string | null
  source: 'default-off' | 'build' | 'preview-query' | 'test-override'
}

export function isLoopbackHost(): boolean {
  if (typeof window === 'undefined') return false
  const host = window.location.hostname
  return host === '127.0.0.1' || host === 'localhost' || host === '[::1]'
}

function parseAllowlist(raw: string | undefined): string[] {
  if (!raw) return []
  return raw
    .split(',')
    .map(item => item.trim())
    .filter(Boolean)
}

function truthyFlag(raw: string | undefined): boolean {
  if (!raw) return false
  const normalized = raw.trim().toLowerCase()
  return normalized === '1' || normalized === 'true' || normalized === 'on'
}

export function getCompanionTestOverrides(): CompanionTestOverrides | undefined {
  if (!isLoopbackHost()) return undefined
  return window.__FOLIO_COMPANION_TEST_OVERRIDES__
}

function defaultManifestUrl(): string | null {
  if (!mediaOrigin) return null
  try {
    const labels = new URL(mediaOrigin).hostname.toLowerCase().split('.')
    const tld = labels[labels.length - 1]
    const sld = labels.length >= 2 ? labels[labels.length - 2] : ''
    if (tld === 'example' || (sld === 'example' && (tld === 'org' || tld === 'com' || tld === 'net'))) return null
    return `${mediaOrigin.replace(/\/+$/, '')}${DEFAULT_COMPANION_MANIFEST_PATH}`
  } catch {
    return null
  }
}

export function readCompanionFeatureConfig(): CompanionFeatureConfig {
  const buildEnabled = truthyFlag(import.meta.env?.VITE_CHAT_COMPANION_ENABLED)
  const buildAllowlist = parseAllowlist(import.meta.env?.VITE_CHAT_COMPANION_ALLOWLIST)
  const rawBuildManifest = (import.meta.env?.VITE_CHAT_COMPANION_MANIFEST_URL as string | undefined)?.trim()

  let enabled = buildEnabled
  let allowlist = buildAllowlist.length > 0 ? buildAllowlist : DEFAULT_PRODUCTION_ALLOWLIST
  let manifestUrl: string | null = rawBuildManifest
    ? (rawBuildManifest === 'off' ? null : rawBuildManifest)
    : defaultManifestUrl()
  let source: CompanionFeatureConfig['source'] = buildEnabled ? 'build' : 'default-off'

  // Runtime query / test overrides are strictly restricted to loopback preview and local tests.
  if (isLoopbackHost()) {
    try {
      const params = new URLSearchParams(window.location.search)
      const q = params.get('companion')
      if (q === '1' || q === 'true') {
        enabled = true
        source = 'preview-query'
      } else if (q === '0' || q === 'false') {
        enabled = false
        source = 'preview-query'
      }
      const qAllow = params.get('companionAllow')
      if (qAllow !== null) {
        allowlist = parseAllowlist(qAllow)
      }
      const qManifest = params.get('companionManifest')
      if (qManifest !== null) {
        const trimmed = qManifest.trim()
        manifestUrl = trimmed === '' || trimmed === 'off' ? null : trimmed
      }
    } catch {
      /* Ignore malformed search params. */
    }

    const overrides = getCompanionTestOverrides()
    if (overrides) {
      if (typeof overrides.enabled === 'boolean') {
        enabled = overrides.enabled
        source = 'test-override'
      }
      if (Array.isArray(overrides.allowlist)) {
        allowlist = overrides.allowlist
      }
      if (overrides.manifestUrl !== undefined) {
        manifestUrl = overrides.manifestUrl
      }
    }
  }

  return { enabled, allowlist, manifestUrl, source }
}

export function isCompanionAllowed(assetKey: string, config: CompanionFeatureConfig): boolean {
  if (!config.enabled || !assetKey) return false
  if (config.allowlist.length === 0) return false
  const slash = assetKey.indexOf('/')
  const workSlug = slash > 0 ? assetKey.slice(0, slash) : ''
  return config.allowlist.some(rule => {
    if (rule === '*' || rule === 'manifest') return true
    if (rule === assetKey) return true
    if (workSlug && rule === `${workSlug}/*`) return true
    return false
  })
}

export function isManifestDrivenAllowlist(config: CompanionFeatureConfig): boolean {
  return config.allowlist.includes('manifest')
}

export function readCompanionHidden(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return window.localStorage.getItem(COMPANION_HIDDEN_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

export function writeCompanionHidden(hidden: boolean): void {
  if (typeof window === 'undefined') return
  try {
    if (hidden) window.localStorage.setItem(COMPANION_HIDDEN_STORAGE_KEY, '1')
    else window.localStorage.removeItem(COMPANION_HIDDEN_STORAGE_KEY)
  } catch {
    /* Storage can be disabled in private browsing. */
  }
}
