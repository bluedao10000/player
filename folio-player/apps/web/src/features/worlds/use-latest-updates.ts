import { useEffect, useState } from 'react'
import { latestUpdates } from './latest-updates'
import { homeFeaturedRevision, type HomeUpdates } from './home-agent'
import type { discoverHome } from './discover'

const refreshAfter = 60_000
const expiresAfter = 180_000

export function useLatestUpdates(page: Awaited<ReturnType<typeof discoverHome>>) {
  const { latest: initial, latestFetchedAt: fetchedAt, featuredChapter, featuredRevision } = page
  const [state, setState] = useState<{ page: typeof page; updates: HomeUpdates }>()
  useEffect(() => {
    let lastAttempt = initial === null ? 0 : fetchedAt
    let lastSuccess = initial === null && featuredRevision === undefined ? 0 : fetchedAt
    const controller = new AbortController()
    let pending = false
    async function refresh() {
      if (document.visibilityState !== 'visible') return
      const now = Date.now()
      if (lastSuccess && now - lastSuccess >= expiresAfter) {
        lastSuccess = 0
        setState({ page, updates: { latest: null } })
      }
      if (pending || now - lastAttempt < refreshAfter) return
      lastAttempt = now
      pending = true
      try {
        const latest = await latestUpdates(controller.signal, true)
        if (controller.signal.aborted || latest === null) return
        const revision = await homeFeaturedRevision(featuredChapter, latest, controller.signal)
        if (controller.signal.aborted) return
        lastSuccess = Date.now()
        setState({ page, updates: { latest, featuredRevision: revision } })
      } finally {
        pending = false
      }
    }
    void refresh()
    const timer = window.setInterval(refresh, 15_000)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('pageshow', refresh)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('pageshow', refresh)
    }
  }, [page, initial, fetchedAt, featuredChapter, featuredRevision])
  return state?.page === page ? state.updates : page
}
