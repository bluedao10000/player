import { escape } from '../global/markup'
import type { PublishedLocale } from '../i18n/registry'
import { weeklyLabels } from './weekly-labels'
import { episodeKey, weeklyChapterHref, weeklyLocalTime, weeklyRows, type WeeklyUpdate, type WeeklyProgress } from './weekly-updates'

type WeeklyReader = {
  progress?: WeeklyProgress
  follows?: Set<string>
  followPath?: string
  id?: string
  progressFailed?: boolean
  followsFailed?: boolean
}

export function renderWeeklyUpdates(updates: WeeklyUpdate[] | null, locale: PublishedLocale, localized: boolean, reader?: WeeklyReader) {
  const labels = weeklyLabels[locale]
  const rows = updates && weeklyRows(updates, reader?.follows, reader?.progress)
  const content = !rows?.length ? `<p>${escape(updates ? labels.empty : labels.failed)}</p>` : `<ul class="folio-weekly-list">${rows.map(item => {
    const key = episodeKey(item)
    const status = item.status === 'aired' && reader?.progress?.watched
      ? labels[item.status] + ' · ' + (reader.progress.watched.has(key) ? labels.watched : labels.unwatched)
      : labels[item.status]
    const following = reader?.follows?.has(item.work) ?? false
    const time = item.airedAt ? `<time datetime="${escape(item.airedAt)}">${escape(weeklyLocalTime(item.airedAt, locale, 'UTC'))} UTC</time>` : ''
    const follow = reader?.followPath && reader.follows
      ? `<button class="ui-btn folio-weekly-follow" type="button" data-weekly-follow="${escape(item.work)}" aria-pressed="${following}">${escape(following ? labels.unfollow : labels.follow)}</button>` : ''
    const resume = reader?.progress?.chatted.has(key)
      ? `<a class="ui-btn" href="${escape(weeklyChapterHref(item, localized ? locale : undefined, true))}">${escape(labels.resume)}</a>` : ''
    return `<li><a class="folio-weekly-row" href="${escape(weeklyChapterHref(item, localized ? locale : undefined))}">
<strong>${escape(item.workName)}</strong><span>${escape(labels.episode(item.episode))}</span><span>${escape(status)}</span>${time}</a><div class="folio-weekly-actions">${resume}${follow}</div></li>`
  }).join('')}</ul>`
  const controls = reader?.followPath && reader.id ? ` data-weekly-reader="${escape(reader.id)}" data-weekly-follow-path="${escape(reader.followPath)}" data-weekly-follow-error="${escape(labels.followError)}"` : ''
  return `<section class="folio-weekly-updates" aria-labelledby="weekly-updates-heading"${controls}><h2 id="weekly-updates-heading">${escape(labels.title)}</h2>
${reader?.progressFailed ? `<p role="status">${escape(labels.watchesError)}</p>` : ''}
${reader?.followsFailed ? `<p role="status">${escape(labels.followsError)}</p>` : ''}${content}</section>`
}
