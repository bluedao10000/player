import { episodeRoleplayHref, episodeRoleplayTarget, roleplayChapterHref, roleplaySlug } from './episode-roleplay-links'

// Reconstruct an approved public route. Never copy the current location or its query.
export function cardUrl(origin: string, path: string, role: boolean) {
  const site = new URL(origin)
  if (site.origin !== origin || site.protocol !== 'https:' || !path.startsWith('/work/')) return
  const input = new URL(path, origin)
  if (input.origin !== origin) return
  const parts = input.pathname.split('/')
  const work = parts[2], chapter = parts[4]
  if (parts[1] !== 'work' || !roleplaySlug(work) ||
    !(parts.length === 3 || (parts.length === 5 && parts[3] === 'chapter' && roleplaySlug(chapter)))) return
  let href: string
  if (role) {
    const target = episodeRoleplayTarget(input.searchParams)
    if (!chapter || target.kind !== 'scene') return
    href = episodeRoleplayHref(roleplayChapterHref(work, chapter), target)
  } else {
    href = chapter && work !== 'tidepost' ? roleplayChapterHref(work, chapter) + '?explore=1'
      : '/work/' + work + '?explore=1&' + (chapter ? 'chapter=' + chapter : 'contextKind=work')
  }
  const url = new URL(href, origin)
  url.searchParams.set('utm_source', 'folio')
  url.searchParams.set('utm_medium', 'share')
  url.searchParams.set('utm_campaign', role ? 'roleplay-card' : 'answer-card')
  return url.href
}
