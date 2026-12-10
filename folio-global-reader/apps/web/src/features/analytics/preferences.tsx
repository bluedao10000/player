import { useMessages } from '../i18n/provider'
import { useEffect, useState } from 'react'
import { useRouterState } from '@tanstack/react-router'
import { choose, consent, track, view } from './events'

export function ReadingStatistics() {
  const { t: copy } = useMessages()

  const path = useRouterState({ select: (s) => s.location.pathname })
  const [since, setSince] = useState('')
  useEffect(() => {
    const sync = () => setSince(consent())
    sync()
    window.addEventListener('storage', sync)
    window.addEventListener('folio-analytics-choice', sync)
    return () => {
      window.removeEventListener('storage', sync)
      window.removeEventListener('folio-analytics-choice', sync)
    }
  }, [])
  useEffect(() => {
    if (!since) return
    view(path)
    const key = 'folio.analytics.return'
    try {
      const target = sessionStorage.getItem(key)
      sessionStorage.removeItem(key)
      if (
        target === path + location.hash &&
        document.getElementById(location.hash.slice(1))
      )
        track('scene_return', path)
    } catch {
      /* Storage is optional. */
    }
    if (path.includes('/scene/')) {
      const remember = (event: MouseEvent) => {
        const link =
          event.target instanceof Element && event.target.closest('a')
        if (
          !link ||
          link.origin !== location.origin ||
          !link.hash.startsWith('#passage-')
        )
          return
        try {
          sessionStorage.setItem(key, link.pathname + link.hash)
        } catch {}
      }
      document.addEventListener('click', remember, true)
      return () => document.removeEventListener('click', remember, true)
    }
    const prose =
      document.querySelector('#prose') ??
      document.querySelector('#chapter-body .prose')
    if (!prose) return
    let seconds = 0
    const sent = new Set<number>()
    let previous = performance.now()
    const tick = window.setInterval(() => {
      const now = performance.now()
      const elapsed = now - previous
      previous = now
      const box = prose.getBoundingClientRect()
      if (
        elapsed > 2000 ||
        document.hidden ||
        box.bottom <= 0 ||
        box.top >= innerHeight
      )
        return
      const before = Math.floor(seconds)
      seconds += elapsed / 1000
      if (seconds < 10) return
      if (before < 10) track('reading_start', path)
      if (Math.floor(seconds / 15) > Math.floor(before / 15))
        track('reading_time', path)
      const percent = (100 * (innerHeight - box.top)) / Math.max(1, box.height)
      for (const n of [25, 50, 75, 95]) {
        if (!sent.has(n) && percent >= n) {
          sent.add(n)
          if (n === 95) track('chapter_complete', path)
          else track('reading_progress', path, n)
        }
      }
    }, 1000)
    return () => clearInterval(tick)
  }, [path, since])
  return (
    <details className="foot-stats">
      <summary>
        <span className="foot-stats-dot" data-on={since ? 'true' : undefined} aria-hidden="true" />
        <span>{copy('analytics.readingAnalytics')}</span>
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </summary>
      <div className="foot-stats-panel">
        <p>{copy('analytics.readingAnalyticsRecordReferralSourcesWorksYouBrowseReading')}</p>
        <label className="foot-stats-toggle">
          <input
            type="checkbox"
            checked={!!since}
            onChange={(e) => choose(e.target.checked)}
          />
          <span>{copy('analytics.allowReadingAnalytics')}</span>
        </label>
      </div>
    </details>
  )
}
