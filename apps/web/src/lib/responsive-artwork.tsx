import { useState, type ComponentProps } from 'react'
import { canResizeImage, imageUrl, imageVariant, leadWidths } from './images'

type ArtworkProps = Omit<ComponentProps<'img'>, 'src' | 'srcSet'> & {
  reference: string | null | undefined
  sizes: string
  widths?: readonly number[]
}

export function ResponsiveArtwork({ reference, sizes, widths = leadWidths, ...props }: ArtworkProps) {
  const src = imageUrl(reference)
  const [failed, setFailed] = useState<string>()
  if (!src) return null
  const responsive = failed !== src && canResizeImage(src)
  return <img
    {...props}
    src={src}
    srcSet={responsive ? widths.map(w => `${imageVariant(src, w)} ${w}w`).join(', ') : undefined}
    sizes={responsive ? sizes : undefined}
    onError={responsive ? () => setFailed(src) : props.onError}
  />
}
