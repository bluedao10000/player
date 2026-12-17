import { useEffect, useState } from 'react'
import { request, useAccount } from '../reader/account'
import { weeklyLabels } from './weekly-labels'
import { roleplayChapterHref } from './episode-roleplay-links'
import { watchEpisodeHref, type EpisodeWatchTarget } from './episode-watch-entry'
import {
  episodeKey, parseWeeklyFollows, readWeeklyWatches, weeklyChapterHref, weeklyFollowsAction,
  weeklyLocalTime, weeklyRows, weeklyWatchesAction, type WeeklyUpdate, type WeeklyProgress,
} from './weekly-updates'
import './weekly-updates.css'

const previewSize = 24

type WeeklyProps = { updates: WeeklyUpdate[] | null; roleplay?: EpisodeWatchTarget[] | null }

export function WeeklySection({ updates, roleplay }: WeeklyProps) {
  if (updates?.length === 0) return null
  return <WeeklyAccountEpisodes updates={updates} roleplay={roleplay} />
}

function WeeklyAccountEpisodes({ updates, roleplay }: WeeklyProps) {
  const account = useAccount()
  const reader = account && account !== 'error' && !account.pending ? account.id : undefined
  return <WeeklyEpisodes key={reader ?? ''} updates={updates} roleplay={roleplay} reader={reader} />
}

function WeeklyEpisodes({ updates, roleplay, reader }: WeeklyProps & { reader?: string }) {
  const labels = weeklyLabels
  const [zone, setZone] = useState('Asia/Shanghai')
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
  const rows = updates ? weeklyRows(updates, follows, currentWatches?.progress) : []
  const entries = rows.map(item => {
    const key = episodeKey(item)
    const aired = item.status === 'aired'
    const available = aired && roleplay?.find(episode => episodeKey(episode) === key && episode.episode === item.episode)
    const continues = aired && chatted?.has(key)
    return <li key={key}>
      <a className="folio-weekly-row" href={aired ? roleplayChapterHref(item.work, item.chapter) : '/work/' + item.work}>
        <strong>{item.workName}</strong>
        <span>{labels.episode(item.episode)}</span>
        <span>{labels[item.status]}
          {aired && watched ? ' · ' + (watched.has(key) ? labels.watched : labels.unwatched) : ''}
        </span>
        {item.airedAt && <time dateTime={item.airedAt}>{weeklyLocalTime(item.airedAt, zone)}</time>}
      </a>
      <div className="folio-weekly-actions">
        {continues ? <a className="ui-btn" href={weeklyChapterHref(item, true)}>{labels.resume}</a>
          : available && <a className="ui-btn" href={watchEpisodeHref(available)}>找角色</a>}
        {follows && <button className="ui-btn folio-weekly-follow" type="button" aria-pressed={follows.has(item.work)}
          disabled={saving} onClick={() => void toggleFollow(item.work)}>{follows.has(item.work) ? labels.unfollow : labels.follow}</button>}
      </div>
    </li>
  })
  return <section className="folio-weekly-updates" aria-labelledby="weekly-updates-heading">
    <h2 id="weekly-updates-heading">{labels.title}</h2>
    {updates === null && <p role="status">{labels.failed} <a href="/works">浏览作品</a></p>}
    {followError && <p role="status">{followError === 'load' ? labels.followsError : labels.followError}</p>}
    {currentWatches && !watched && <p role="status">{labels.watchesError}</p>}
    {entries.length > 0 && <ul className="folio-weekly-list">{entries.slice(0, previewSize)}</ul>}
    {entries.length > previewSize && <details className="folio-weekly-more">
      <summary>其余 {entries.length - previewSize} 集</summary>
      <ul className="folio-weekly-list">{entries.slice(previewSize)}</ul>
    </details>}
  </section>
}
