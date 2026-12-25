import { getCompanionTestOverrides } from './config'
import { resolveApprovedCompanionUrl } from './manifest'
import type {
  AsepriteAtlas,
  CharacterPackageConfig,
  CompanionRemoteBundleV1,
  CompanionRemoteManifestPackEntry,
  LoadedCompanionPack,
} from './types'

export type CompanionPackLoader = () => Promise<LoadedCompanionPack>

/**
 * Built-in static companion registry (kept as baseline/offline fallback for Maomao).
 * New characters (#2..#70+) are published via Ops CDN (`manifest.json` + immutable `pack.json`)
 * and loaded dynamically at runtime without adding PNGs to the frontend bundle.
 * Mock or test packs must NEVER be registered here.
 */
const PRODUCTION_PACK_LOADERS: Readonly<Record<string, CompanionPackLoader>> = {
  'apothecary-diaries-s3-2026/maomao': () =>
    import('./packs/apothecary-diaries-s3-2026/maomao/index.ts').then(mod => mod.default),
}

const MAX_IMAGE_CACHE_ENTRIES = 6
const imageCache = new Map<string, HTMLImageElement>()
const remoteBundleCache = new Map<string, LoadedCompanionPack>()

function recordCache(key: string, image: HTMLImageElement) {
  if (imageCache.has(key)) imageCache.delete(key)
  imageCache.set(key, image)
  while (imageCache.size > MAX_IMAGE_CACHE_ENTRIES) {
    const oldest = imageCache.keys().next().value
    if (oldest !== undefined) imageCache.delete(oldest)
  }
}

export function clearCompanionImageCache(): void {
  imageCache.clear()
  remoteBundleCache.clear()
}

export function listRegisteredProductionPackKeys(): string[] {
  return Object.keys(PRODUCTION_PACK_LOADERS)
}

export function hasTestOverridePack(assetKey: string): boolean {
  const overrides = getCompanionTestOverrides()
  return Boolean(overrides?.extraPacks && Object.prototype.hasOwnProperty.call(overrides.extraPacks, assetKey))
}

function resolvePackLoader(assetKey: string): CompanionPackLoader | undefined {
  const overrides = getCompanionTestOverrides()
  if (overrides?.extraPacks && Object.prototype.hasOwnProperty.call(overrides.extraPacks, assetKey)) {
    return overrides.extraPacks[assetKey]
  }
  if (Object.prototype.hasOwnProperty.call(PRODUCTION_PACK_LOADERS, assetKey)) {
    return PRODUCTION_PACK_LOADERS[assetKey]
  }
  return undefined
}

export function hasCompanionPack(assetKey: string): boolean {
  return Boolean(resolvePackLoader(assetKey))
}

async function fetchRemoteCompanionPack(
  entry: CompanionRemoteManifestPackEntry,
  manifestBaseUrl: string | null,
  signal: AbortSignal,
): Promise<LoadedCompanionPack> {
  const cacheKey = `${entry.workId}/${entry.characterId}@${entry.packSha256}`
  const cached = remoteBundleCache.get(cacheKey)
  if (cached) return cached

  const packUrl = resolveApprovedCompanionUrl(entry.packUrl, manifestBaseUrl)
  if (!packUrl) throw new Error(`Unapproved companion packUrl for ${entry.workId}/${entry.characterId}`)

  const res = await fetch(packUrl, {
    method: 'GET',
    cache: 'force-cache',
    credentials: 'omit',
    signal,
  })
  if (!res.ok) throw new Error(`Failed to fetch companion pack (${res.status})`)
  const raw = (await res.json()) as Partial<CompanionRemoteBundleV1>
  signal.throwIfAborted()

  const assetKey = `${entry.workId}/${entry.characterId}`
  if (raw.schemaVersion !== 1 || raw.assetKey !== assetKey) {
    throw new Error(`Invalid companion remote bundle header for ${assetKey}`)
  }
  const atlasUrl = resolveApprovedCompanionUrl(raw.atlasUrl ?? entry.atlasUrl, packUrl)
  const fallbackUrl = resolveApprovedCompanionUrl(raw.fallbackUrl ?? entry.fallbackUrl, packUrl)
  if (!atlasUrl || !fallbackUrl) {
    throw new Error(`Unapproved companion image URLs for ${assetKey}`)
  }
  const { config, atlas } = validateCompanionPackConfig(raw.config, raw.atlas, assetKey)
  const loaded: LoadedCompanionPack = {
    assetKey,
    config,
    atlas,
    atlasUrl,
    fallbackUrl,
  }
  remoteBundleCache.set(cacheKey, loaded)
  return loaded
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function validateCompanionPackConfig(
  config: unknown,
  atlas: unknown,
  expectedAssetKey: string,
): { config: CharacterPackageConfig; atlas: AsepriteAtlas } {
  if (!isObject(config) || !isObject(atlas)) {
    throw new Error('Invalid companion pack payload')
  }
  if (config.schemaVersion !== 1) throw new Error('Unsupported companion schemaVersion')
  if (typeof config.workId !== 'string' || typeof config.characterId !== 'string') {
    throw new Error('Missing companion workId/characterId')
  }
  if (`${config.workId}/${config.characterId}` !== expectedAssetKey) {
    throw new Error(`Companion pack identity mismatch: expected ${expectedAssetKey}`)
  }
  if (typeof config.assetVersion !== 'string' || !config.assetVersion.trim()) {
    throw new Error('Missing companion assetVersion')
  }
  if (config.baseFacing !== 'right' && config.baseFacing !== 'left') {
    throw new Error('Invalid companion baseFacing')
  }
  if (typeof config.defaultAction !== 'string' || !config.defaultAction) {
    throw new Error('Missing companion defaultAction')
  }
  if (!isObject(config.display) || typeof config.display.frameHeightPx !== 'number' || config.display.frameHeightPx <= 0) {
    throw new Error('Invalid companion display metrics')
  }
  if (!isObject(config.actions) || !isObject(config.actions[config.defaultAction])) {
    throw new Error('Companion defaultAction missing from actions config')
  }
  const frames = atlas.frames
  const meta = atlas.meta
  if (!Array.isArray(frames) || frames.length === 0 || !isObject(meta) || !isObject(meta.size) || !Array.isArray(meta.frameTags)) {
    throw new Error('Invalid companion Aseprite atlas structure')
  }
  const atlasW = meta.size.w
  const atlasH = meta.size.h
  if (typeof atlasW !== 'number' || typeof atlasH !== 'number' || atlasW <= 0 || atlasH <= 0) {
    throw new Error('Invalid companion atlas size')
  }
  const defaultTag = meta.frameTags.find(tag => isObject(tag) && tag.name === config.defaultAction)
  if (!defaultTag) {
    throw new Error(`Companion atlas missing defaultAction tag "${config.defaultAction}"`)
  }
  for (const tag of meta.frameTags) {
    if (!isObject(tag) || typeof tag.from !== 'number' || typeof tag.to !== 'number' ||
        tag.from < 0 || tag.to < tag.from || tag.to >= frames.length) {
      throw new Error('Invalid companion frameTag bounds')
    }
  }
  for (const frameEntry of frames) {
    if (!isObject(frameEntry) || !isObject(frameEntry.frame)) throw new Error('Invalid frame entry')
    const { x, y, w, h } = frameEntry.frame
    if (typeof x !== 'number' || typeof y !== 'number' || typeof w !== 'number' || typeof h !== 'number' ||
        w <= 0 || h <= 0 || x < 0 || y < 0 || x + w > atlasW || y + h > atlasH) {
      throw new Error('Companion frame rect out of atlas bounds')
    }
  }
  return {
    config: config as unknown as CharacterPackageConfig,
    atlas: atlas as unknown as AsepriteAtlas,
  }
}

export interface DecodedCompanionAssets {
  pack: LoadedCompanionPack
  atlasImage: HTMLImageElement | null
  fallbackImage: HTMLImageElement | null
  atlasFailed: boolean
}

function shouldForceFlag(flag: boolean | string[] | undefined, assetKey: string): boolean {
  if (flag === true) return true
  if (Array.isArray(flag)) return flag.includes(assetKey)
  return false
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

async function decodeImage(url: string, cacheKey: string, signal: AbortSignal, delayMs = 0): Promise<HTMLImageElement> {
  const cached = imageCache.get(cacheKey)
  if (cached && cached.complete && cached.naturalWidth > 0) {
    if (delayMs > 0) await sleepAbortable(delayMs, signal)
    signal.throwIfAborted()
    return cached
  }

  if (delayMs > 0) await sleepAbortable(delayMs, signal)
  signal.throwIfAborted()

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    const el = new Image()
    el.decoding = 'async'
    const cleanup = () => {
      el.onload = null
      el.onerror = null
      signal.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      cleanup()
      el.src = ''
      reject(new DOMException('Aborted', 'AbortError'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    el.onload = () => {
      cleanup()
      resolve(el)
    }
    el.onerror = () => {
      cleanup()
      reject(new Error(`Failed to load companion image: ${url}`))
    }
    el.src = url
  })

  signal.throwIfAborted()
  if (typeof img.decode === 'function') {
    await img.decode()
  }
  signal.throwIfAborted()
  if (!img.naturalWidth || !img.naturalHeight) {
    throw new Error('Decoded companion image is empty')
  }
  recordCache(cacheKey, img)
  return img
}

export async function loadAndDecodeCompanionPack(
  assetKey: string,
  signal: AbortSignal,
  remote?: { entry: CompanionRemoteManifestPackEntry; manifestBaseUrl: string | null },
): Promise<DecodedCompanionAssets> {
  const overrides = getCompanionTestOverrides()
  if (shouldForceFlag(overrides?.forceConfigInvalid, assetKey)) {
    throw new Error(`Simulated invalid companion config: ${assetKey}`)
  }

  let rawPack: LoadedCompanionPack
  if (hasTestOverridePack(assetKey)) {
    const loader = resolvePackLoader(assetKey)!
    rawPack = await loader()
  } else if (remote) {
    rawPack = await fetchRemoteCompanionPack(remote.entry, remote.manifestBaseUrl, signal)
  } else {
    const loader = resolvePackLoader(assetKey)
    if (!loader) throw new Error(`Unregistered companion pack: ${assetKey}`)
    rawPack = await loader()
  }
  signal.throwIfAborted()

  const { config, atlas } = validateCompanionPackConfig(rawPack.config, rawPack.atlas, assetKey)
  if (typeof rawPack.atlasUrl !== 'string' || !rawPack.atlasUrl || typeof rawPack.fallbackUrl !== 'string' || !rawPack.fallbackUrl) {
    throw new Error('Companion pack missing asset URLs')
  }
  const pack: LoadedCompanionPack = { ...rawPack, config, atlas }
  const delayMs = overrides?.decodeDelayMs?.[assetKey] ?? 0
  const versionKey = `${assetKey}@${config.assetVersion}`
  const forceAtlasFail = shouldForceFlag(overrides?.forceAtlasFail, assetKey)

  const atlasPromise = forceAtlasFail
    ? Promise.reject(new Error('Simulated atlas failure'))
    : decodeImage(pack.atlasUrl, `${versionKey}:atlas`, signal, delayMs)
  const fallbackPromise = decodeImage(pack.fallbackUrl, `${versionKey}:fallback`, signal, Math.min(delayMs, 250))

  const [atlasResult, fallbackResult] = await Promise.allSettled([atlasPromise, fallbackPromise])
  signal.throwIfAborted()

  const atlasImage = atlasResult.status === 'fulfilled' ? atlasResult.value : null
  const fallbackImage = fallbackResult.status === 'fulfilled' ? fallbackResult.value : null
  if (!atlasImage && !fallbackImage) {
    throw new Error(`Both atlas and fallback failed for ${assetKey}`)
  }

  return {
    pack,
    atlasImage,
    fallbackImage,
    atlasFailed: !atlasImage,
  }
}
