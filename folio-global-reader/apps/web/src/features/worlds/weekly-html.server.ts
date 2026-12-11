import { escape } from '../global/markup'
import type { PublishedLocale } from '../i18n/registry'
import { weeklyLabels } from './weekly-labels'
import { episodeKey, weeklyChapterHref, type WeeklyUpdate } from './weekly-updates'

export function renderWeeklyUpdates(updates: WeeklyUpdate[], locale: PublishedLocale, localized: boolean, watched?: Set<string>) {
  if (!updates.length) return ''
  const labels = weeklyLabels[locale]
  const rows = updates.map(item => {
    const status = item.status === 'aired' && watched
      ? labels[item.status] + ' · ' + (watched.has(episodeKey(item)) ? labels.watched : labels.unwatched)
      : labels[item.status]
    return `<li><a class="folio-weekly-row" href="${escape(weeklyChapterHref(item, localized ? locale : undefined))}">
<strong>${escape(item.workName)}</strong><span>${escape(labels.episode(item.episode) + ' · ' + status)}</span></a></li>`
  })
  return `<section class="folio-weekly-updates" aria-labelledby="weekly-updates-heading"><h2 id="weekly-updates-heading">${escape(labels.title)}</h2><ul class="folio-weekly-list">${rows.join('')}</ul></section>`
}
