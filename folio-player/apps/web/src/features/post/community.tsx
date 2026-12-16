import { track } from '../analytics/events'

export function communityUrl(value?: string) {
  if (!value?.startsWith('https://')) return
  try {
    const url = new URL(value)
    const host = url.hostname.replace(/\.$/, '')
    if (url.username || url.password || url.port || !host.includes('.') ||
      /(^|\.)(localhost|localdomain|local|internal|lan|test|home|arpa)$|^[\d.]+$|:/i.test(host)) return
    return url.href
  } catch { return }
}

export function CommunityLink({ trial = false }: { trial?: boolean }) {
  const href = communityUrl(import.meta.env.VITE_FOLIO_COMMUNITY_URL)
  if (!href) return null
  return <a href={href} className="community-link" target="_blank" rel="noopener noreferrer"
    onClick={() => track('community_click')}>
    {trial ? '许愿新番' : import.meta.env.VITE_FOLIO_COMMUNITY_LABEL?.trim() || '追番同好群 · 许愿新番'}
  </a>
}
