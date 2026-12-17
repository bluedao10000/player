import { useEffect, useState } from 'react'
import { useRouterState } from '@tanstack/react-router'
import { choose, consent, view } from './events'

export function ReadingStatistics() {
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  return mounted ? <ReaderEvents /> : null
}

function ReaderEvents() {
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
  }, [path, since])
  return (
    <details className="foot-stats">
      <summary>
        <span className="foot-stats-dot" data-on={since ? 'true' : undefined} aria-hidden="true" />
        <span>使用统计</span>
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </summary>
      <div className="foot-stats-panel">
        <p>
          使用统计默认开启，用于记录访问来源、浏览过的作品、书架、分享和对话操作，不记录对话内容，帮助改进网站。记录保留 90 天，登录后会关联到你的账户。你可以随时关闭，关闭后会停止记录。
        </p>
        <label className="foot-stats-toggle">
          <input
            type="checkbox"
            checked={!!since}
            onChange={(e) => choose(e.target.checked)}
          />
          <span>允许使用统计</span>
        </label>
      </div>
    </details>
  )
}
