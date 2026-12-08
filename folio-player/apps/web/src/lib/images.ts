import { bundledImages } from './images.generated'

export const imageOrigin = 'https://img.folio.example'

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
  return /^https:\/\/img\.folio\.example\/i\/[a-f0-9]{64}$/.test(src)
}

export function imageVariant(src: string, width: number): string {
  return canResizeImage(src) ? `${src}?format=webp&w=${width}` : src
}
