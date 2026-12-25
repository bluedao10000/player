import { useEffect, useState } from 'react'
import { request, useAccount } from '../reader/account'
import { useReaderView } from '../i18n/provider'
import { weeklyLabels } from './weekly-labels'
import {
  episodeKey, parseWeeklyFollows, readWeeklyWatches, weeklyChapterHref, weeklyFollowsAction,
  weeklyLocalTime, weeklyLimit, weeklyRows, weeklyWatchesAction, type WeeklyUpdate, type WeeklyProgress,
} from './weekly-updates'
import './weekly-updates.css'

export function WeeklySection({ updates }: { updates: WeeklyUpdate[] | null }) {
  const account = useAccount()
  const reader = account && account !== 'error' && !account.pending ? account.id : undefined
  return <WeeklyEpisodes key={reader ?? ''} updates={updates} reader={reader} />
}

function WeeklyEpisodes({ updates, reader }: { updates: WeeklyUpdate[] | null; reader?: string }) {
  const view = useReaderView()
  const labels = weeklyLabels[view.locale]
  const [expanded, setExpanded] = useState(false)
  const [zone, setZone] = useState('UTC')
  const [follows, setFollows] = useState<Set<string>>()
  const [watches, setWatches] = useState<{ updates: WeeklyUpdate[]; progress?: WeeklyProgress }>()
  const [followError, setFollowError] = useState<'load' | 'save'>()
  const [saving, setSaving] = useState(false)

  useEffect(() => setZone(Intl.DateTimeFormat().resolvedOptions().timeZone), [])

  useEffect(() => {
    if (!reader) return
    const controller = new AbortController()
    void request(weeklyFollowsAction, undefined, reader, false, controller.signal)
      .then(value => {
        const result = parseWeeklyFollows(value)
        if (!result) throw new Error('Invalid weekly follows')
        if (!controller.signal.aborted) setFollows(result)
      }).catch(() => {
        if (!controller.signal.aborted) setFollowError('load')
      })
    return () => controller.abort()
  }, [reader])

  useEffect(() => {
    if (!reader || !updates?.length) return
    const controller = new AbortController()
    void readWeeklyWatches(updates, query =>
      request(weeklyWatchesAction + '?' + query, undefined, reader, false, controller.signal),
    ).then(progress => {
      if (!controller.signal.aborted) setWatches({ updates, progress })
    }).catch(() => {
      if (!controller.signal.aborted) setWatches({ updates })
    })
    return () => controller.abort()
  }, [reader, updates])

  async function toggleFollow(work: string) {
    if (!reader || !follows || saving) return
    setSaving(true)
    setFollowError(undefined)
    try {
      const result = parseWeeklyFollows(await request(weeklyFollowsAction, { work, following: !follows.has(work) }, reader))
      if (!result) throw new Error('Invalid weekly follows')
      setFollows(result)
    } catch {
      setFollowError('save')
    } finally {
      setSaving(false)
    }
  }

  const currentWatches = watches?.updates === updates ? watches : undefined
  const { watched, chatted } = currentWatches?.progress ?? {}
  const rows = updates ? weeklyRows(updates, follows, currentWatches?.progress, expanded ? updates.length : weeklyLimit) : []
  return <section className="folio-weekly-updates" aria-labelledby="weekly-updates-heading">
    <h2 id="weekly-updates-heading">{labels.title}</h2>
    {updates === null && <p role="status">{labels.failed}</p>}
    {updates?.length === 0 && <p>{labels.empty}</p>}
    {followError && <p role="status">{followError === 'load' ? labels.followsError : labels.followError}</p>}
    {currentWatches && !watched && <p role="status">{labels.watchesError}</p>}
    {rows.length > 0 && <ul id="weekly-episodes" className="folio-weekly-list">
      {rows.map(item => <li key={episodeKey(item)}>
        <a className="folio-weekly-row" href={weeklyChapterHref(item, view.localized ? view.locale : undefined)}>
          <strong>{item.workName}</strong>
          <span>{labels.episode(item.episode)}</span>
          <span>{labels[item.status]}
            {item.status === 'aired' && watched ? ' · ' + (watched.has(episodeKey(item)) ? labels.watched : labels.unwatched) : ''}
          </span>
          {item.airedAt && <time dateTime={item.airedAt}>{weeklyLocalTime(item.airedAt, view.locale, zone)}</time>}
        </a>
        <div className="folio-weekly-actions">
          {chatted?.has(episodeKey(item)) && <a className="ui-btn" href={weeklyChapterHref(item, view.localized ? view.locale : undefined, true)}>{labels.resume}</a>}
          {follows && <button className="ui-btn folio-weekly-follow" type="button" aria-pressed={follows.has(item.work)}
            disabled={saving} onClick={() => void toggleFollow(item.work)}>{follows.has(item.work) ? labels.unfollow : labels.follow}</button>}
        </div>
      </li>)}
    </ul>}
    {updates && updates.length > weeklyLimit && (
      <button className="ui-btn folio-weekly-expand" type="button" aria-expanded={expanded}
        aria-controls="weekly-episodes" onClick={() => setExpanded(!expanded)}>
        {expanded ? labels.less : labels.more}
      </button>
    )}
  </section>
}
