import { useState } from 'react'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import { imageUrl } from '../../lib/images'

export function CharacterAvatar({ name, portrait, size = 44 }: { name: string; portrait?: string; size?: number }) {
  const [failed, setFailed] = useState<string>()
  return <span className="wc-avatar" aria-hidden="true" style={{ width: size, height: size }}>
    {portrait && failed !== portrait && imageUrl(portrait)
      ? <ResponsiveArtwork reference={portrait} loading="eager" widths={[240]} sizes={size + 'px'} width={size} height={size} alt="" onError={() => setFailed(portrait)}/>
      : Array.from(name)[0]}
  </span>
}
