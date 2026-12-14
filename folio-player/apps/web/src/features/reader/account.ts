import { packHeaders, resetAnalyticsIdentity, track } from '../analytics/events'
import { useEffect, useSyncExternalStore } from 'react'
import {
  readBookmarks,
  setBookmark,
  useBrowserRecord,
  type Bookmark,
} from './bookmarks'

export type Position = Bookmark & {
  anchor: string
  percent: number
  excerpt: string
  recordedAt: number
}
type Reader = {
  id: string
  email: string | null
  plan: 'free' | 'plus' | 'pro'
  planUntil: string | null
  wechatLinked: boolean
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
  if (value && value !== 'error') forgetGuest()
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
// Only the public id is cached. The proxy authenticates each chat with its own HttpOnly cookie.
const guestKey = 'folio.guest-id'
let guestId: string | undefined
let provisioning: Promise<string> | undefined

export function cachedGuestId() {
  if (guestId) return guestId
  try { return sessionStorage.getItem(guestKey) ?? undefined } catch { return undefined }
}

function forgetGuest() {
  guestId = undefined
  provisioning = undefined
  try { sessionStorage.removeItem(guestKey) } catch {}
}

export function ensureGuestSession(signal?: AbortSignal): Promise<string> {
  if (provisioning) return provisioning
  const pending = request('guest/session', {}, undefined, false, signal).then(({ id }: { id: string }) => {
    if (current && current !== 'error') throw new ReaderRequestError('登录账户已切换，请再试一次。', 409)
    guestId = id
    try { sessionStorage.setItem(guestKey, id) } catch {}
    return id
  }).catch(error => {
    if (provisioning === pending) forgetGuest()
    throw error
  }).finally(() => {
    if (provisioning === pending) provisioning = undefined
  })
  provisioning = pending
  return pending
}

export function isGuestTrialError(error: unknown): error is ReaderRequestError {
  return error instanceof ReaderRequestError &&
    (error.code === 'guest_trial_exhausted' || error.code === 'guest_trial_unavailable')
}

export function isCreditError(error: unknown) {
  return error instanceof ReaderRequestError && (error.status === 402 || error.code === 'credits_exhausted')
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
      ...(data !== undefined && reader && reader === cachedGuestId() ? packHeaders() : {}),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
    keepalive,
    signal,
  }).catch(error => {
    if (signal?.aborted) throw error
    throw new ReaderRequestError('连接中断，请重试。', 0)
  })
  if (!response.ok) {
    const result = await response.json().catch(() => ({}))
    if (reader && (response.status === 401 || response.status === 409) && result?.code !== 'guest_trial_exhausted') {
      if (response.status === 401) forgetGuest()
      void refresh()
    }
    const issues = result?.diagnostic?.issues
    throw new ReaderRequestError(result?.error || '账户暂时连不上，请重试。', response.status, result?.code,
      response.status === 422 && Array.isArray(issues) && issues.every(item => typeof item === 'string') ? issues : undefined)
  }
  if (path === 'logout' || path === 'verify') forgetGuest()
  if (path === 'logout') resetAnalyticsIdentity()
  return response.status === 204 ? null : response.json()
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
    ? { ...last, resume: last.href + '#' + (last.anchor || 'resume') }
    : null
}
