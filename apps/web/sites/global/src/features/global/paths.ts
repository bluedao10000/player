import { defaultLocale } from './locale'
import { isAppLocale, type AppLocale, type ReaderView } from '../i18n/registry'

export const globalHome = '/' + defaultLocale + '/'
export const globalSitemap = globalHome + 'sitemap.xml'

const slug = '[a-z0-9]+(?:-[a-z0-9]+)*'
const publicWorldPath = new RegExp(`^/work/(${slug})(?:/(character|chapter|scene)/(${slug}))?$`)
const localizedWorldPath = new RegExp(`^${globalHome}anime/(${slug})(?:/(character|chapter|scene)/(${slug}))?$`)

export function localizedPath(path: string) {
  const parsed = parseReaderHref(path)
  if (!parsed || parsed.suffix || (parsed.locale && (parsed.locale !== defaultLocale || !parsed.alias))) return
  const { page } = parsed
  if (page.kind === 'work' || page.kind === 'detail') return pageHref(page, defaultLocale)
}

export function localizedWorld(path: string) {
  const match = localizedWorldPath.exec(path)
  if (!match) return
  return { work: match[1], kind: match[2], slug: match[3] }
}

export type Directory = 'works' | 'characters' | 'stories'
export type DetailKind = 'chapter' | 'character' | 'scene'
export type PageId =
  | { kind: 'home' }
  | { kind: 'login' }
  | { kind: 'shelf' }
  | { kind: 'me' }
  | { kind: 'directory'; directory: Directory }
  | { kind: 'work'; work: string }
  | { kind: 'detail'; work: string; detail: DetailKind; slug: string }
  | { kind: 'knowledge'; id?: string }
  | { kind: 'play'; slug: string }

export const readerSlug = new RegExp(`^${slug}$`)
export const readerPlaySlug = /^[a-z0-9][a-z0-9-]*$/
export const readerKnowledgeId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const directoryPath = /^(works|characters|stories)$/
const legacyStory = new RegExp(`^/story/(${slug})$`)

export function originPath(page: PageId) {
  switch (page.kind) {
    case 'home': return '/'
    case 'directory': return '/' + page.directory
    case 'work': return '/work/' + page.work
    case 'detail': return `/work/${page.work}/${page.detail}/${page.slug}`
    case 'knowledge': return page.id ? '/knowledge/' + page.id : '/knowledge'
    case 'play': return '/play/' + page.slug
    default: return '/' + page.kind
  }
}

export function pageHref(page: PageId, locale: AppLocale) {
  return '/' + locale + originPath(page).replace(/^\/work\//, '/anime/')
}

export function parseReaderHref(raw: unknown): { page: PageId; locale?: AppLocale; suffix: string; alias: boolean } | undefined {
  if (typeof raw !== 'string' || !raw.startsWith('/')) return
  const boundary = raw.search(/[?#]/)
  const suffix = boundary < 0 ? '' : raw.slice(boundary)
  const pathname = boundary < 0 ? raw : raw.slice(0, boundary)
  if (/[\\\x00-\x1f\x7f]/.test(pathname) || pathname.includes('//') || pathname.includes('%') || pathname.split('/').some(segment => segment === '.' || segment === '..')) return
  const first = pathname.split('/')[1]
  const locale = isAppLocale(first) ? first : undefined
  const path = (locale ? pathname.slice(first.length + 1) : pathname).replace(/\/$/, '') || '/'
  const directory = path.slice(1)
  const world = publicWorldPath.exec(locale ? path.replace(/^\/anime\//, '/work/') : path)
  const story = legacyStory.exec(path)
  const play = path.slice('/play/'.length)
  const id = path.slice('/knowledge/'.length)
  let page: PageId
  if (path === '/') page = { kind: 'home' }
  else if (directoryPath.test(directory)) page = { kind: 'directory', directory: directory as Directory }
  else if (world) page = world[2]
    ? { kind: 'detail', work: world[1], detail: world[2] as DetailKind, slug: world[3] }
    : { kind: 'work', work: world[1] }
  else if (story) page = { kind: 'detail', work: 'tidepost', detail: 'chapter', slug: story[1] }
  else if (path === '/character/mio') page = { kind: 'detail', work: 'tidepost', detail: 'character', slug: 'mio' }
  else if (path === '/login') page = { kind: 'login' }
  else if (path === '/me' || (locale && path === '/account')) page = { kind: 'me' }
  else if (path === '/shelf') page = { kind: 'shelf' }
  else if (path === '/knowledge') page = { kind: 'knowledge' }
  else if (path.startsWith('/knowledge/') && readerKnowledgeId.test(id)) page = { kind: 'knowledge', id }
  else if (path.startsWith('/play/') && readerPlaySlug.test(play)) page = { kind: 'play', slug: play }
  else return
  return { page, locale, suffix, alias: pathname !== (locale ? pageHref(page, locale) : originPath(page)) }
}

export function sameReaderPage(a: string, b: string) {
  if (a === b) return true
  const left = parseReaderHref(a)
  const right = parseReaderHref(b)
  return Boolean(left && right && originPath(left.page) === originPath(right.page))
}

export function displayHref(raw: string, view: ReaderView) {
  const parsed = view.localized ? parseReaderHref(raw) : undefined
  return parsed ? pageHref(parsed.page, view.locale) + parsed.suffix : raw
}

export function publicReaderPage(page: PageId) {
  return page.kind === 'home' || page.kind === 'directory' || page.kind === 'work' || page.kind === 'detail'
}
