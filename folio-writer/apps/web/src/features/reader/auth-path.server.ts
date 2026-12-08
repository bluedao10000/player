import { explorationRequestAllowed } from '@anime/shared/exploration'

export const readerAuthPrefix = '/reader-auth/'

const reads = new Set(['state', 'methods', 'membership', 'callback/wechat'])
const writes = new Set([
  'analytics', 'code', 'verify', 'logout', 'merge', 'bookmark', 'progress',
  'email/link', 'membership/checkout', 'wechat/start', 'wechat/link',
])

export function readerAuthAction(pathname: string) {
  try {
    const segments = pathname.slice(readerAuthPrefix.length).split('/').map(decodeURIComponent)
    return segments.some(segment => /[/\\]/.test(segment)) ? '' : segments.join('/')
  } catch {
    return ''
  }
}

export function readerAuthActionAllowed(path: string, post: boolean) {
  return (post ? writes : reads).has(path) || explorationRequestAllowed(path, post)
}
