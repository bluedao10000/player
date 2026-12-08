import { defaultLocale } from './locale'

export const globalHome = '/' + defaultLocale + '/'
export const globalSitemap = globalHome + 'sitemap.xml'

const slug = '[a-z0-9]+(?:-[a-z0-9]+)*'
const publicWorldPath = new RegExp(`^/work/(${slug})(?:/(character|chapter|scene)/(${slug}))?$`)
const localizedWorldPath = new RegExp(`^${globalHome}anime/(${slug})(?:/(character|chapter|scene)/(${slug}))?$`)

export function localizedPath(path: string) {
  const match = publicWorldPath.exec(path)
  if (!match) return
  return globalHome + 'anime/' + match[1] + (match[2] ? '/' + match[2] + '/' + match[3] : '')
}

export function localizedWorld(path: string) {
  const match = localizedWorldPath.exec(path)
  if (!match) return
  return { work: match[1], kind: match[2], slug: match[3] }
}
