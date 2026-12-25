import { originPath, parseReaderHref } from '../global/paths'
import { isPublishedLocale } from '../i18n/registry'
// Only public route identifiers and enumerated acquisition labels leave this module.
const prefix = 'folio.analytics.'
const consentKey = prefix + 'consent'
const optedOut = 'off'
export function consent() {
  try {
    const preference = localStorage.getItem(consentKey)
    if (preference !== null) return preference === optedOut ? '' : preference
    const since = new Date().toISOString()
    localStorage.setItem(consentKey, since)
    return since
  } catch {
    return ''
  }
}
export function resetAnalyticsIdentity() {
  try {
    for (const key of ['anonymous', 'visit'])
      localStorage.removeItem(prefix + key)
    for (const key of ['session', 'return'])
      sessionStorage.removeItem(prefix + key)
  } catch {
    /* Local storage may be unavailable. */
  }
}
export function choose(enabled: boolean) {
  try {
    if (enabled) localStorage.setItem(consentKey, new Date().toISOString())
    else {
      localStorage.setItem(consentKey, optedOut)
      resetAnalyticsIdentity()
    }
    window.dispatchEvent(new Event('folio-analytics-choice'))
  } catch {
    /* Reading remains available when storage is disabled. */
  }
}
export function analyticsPage(path: string) {
  const parsed = parseReaderHref(path)
  if (parsed?.locale && !isPublishedLocale(parsed.locale)) return
  const pathname = parsed?.locale ? originPath(parsed.page) : path.split(/[?#]/, 1)[0]
  const parts = pathname.replace(/^\/|\/$/g, '').split('/')
  const [root, slug, kind, item] = parts
  const valid = (s: string) =>
    !!s && s.length <= 128 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s)
  if (root === 'work' && valid(slug)) {
    if (parts.length === 2)
      return { page_type: 'work', work_id: slug, content_id: slug }
    if (
      parts.length === 4 &&
      ['chapter', 'character', 'scene'].includes(kind) &&
      valid(item)
    )
      return { page_type: kind, work_id: slug, content_id: item }
  }
  if (
    (root === 'story' || root === 'character') &&
    parts.length === 2 &&
    valid(slug)
  )
    return {
      page_type: root === 'story' ? 'chapter' : 'character',
      work_id: 'tidepost',
      content_id: slug,
    }
  if (
    (parts.length === 1 &&
      ['', 'works', 'stories', 'characters', 'me', 'shelf', 'login'].includes(
        root,
      )) ||
    ['knowledge', 'play'].includes(root)
  )
    return { page_type: root || 'home', work_id: '', content_id: '' }
}
const channels: [string, string, ...string[]][] = [
  ['tieba', 'social', 'tieba.baidu.com'],
  ['baidu', 'organic', 'baidu.com'],
  ['google', 'organic', 'google.com'],
  ['bing', 'organic', 'bing.com'],
  ['xiaohongshu', 'social', 'xiaohongshu.com', 'xhslink.com'],
  ['zhihu', 'social', 'zhihu.com'],
  ['bilibili', 'social', 'bilibili.com', 'b23.tv'],
  ['douyin', 'social', 'douyin.com'],
  ['weibo', 'social', 'weibo.com', 'weibo.cn'],
  ['nga', 'social', 'nga.cn', 'ngabbs.com'],
  ['douban', 'social', 'douban.com'],
  ['wechat', 'social', 'weixin.qq.com'],
  ['qq', 'social', 'qq.com'],
  ['kuaishou', 'social', 'kuaishou.com'],
  ['x', 'social', 'x.com', 't.co'],
  ['reddit', 'social', 'reddit.com'],
  ['folio', 'share'],
]
const campaigns = ['first-readers', 'kusuriya-ep12', 'xhs-profile', 'answer-card', 'roleplay-card']
const media = ['organic', 'social', 'referral', 'email', 'cpc', 'paid', 'direct', 'share']

export function acquisition(search = location.search, referrer = document.referrer, own = location.hostname) {
  const params = new URLSearchParams(search)
  const single = (key: string) => {
    const values = params.getAll(key)
    return values.length === 1 ? values[0].trim().toLowerCase() : ''
  }
  let host = ''
  try { if (referrer) host = new URL(referrer).hostname } catch { /* No usable referrer */ }
  const explicit = channels.find(([name]) => name === single('utm_source'))
  const found = explicit ?? channels.find(([, , ...domains]) =>
    domains.some(domain => host === domain || host.endsWith('.' + domain)))
  const fallback = host && host !== own ? 'referral' : 'direct'
  const medium = single('utm_medium')
  const campaign = single('utm_campaign')
  return {
    source: found?.[0] ?? fallback,
    medium: medium ? (media.includes(medium) ? medium : 'other') : found?.[1] ?? fallback,
    campaign: campaigns.includes(campaign) ? campaign : '',
  }
}
type Session = ReturnType<typeof acquisition> & {
  id: string
  last: number
  owner: string
}
type EventName =
  | 'page_view'
  | 'reading_start'
  | 'reading_progress'
  | 'reading_time'
  | 'chapter_complete'
  | 'bookmark_add'
  | 'scene_return'
  | 'return_visit'
  | 'work_view'
  | 'chapter_view'
  | 'character_view'
  | 'scene_view'
function send(
  data: { anonymous_id: string } & Record<string, unknown>,
  since: string,
  retry = true,
) {
  if (!since || consent() !== since) return
  try {
    if (localStorage.getItem(prefix + 'anonymous') !== data.anonymous_id) return
  } catch {
    return
  }
  const again = () => {
    if (retry) setTimeout(() => send(data, since, false), 1000)
  }
  void fetch('/reader-auth/analytics', {
    method: 'POST',
    credentials: 'same-origin',
    referrerPolicy: 'no-referrer',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    keepalive: true,
  })
    .then((r) => {
      if (r.status >= 500 || r.status === 429) again()
    })
    .catch(again)
}
export function track(
  name: EventName,
  path = location.pathname,
  milestone = 0,
) {
  try {
    if (import.meta.env.VITE_FOLIO_ANALYTICS !== '1') return
    const since = consent()
    const route = analyticsPage(path)
    if (!since || !route) return
    let anonymous = localStorage.getItem(prefix + 'anonymous')
    if (!anonymous) {
      anonymous = crypto.randomUUID()
      localStorage.setItem(prefix + 'anonymous', anonymous)
    }
    let session: Session | null = JSON.parse(
      sessionStorage.getItem(prefix + 'session') || 'null',
    )
    const now = Date.now()
    let returning = false
    if (
      !session ||
      session.owner !== anonymous ||
      now - session.last >= 1800000
    ) {
      const previous = Number(localStorage.getItem(prefix + 'visit'))
      returning = previous > 0 && now - previous >= 1800000
      session = {
        id: crypto.randomUUID(),
        last: now,
        owner: anonymous,
        ...acquisition(),
      }
    }
    session.last = now
    sessionStorage.setItem(prefix + 'session', JSON.stringify(session))
    localStorage.setItem(prefix + 'visit', String(now))
    const base = {
      anonymous_id: anonymous,
      session_id: session.id,
      ...route,
      consent_since: since,
      source: session.source,
      medium: session.medium,
      campaign: session.campaign,
      device_type:
        innerWidth < 768 ? 'mobile' : innerWidth < 1024 ? 'tablet' : 'desktop',
      internal: localStorage.getItem(prefix + 'internal') === '1',
      automated: navigator.webdriver,
    }
    if (returning)
      send(
        {
          ...base,
          event_id: crypto.randomUUID(),
          event_name: 'return_visit',
          milestone: 0,
        },
        since,
      )
    send(
      { ...base, event_id: crypto.randomUUID(), event_name: name, milestone },
      since,
    )
  } catch {
    /* Analytics cannot interrupt a reader action. */
  }
}
let lastView = ''
export function view(path: string) {
  const signature = JSON.stringify([path, history.state?.__TSR_key, consent()])
  if (signature === lastView) return
  lastView = signature
  const type = analyticsPage(path)?.page_type
  track('page_view', path)
  if (
    type === 'work' ||
    type === 'character' ||
    type === 'chapter' ||
    type === 'scene'
  )
    track(`${type}_view`, path)
}
