import { useState } from 'react'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import { imageUrl } from '../../lib/images'

export function CharacterAvatar({ name, portrait, variant, size = 44 }: {
  name: string; portrait?: string; variant?: string; size?: number
}) {
  const [failedVariant, setFailedVariant] = useState<string>()
  const [failed, setFailed] = useState<string>()
  const useVariant = variant && variant !== failedVariant && imageUrl(variant)
  const reference = useVariant ? variant : portrait
  return <span className="wc-avatar" aria-hidden="true" style={{ width: size, height: size }}>
    {reference && failed !== reference && imageUrl(reference)
      ? <ResponsiveArtwork reference={reference} loading="eager" widths={[240]} sizes={size + 'px'} width={size} height={size} alt=""
        onError={() => useVariant ? setFailedVariant(variant) : setFailed(portrait)}/>
      : Array.from(name)[0]}
  </span>
}
