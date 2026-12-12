import { messagesFor } from '../i18n/catalog'
import type { PlainMessageKey } from '../i18n/schema'
import { resetAnalyticsIdentity, track } from '../analytics/events'
import { useEffect, useSyncExternalStore } from 'react'
import {
  readBookmarks,
  setBookmark,
  useBrowserRecord,
  type Bookmark,
} from './bookmarks'

export type Position = Bookmark & {
  titleLang?: string
  workLang?: string
  excerptLang?: string
  sourceTitle?: string
  sourceWork?: string
  sourceExcerpt?: string
  anchor: string
  percent: number
  excerpt: string
  recordedAt: number
}

export function positionLanguage(text: string, lang?: string) {
  return lang || (/\p{Script=Han}/u.test(text) ? 'zh-CN' : 'und')
}

export function legacyReaderText(text: string, lang?: string) {
  return positionLanguage(text, lang) === 'zh-CN' && /\p{Script=Han}/u.test(text) &&
    !/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text) ? text : ''
}

export function progressPayload(position: Position) {
  const { title, work, excerpt, titleLang, workLang, excerptLang, sourceTitle, sourceWork, sourceExcerpt, ...location } = position
  // Old reader APIs store only the top-level fields. The updated API uses the
  // nested text and its languages together, even during a mixed rollout.
  return {
    ...location,
    title: (sourceTitle === undefined ? legacyReaderText(title, titleLang) : legacyReaderText(sourceTitle)) || '章节',
    work: (sourceWork === undefined ? legacyReaderText(work, workLang) : legacyReaderText(sourceWork)) || '作品',
    excerpt: sourceExcerpt === undefined ? legacyReaderText(excerpt, excerptLang) : legacyReaderText(sourceExcerpt),
    localized: {
      title, work, excerpt,
      titleLang: positionLanguage(title, titleLang), workLang: positionLanguage(work, workLang),
      excerptLang: positionLanguage(excerpt, excerptLang),
    },
  }
}
type Reader = {
  id: string
  email: string | null
  plan: 'free' | 'plus' | 'pro'
  planUntil: string | null
  wechatLinked?: boolean
  googleLinked?: boolean
  googleVerifiedEmail?: string
  wallets?: string[]
  pending: boolean
  bookmarks: Bookmark[]
  positions: Position[]
}
type Account = Reader | null | undefined | 'error'
let current: Account
let revision = 0
const listeners = new Set<() => void>()
const channel = 'folio.identity-change'
function notify(value: Account) {
  current = value
  listeners.forEach((l) => l())
}
const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
export async function refresh() {
  const version = ++revision
  try {
    const value = (await request('state')) as Reader | null
    if (version === revision) notify(value)
  } catch {
    if (version === revision) notify('error')
  }
}
export function identityChanged() {
  notify(undefined)
  try {
    localStorage.setItem(channel, crypto.randomUUID())
  } catch {}
  return refresh()
}
let mounts = 0
export function useAccount() {
  const state = useSyncExternalStore(
    subscribe,
    () => current,
    () => undefined,
  )
  useEffect(() => {
    if (mounts++ === 0) {
      void refresh()
      window.addEventListener('pageshow', restore)
      window.addEventListener('storage', changed)
    }
    return () => {
      if (--mounts === 0) {
        window.removeEventListener('pageshow', restore)
        window.removeEventListener('storage', changed)
      }
    }
  }, [])
  return state
}
function changed(e: StorageEvent) {
  if (e.key === channel) {
    notify(undefined)
    void refresh()
  }
}
function restore(e: PageTransitionEvent) {
  if (e.persisted) {
    notify(undefined)
    void refresh()
  }
}
export class ReaderRequestError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly issues?: string[]) {
    super(message)
  }
}
export function isCreditError(error: unknown) {
  return error instanceof ReaderRequestError && (error.status === 402 || error.code === 'credits_exhausted')
}
export function readerError(
  error: unknown,
  t: ReturnType<typeof messagesFor>['t'],
  fallback: PlainMessageKey,
  action?: 'verify' | 'code',
) {
  if (!(error instanceof ReaderRequestError)) return t(fallback)
  if (error.status === 429) return t('auth.tryLater')
  if (error.status === 401) return t('billing.authRequired')
  if (action && error.status === 400) return t(action === 'verify' ? 'auth.invalidCode' : 'auth.invalidEmail')
  return t(fallback)
}

export async function request(
  path: string,
  data?: unknown,
  reader?: string,
  keepalive = false,
  signal?: AbortSignal,
) {
  const response = await fetch('/reader-auth/' + path, {
    method: data === undefined ? 'GET' : 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      'X-Reader-ID': reader ?? '',
    },
    body: data === undefined ? undefined : JSON.stringify(data),
    keepalive,
    signal,
  })
  if (!response.ok) {
    if (reader && (response.status === 401 || response.status === 409))
      void refresh()
    const result = await response.json().catch(() => ({}))
    const issues = result?.diagnostic?.issues
    throw new ReaderRequestError(result?.error || messagesFor('zh').t('auth.accountUnavailable'), response.status, result?.code,
      response.status === 422 && Array.isArray(issues) && issues.every(item => typeof item === 'string') ? issues : undefined)
  }
  if (path === 'logout') resetAnalyticsIdentity()
  if (response.status === 204) return null
  if (response.status === 202) {
    const body = await response.text()
    return body ? JSON.parse(body) : null
  }
  return response.json()
}
export function useShelf() {
  const reader = useAccount()
  const local = useBrowserRecord(readBookmarks)
  const items =
    reader === null
      ? local
      : reader && reader !== 'error'
        ? reader.bookmarks
        : undefined
  async function save(item: Bookmark, saved: boolean) {
    if (reader === null) {
      const ok = setBookmark(item, saved)
      if (ok && saved) track('bookmark_add', item.href)
      return ok
    }
    if (!reader || reader === 'error') return false
    try {
      await request('bookmark', { ...item, saved }, reader.id)
      if (saved) track('bookmark_add', item.href)
      await refresh()
      return true
    } catch {
      return false
    }
  }
  return { items, save, reader }
}
export function accountSnapshot() {
  return current
}
export function lastPosition(reader: Reader) {
  const last = reader.positions[0]
  return last
    ? { ...last, titleLang: positionLanguage(last.title, last.titleLang), workLang: positionLanguage(last.work, last.workLang),
        excerptLang: positionLanguage(last.excerpt, last.excerptLang), resume: last.href + '#' + (last.anchor || 'resume') }
    : null
}
