import { useState, type ComponentPropsWithoutRef } from 'react'
import { canResizeImage, imageUrl, imageVariant, leadWidths } from './images'
import { ViewportImage } from './viewport-image'

type ArtworkProps = Omit<ComponentPropsWithoutRef<'img'>, 'src' | 'srcSet'> & {
  reference: string | null | undefined
  sizes: string
  widths?: readonly number[]
}

export function ResponsiveArtwork({ reference, sizes, widths = leadWidths, fetchPriority, loading, ...props }: ArtworkProps) {
  const src = imageUrl(reference)
  const [failed, setFailed] = useState<string>()
  if (!src) return null
  const responsive = failed !== src && canResizeImage(src)
  return <ViewportImage
    {...props}
    fetchPriority={fetchPriority}
    loading={loading ?? (fetchPriority === 'high' ? 'eager' : 'lazy')}
    src={src}
    srcSet={responsive ? widths.map(w => `${imageVariant(src, w)} ${w}w`).join(', ') : undefined}
    sizes={responsive ? sizes : undefined}
    onError={responsive ? () => setFailed(src) : props.onError}
  />
}
