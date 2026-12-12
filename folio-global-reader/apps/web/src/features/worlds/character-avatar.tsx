import { fieldAttributes } from '../translations/provenance'
import { useMessages, useReaderView } from '../i18n/provider'
import { useState } from 'react'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import { imageUrl } from '../../lib/images'

export function CharacterAvatar({ name, portrait, size = 44, ...owner }: { name: string; portrait?: string; size?: number }) {
  const view = useReaderView()
  const { t } = useMessages()
  const [failed, setFailed] = useState<string>()
  return <span className="wc-avatar" {...fieldAttributes(owner, 'name', view.localized && view.locale)} style={{ width: size, height: size }}>
    {portrait && failed !== portrait && imageUrl(portrait)
      ? <ResponsiveArtwork reference={portrait} widths={[240]} sizes={size + 'px'} width={size} height={size} alt={t('workChat.portraitAlt', { name })} onError={() => setFailed(portrait)}/>
      : Array.from(name)[0]}
  </span>
}
