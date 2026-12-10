import { ReaderLink } from '../global/reader-view'
import { useMessages } from '../i18n/provider'
import { useState } from 'react'
import { Icon } from './icons'
import type { Bookmark } from '../reader/bookmarks'
import { useShelf } from '../reader/account'
export function Save(item: Bookmark) {
  const { t: copy } = useMessages()

  const { items, save, reader } = useShelf()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const saved = items?.some((row) => row.href === item.href) ?? false
  return (
    <>
      <button
        className="save"
        disabled={!items || busy}
        aria-pressed={saved}
        onClick={async () => {
          setBusy(true)
          setError(!(await save(item, !saved)))
          setBusy(false)
        }}
      >
        <Icon name={saved ? 'check' : 'bookmark'} />
        {error ? copy('shelf.retry') : saved ? copy('shelf.addedToShelf') : copy('shelf.addToShelf')}
      </button>
      {reader === null && saved && (
        <ReaderLink
          className="return"
          href={
            '/login?returnTo=' +
            encodeURIComponent(
              item.href +
                (typeof window !== 'undefined' ? window.location.hash : ''),
            )
          }
        >{copy('shelf.signInToSyncYourShelf')}</ReaderLink>
      )}
    </>
  )
}
