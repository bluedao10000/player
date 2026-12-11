import { useEffect, useState } from 'react'
import { request, useAccount } from '../reader/account'
import { episodeKey, parseWeeklyWatches, weeklyChapterHref, weeklyWatchQuery, weeklyWatchesAction, type WeeklyUpdate } from './weekly-updates'
import './weekly-updates.css'

export function WeeklySection({ updates }: { updates?: WeeklyUpdate[] }) {
  return updates?.length ? <WeeklyEpisodes updates={updates} /> : null
}

function WeeklyEpisodes({ updates }: { updates: WeeklyUpdate[] }) {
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
    <h2 id="weekly-updates-heading">本周更新</h2>
    <ul className="folio-weekly-list">
      {updates.map(item => <li key={episodeKey(item)}>
        <a className="folio-weekly-row" href={weeklyChapterHref(item)}>
          <strong>{item.workName}</strong>
          <span>第 {item.episode} 集 · {item.status === 'aired' ? '国内已播' : '国内待播'}
            {item.status === 'aired' && watched ? watched.has(episodeKey(item)) ? ' · 已看完' : ' · 待看' : ''}
          </span>
        </a>
      </li>)}
    </ul>
  </section>
}
