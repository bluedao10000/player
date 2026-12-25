import type { WeeklyUpdate } from './weekly-updates'

export function featuredWork(
  items: { slug: string }[],
  works = import.meta.env.VITE_FOLIO_HOME_FEATURED_WORKS ?? '',
  until = import.meta.env.VITE_FOLIO_HOME_FEATURED_UNTIL ?? '',
  now = Date.now(),
) {
  if (until && !(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(until) && now < Date.parse(until))) return
  return works.split(/[,\s]+/).find((slug: string) =>
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) && items.some(item => item.slug === slug))
}

export function homeSchedule(
  items: { slug: string; title: string }[], updates: WeeklyUpdate[] | null, pinned?: string,
) {
  const titles = new Map(items.map(item => [item.slug, item.title]))
  const weekly = updates?.map(item => ({ ...item, workName: titles.get(item.work) || item.workName })) ?? null
  const episode = weekly?.filter(item => item.work === pinned && item.status === 'aired')
    .sort((a, b) => b.episode - a.episode)[0]
  if (weekly && episode) weekly.unshift(...weekly.splice(weekly.indexOf(episode), 1))
  return { weekly, episode }
}
