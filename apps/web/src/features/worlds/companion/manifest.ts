import { imageOrigin, mediaOrigin } from '../../../lib/images'
import { getCompanionTestOverrides, isLoopbackHost } from './config'
import type { CompanionRemoteManifestPackEntry, CompanionRemoteManifestV1 } from './types'

const COMPANION_CDN_PATH_RE = /^\/published\/v1\/companions\/[a-zA-Z0-9._/-]+$/
const IMAGE_DIGEST_PATH_RE = /^\/i\/[a-f0-9]{64}$/
const MANIFEST_TTL_MS = 60_000
const MANIFEST_TIMEOUT_MS = 5_000

interface CachedManifest {
  url: string
  fetchedAt: number
  manifest: CompanionRemoteManifestV1 | null
}

let cachedManifest: CachedManifest | null = null
let inflight: { url: string; promise: Promise<CompanionRemoteManifestV1 | null> } | null = null

export function clearCompanionManifestCache(): void {
  cachedManifest = null
  inflight = null
}

function isApprovedLoopbackOrigin(origin: string): boolean {
  if (!isLoopbackHost()) return false
  try {
    const parsed = new URL(origin)
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]')
    )
  } catch {
    return false
  }
}

/**
 * Validates and resolves a companion CDN URL strictly against approved Folio media/image origins
 * (plus loopback origins ONLY when running on loopback preview/tests).
 */
export function resolveApprovedCompanionUrl(rawUrl: string | null | undefined, manifestBaseUrl?: string | null): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed.includes('..') || trimmed.includes('\\')) return null

  const normalizedMedia = mediaOrigin?.replace(/\/+$/, '') || ''
  const normalizedImage = imageOrigin?.replace(/\/+$/, '') || ''

  let manifestOrigin: string | null = null
  if (manifestBaseUrl) {
    try {
      manifestOrigin = new URL(manifestBaseUrl).origin
    } catch {
      manifestOrigin = null
    }
  }

  let resolved: URL
  try {
    if (trimmed.startsWith('/i/')) {
      if (!normalizedImage) return null
      resolved = new URL(trimmed, normalizedImage)
    } else if (trimmed.startsWith('/published/v1/companions/')) {
      const base = (manifestOrigin && isApprovedLoopbackOrigin(manifestOrigin))
        ? manifestOrigin
        : normalizedMedia
      if (!base) return null
      resolved = new URL(trimmed, base)
    } else if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      resolved = new URL(trimmed)
    } else {
      return null
    }
  } catch {
    return null
  }

  if (resolved.username || resolved.password || resolved.hash || resolved.search) return null

  const isMedia = Boolean(normalizedMedia) && resolved.origin === normalizedMedia && COMPANION_CDN_PATH_RE.test(resolved.pathname)
  const isImage = Boolean(normalizedImage) && resolved.origin === normalizedImage && IMAGE_DIGEST_PATH_RE.test(resolved.pathname)
  const isLoopbackCdn = isApprovedLoopbackOrigin(resolved.origin) && COMPANION_CDN_PATH_RE.test(resolved.pathname)

  if (!isMedia && !isImage && !isLoopbackCdn) return null
  return resolved.href
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function parseCompanionManifest(
  raw: unknown,
  manifestBaseUrl?: string | null,
): CompanionRemoteManifestV1 | null {
  if (!isObject(raw)) return null
  if (raw.schemaVersion !== 1 || typeof raw.enabled !== 'boolean' || !isObject(raw.packs)) {
    return null
  }
  const manifestVersion = typeof raw.manifestVersion === 'number' && Number.isFinite(raw.manifestVersion)
    ? raw.manifestVersion
    : 0
  const updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : ''

  const packs: Record<string, CompanionRemoteManifestPackEntry> = {}
  for (const [assetKey, entryRaw] of Object.entries(raw.packs)) {
    if (!isObject(entryRaw)) continue
    const workId = typeof entryRaw.workId === 'string' ? entryRaw.workId : ''
    const characterId = typeof entryRaw.characterId === 'string' ? entryRaw.characterId : ''
    if (!workId || !characterId || `${workId}/${characterId}` !== assetKey) continue
    const packUrl = resolveApprovedCompanionUrl(entryRaw.packUrl as string | undefined, manifestBaseUrl)
    const atlasUrl = resolveApprovedCompanionUrl(entryRaw.atlasUrl as string | undefined, manifestBaseUrl)
    const fallbackUrl = resolveApprovedCompanionUrl(entryRaw.fallbackUrl as string | undefined, manifestBaseUrl)
    if (!packUrl || !atlasUrl || !fallbackUrl) continue
    const assetVersion = typeof entryRaw.assetVersion === 'string' ? entryRaw.assetVersion : ''
    const packSha256 = typeof entryRaw.packSha256 === 'string' ? entryRaw.packSha256 : ''
    if (!assetVersion || !packSha256) continue
    packs[assetKey] = {
      workId,
      characterId,
      displayName: typeof entryRaw.displayName === 'string' ? entryRaw.displayName : characterId,
      assetVersion,
      packSha256,
      packUrl,
      atlasUrl,
      fallbackUrl,
      ...(typeof entryRaw.atlasSha256 === 'string' ? { atlasSha256: entryRaw.atlasSha256 } : {}),
      ...(typeof entryRaw.fallbackSha256 === 'string' ? { fallbackSha256: entryRaw.fallbackSha256 } : {}),
      ...(typeof entryRaw.atlasBytes === 'number' ? { atlasBytes: entryRaw.atlasBytes } : {}),
      ...(typeof entryRaw.fallbackBytes === 'number' ? { fallbackBytes: entryRaw.fallbackBytes } : {}),
      ...(typeof entryRaw.frameCount === 'number' ? { frameCount: entryRaw.frameCount } : {}),
      ...(typeof entryRaw.publishedAt === 'string' ? { publishedAt: entryRaw.publishedAt } : {}),
    }
  }

  return {
    schemaVersion: 1,
    manifestVersion,
    updatedAt,
    enabled: raw.enabled,
    packs,
  }
}

export function getCachedCompanionManifest(manifestUrl: string | null): CompanionRemoteManifestV1 | null | undefined {
  const overrides = getCompanionTestOverrides()
  if (overrides && overrides.manifestData !== undefined) {
    return overrides.manifestData ? parseCompanionManifest(overrides.manifestData, manifestUrl) : null
  }
  if (!manifestUrl) return null
  if (cachedManifest && cachedManifest.url === manifestUrl && Date.now() - cachedManifest.fetchedAt < MANIFEST_TTL_MS) {
    return cachedManifest.manifest
  }
  return undefined
}

export async function fetchCompanionManifest(
  manifestUrl: string | null,
  signal?: AbortSignal,
): Promise<CompanionRemoteManifestV1 | null> {
  const overrides = getCompanionTestOverrides()
  if (overrides && overrides.manifestData !== undefined) {
    return overrides.manifestData ? parseCompanionManifest(overrides.manifestData, manifestUrl) : null
  }

  const approvedUrl = resolveApprovedCompanionUrl(manifestUrl, manifestUrl)
  if (!approvedUrl) return null

  const cached = getCachedCompanionManifest(approvedUrl)
  if (cached !== undefined) return cached

  if (!inflight || inflight.url !== approvedUrl) {
    const promise = (async () => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), MANIFEST_TIMEOUT_MS)
      try {
        const res = await fetch(approvedUrl, {
          method: 'GET',
          cache: 'default',
          credentials: 'omit',
          signal: controller.signal,
        })
        if (!res.ok) return null
        const raw = await res.json()
        return parseCompanionManifest(raw, approvedUrl)
      } catch {
        return null
      } finally {
        clearTimeout(timer)
      }
    })().then(manifest => {
      cachedManifest = { url: approvedUrl, fetchedAt: Date.now(), manifest }
      if (inflight?.url === approvedUrl) inflight = null
      return manifest
    })
    inflight = { url: approvedUrl, promise }
  }

  if (!signal) return inflight.promise
  if (signal.aborted) return null

  return new Promise<CompanionRemoteManifestV1 | null>(resolve => {
    const onAbort = () => resolve(null)
    signal.addEventListener('abort', onAbort, { once: true })
    inflight!.promise.then(
      manifest => {
        signal.removeEventListener('abort', onAbort)
        resolve(manifest)
      },
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve(null)
      },
    )
  })
}
