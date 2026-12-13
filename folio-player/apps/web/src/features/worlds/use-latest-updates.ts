import { useEffect, useState } from 'react'
import { latestUpdates, type LatestUpdate } from './latest-updates'

const refreshAfter = 60_000
const expiresAfter = 180_000

export function useLatestUpdates(initial: LatestUpdate[] | null, fetchedAt: number) {
  const [items, setItems] = useState(initial)
  useEffect(() => {
    setItems(initial)
    let lastAttempt = initial ? fetchedAt : 0
    let lastSuccess = lastAttempt
    const controller = new AbortController()
    let pending = false
    async function refresh() {
      if (document.visibilityState !== 'visible') return
      const now = Date.now()
      if (now - lastSuccess >= expiresAfter) setItems(null)
      if (pending || now - lastAttempt < refreshAfter) return
      lastAttempt = now
      pending = true
      const result = await latestUpdates(controller.signal)
      pending = false
      if (controller.signal.aborted || result === null) return
      lastSuccess = Date.now()
      setItems(result)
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
  }, [initial, fetchedAt])
  return items
}
