import { useRouter } from '@tanstack/react-router'
import { track } from '../analytics/events'
import { useEffect, useRef, useState } from 'react'
import {
  accountSnapshot, ensureGuestSession, isGuestTrialError, ReaderRequestError, refresh, request, useAccount,
} from '../reader/account'
import { episodeRoleplayHref } from './episode-roleplay-links'
import type { LatestUpdate } from './latest-updates'
import { publicRoleplayStatus } from './roleplay-status'

export type EpisodeWatchTarget = Pick<LatestUpdate, 'work' | 'chapter' | 'episode' | 'href' | 'revision'>

export function watchEpisodeHref(target: EpisodeWatchTarget) {
  return episodeRoleplayHref(target.href, { kind: 'episode', revision: target.revision })
}

type WatchState = { episode: number; revision?: number; status: string; watched: boolean }
type Failure = 'offline' | 'updated' | 'account' | 'login'

// Keep the confirmed response in this tab only, never in history or storage.
type Opening = { href: string; reader?: string; status: NonNullable<Awaited<ReturnType<typeof publicRoleplayStatus>>>; data: WatchState }
let opening: Opening | undefined

export function pendingEpisode(href: string, reader?: string) {
  return opening?.href === href && opening.reader === reader ? opening : undefined
}

export function clearOpening(value: Opening) {
  if (opening === value) opening = undefined
}

// Only a source-page button calls this function. Page loads and roleplay links
// use the watch record in the backend without changing it.
async function openWatchedEpisode(target: EpisodeWatchTarget, reader: string | undefined, signal: AbortSignal): Promise<Failure | Opening> {
  const path = `roleplay/${target.work}/${target.chapter}`
  const sameReader = () => {
    const account = accountSnapshot()
    return account === null ? reader === undefined : account && account !== 'error' && account.id === reader
  }

  try {
    const [publicStatus, record] = await Promise.all([
      publicRoleplayStatus(target.work, target.chapter, 4000, signal),
      request(path, undefined, reader, false, signal).catch(error => {
        if (!reader && error instanceof ReaderRequestError && error.status === 401) return undefined
        throw error
      }),
    ])
    signal.throwIfAborted()
    if (!publicStatus) return 'offline'
    if (publicStatus.status !== 'aired' || publicStatus.episode !== target.episode || publicStatus.revision !== target.revision) return 'updated'
    const ready = (data: WatchState): Opening => ({ href: watchEpisodeHref(target), reader, status: publicStatus, data })
    const active = await request('state', undefined, undefined, false, signal)
    signal.throwIfAborted()
    if (!sameReader() || (active?.id ?? undefined) !== reader) return 'account'

    if (record && (record.status !== 'aired' || record.episode !== target.episode ||
      (record.watched && record.revision !== target.revision))) return 'updated'
    if (record?.watched === true) return ready(record)

    const id = reader ?? await ensureGuestSession(signal)
    signal.throwIfAborted()
    if (!sameReader()) return 'account'
    const confirmed: WatchState = await request(path + '/confirm', {
      watched: true, expectedRevision: target.revision, expectedEpisode: target.episode,
    }, id, false, signal)
    if (!sameReader()) return 'account'
    if (!confirmed.watched || confirmed.status !== 'aired' ||
      confirmed.episode !== target.episode || confirmed.revision !== target.revision) return 'updated'
    return ready(confirmed)
  } catch (error) {
    signal.throwIfAborted()
    if (isGuestTrialError(error)) return 'login'
    if (error instanceof ReaderRequestError) {
      if (error.code === 'revision_changed' || error.code === 'not_available') return 'updated'
      if (error.status === 401 || error.status === 409) return 'account'
    }
    return 'offline'
  }
}

const errorMessage = {
  offline: '暂时连不上本集对话，请重试。',
  updated: '本集的角色场景已更新，请重新选择。',
  account: '登录状态已变化，请确认后再试。',
  login: '请登录后继续。',
} satisfies Record<Failure, string>

export function EpisodeWatchButton({ target, className, staticPage, hero }: {
  hero?: boolean
  target: EpisodeWatchTarget
  className: string
  staticPage?: boolean
}) {
  const href = watchEpisodeHref(target)
  if (staticPage) return <a className={className} href={href}>聊第 {target.episode} 集</a>
  return <InteractiveWatchButton key={href} hero={hero} target={target} href={href} className={className} />
}

function InteractiveWatchButton({ target, href, className, hero }: {
  hero?: boolean
  target: EpisodeWatchTarget
  href: string
  className: string
}) {
  const router = useRouter({ warn: false })
  const account = useAccount()
  const active = useRef<AbortController>(null)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<Failure>()
  useEffect(() => {
    function cancel() {
      active.current?.abort()
      active.current = null
    }
    function restore(event: PageTransitionEvent) {
      if (event.persisted) {
        cancel()
        setPending(false)
      }
    }
    window.addEventListener('pagehide', cancel)
    window.addEventListener('pageshow', restore)
    return () => {
      cancel()
      window.removeEventListener('pagehide', cancel)
      window.removeEventListener('pageshow', restore)
    }
  }, [])

  async function open() {
    if (active.current || account === undefined) return
    if (account === 'error') {
      await refresh()
      return
    }
    if (hero) track('hero_chat_click', target.href)
    const controller = new AbortController()
    active.current = controller
    setPending(true)
    setFailure(undefined)
    try {
      const result = await openWatchedEpisode(target, account?.id, controller.signal)
      if (controller.signal.aborted) return
      if (typeof result === 'string') {
        setFailure(result)
        if (result === 'account') void refresh()
      } else {
        opening = result
        // Discard an unclaimed response if navigation is interrupted.
        window.setTimeout(() => clearOpening(result), 10000)
        try {
          await router.navigate({ href })
        } catch (error) {
          clearOpening(result)
          throw error
        }
      }
    } catch {
      if (!controller.signal.aborted) setFailure('offline')
    } finally {
      if (!controller.signal.aborted) {
        active.current = null
        setPending(false)
      }
    }
  }

  return <div className="folio-watch-entry" data-opening={pending || undefined}>
    {failure === 'updated' ? <a className={className} href={episodeRoleplayHref(target.href)}>查看本集场景</a>
      : failure === 'login' ? <a className={className} href={'/login?returnTo=' + encodeURIComponent(href)}>登录后继续</a>
        : <button className={className} type="button" onClick={() => void open()}
          aria-busy={pending} disabled={pending || account === undefined}>
          {account === 'error' ? '重试登录状态' : `看完了，聊第 ${target.episode} 集`}
        </button>}
    {failure && <p role="status">{errorMessage[failure]}</p>}
  </div>
}
