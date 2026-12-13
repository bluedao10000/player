import published from './published-images.json'
import { bundledImages } from './images.generated'

// Static builds inject both origins. Reader API resolves its gateway at startup.
function deliveryOrigins() {
  if (import.meta.env.DEV) {
    return { img: 'https://img.folio.example', media: 'https://media.folio.example' }
  }
  if (import.meta.env.SSR) {
    const img = process.env.IMAGE_PUBLIC_ORIGIN ?? ''
    if (!/^https:\/\/img\.(?:[a-z0-9-]+\.)+[a-z]+$/.test(img) || img.endsWith('.example'))
      throw new Error('Invalid IMAGE_PUBLIC_ORIGIN')
    return { img, media: img.replace('https://img.', 'https://media.') }
  }
  return { img: import.meta.env.VITE_IMAGE_PUBLIC_ORIGIN as string, media: import.meta.env.VITE_MEDIA_PUBLIC_ORIGIN as string }
}

const { img: imageOrigin, media: mediaOrigin } = deliveryOrigins()
export { imageOrigin }

// PostgreSQL keeps archive references for publication and checksum verification.
const archivedImage = /^\/art\/(?:episode-scenes\/([a-f0-9]{64})\.jpg|portraits\/([a-f0-9]{64})\.webp)$/
const deliveryPath = /^\/i\/(?:[a-f0-9]{64}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/

export function imageUrl(reference: string | null | undefined): string | undefined {
  if (!reference) return undefined
  const archived = archivedImage.exec(reference)
  const digest = Object.hasOwn(bundledImages, reference) ? bundledImages[reference] : archived?.[1] ?? archived?.[2]
  if (digest) return imageOrigin + '/i/' + digest

  if (!reference.startsWith('/i/') && !reference.startsWith(imageOrigin + '/i/')) return undefined
  try {
    const url = new URL(reference, imageOrigin)
    if (url.origin === imageOrigin && deliveryPath.test(url.pathname) && !url.hash)
      return url.href
  } catch {
    return undefined
  }
}

export function storyImage(name: string) {
  return imageUrl('/art/' + name + '.webp')
}

export const thumbnailWidths = [240, 360, 480, 640, 800, 1280] as const
export const leadWidths = [480, 800, 1200, 1280, 1600] as const

export function canResizeImage(src: string): boolean {
  const prefix = imageOrigin + '/i/'
  return src.startsWith(prefix) && /^[a-f0-9]{64}$/.test(src.slice(prefix.length))
}

const publishedDigests = new Set(published)
const publishedWidths = new Set<number>([...leadWidths, ...thumbnailWidths])

// Older native clients validate /i/<digest> before following the gateway redirect.
export function nativeImageVariant(src: string, width: number): string {
  return canResizeImage(src) ? `${src}?format=webp&w=${width}` : src
}

export function imageVariant(src: string, width: number): string {
  if (!canResizeImage(src)) return src
  const digest = src.slice(imageOrigin.length + 3)
  if (publishedWidths.has(width) && publishedDigests.has(digest))
    return `${mediaOrigin}/published/v1/${digest}-w${width}.webp`
  return `${src}?format=webp&w=${width}`
}
