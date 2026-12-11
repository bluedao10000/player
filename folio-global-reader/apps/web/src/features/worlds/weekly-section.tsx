import { useEffect, useState } from 'react'
import { request, useAccount } from '../reader/account'
import { useReaderView } from '../i18n/provider'
import { weeklyLabels } from './weekly-labels'
import { episodeKey, parseWeeklyWatches, weeklyChapterHref, weeklyWatchQuery, weeklyWatchesAction, type WeeklyUpdate } from './weekly-updates'
import './weekly-updates.css'

export function WeeklySection({ updates }: { updates?: WeeklyUpdate[] }) {
  return updates?.length ? <WeeklyEpisodes updates={updates} /> : null
}

function WeeklyEpisodes({ updates }: { updates: WeeklyUpdate[] }) {
  const view = useReaderView()
  const labels = weeklyLabels[view.locale]
  const account = useAccount()
  const reader = account && account !== 'error' && !account.pending ? account.id : undefined
  const query = weeklyWatchQuery(updates)
  const [state, setState] = useState<{reader: string; query: string; watched: Set<string>}>()
  useEffect(() => {
    if (!reader || !query) return
    const controller = new AbortController()
    void request(weeklyWatchesAction + '?' + query, undefined, reader, false, controller.signal)
      .then((value: unknown) => {
        const watched = parseWeeklyWatches(value)
        if (watched && !controller.signal.aborted) setState({ reader, query, watched })
      }).catch(() => undefined)
    return () => controller.abort()
  }, [reader, query])
  const watched = reader && state?.reader === reader && state.query === query ? state.watched : undefined

  return <section className="folio-weekly-updates" aria-labelledby="weekly-updates-heading">
    <h2 id="weekly-updates-heading">{labels.title}</h2>
    <ul className="folio-weekly-list">
      {updates.map(item => <li key={episodeKey(item)}>
        <a className="folio-weekly-row" href={weeklyChapterHref(item, view.localized ? view.locale : undefined)}>
          <strong>{item.workName}</strong>
          <span>{labels.episode(item.episode)} · {labels[item.status]}
            {item.status === 'aired' && watched ? ' · ' + (watched.has(episodeKey(item)) ? labels.watched : labels.unwatched) : ''}
          </span>
        </a>
      </li>)}
    </ul>
  </section>
}
