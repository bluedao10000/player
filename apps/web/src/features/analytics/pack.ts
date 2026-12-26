import { landingPack } from '../worlds/landing-pack'

function enabled() {
  try {
    return typeof window !== 'undefined' &&
      (location.origin === 'https://www.codeiy.com' || ['localhost', '127.0.0.1'].includes(location.hostname)) &&
      localStorage.getItem('folio.baidu.enabled') !== '0' && localStorage.getItem('folio.analytics.consent') !== 'off' &&
      !/bot|crawler|spider|preview|headless/i.test(navigator.userAgent)
  } catch { return false }
}

function visit(create: boolean) {
  if (!enabled()) return
  const pack = landingPack(location.search)
  if (!pack) return
  try {
    const key = 'folio.pack.' + pack
    let visitor = sessionStorage.getItem(key)
    if (!visitor && create) {
      visitor = crypto.randomUUID()
      sessionStorage.setItem(key, visitor)
    }
    if (visitor) return pack + '/' + visitor
  } catch { /* Storage is optional. */ }
}

export function recordLanding() {
  const id = visit(true)
  if (!id) return
  void fetch('/reader-auth/pack/visit', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Pack-Visit': id },
    body: '{}', referrerPolicy: 'no-referrer', keepalive: true,
  }).catch(() => {})
}

export function packHeaders(path: string): Record<string, string> {
  const id = visit(false)
  if (!id) return {}
  const [, work, chapter] = /^(?:exploration|roleplay)\/([^/?]+)(?:\/([^/?]+))?/.exec(path) ?? []
  const [, , currentWork, , currentChapter] = location.pathname.split('/')
  const target = currentChapter || new URLSearchParams(location.search).get('chapter')
  if (!work || work !== currentWork || (path.startsWith('roleplay/') && chapter !== target)) return {}
  return { 'X-Pack-Visit': id }
}
