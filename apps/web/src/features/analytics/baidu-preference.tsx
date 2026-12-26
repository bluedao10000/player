import { useEffect, useState } from 'react'
import { allowed, chooseBaidu, mainSite } from './baidu'

export function BaiduPreference() {
  const [active, setActive] = useState(false)
  const [error, setError] = useState(false)
  useEffect(() => {
    const sync = () => setActive(allowed())
    sync()
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener('storage', sync)
    }
  }, [])
  if (!mainSite()) return null
  return (
    <details className="foot-stats">
      <summary>百度统计</summary>
      <div className="foot-stats-panel">
        <p>主站默认加载百度统计脚本，用于分析公开页面的访问量。百度可能通过 Cookie 收集浏览器信息、IP 地址和访问来源。推广链接另用临时随机标识统计开聊和登录保存人数。关闭后停止后续访问及对话统计，并刷新本页。</p>
        <label className="foot-stats-toggle">
          <input type="checkbox" checked={active} onChange={event => {
            setError(!chooseBaidu(event.target.checked))
            setActive(allowed())
          }} />
          启用百度统计
        </label>
        {error && <p role="alert">无法保存选择，请检查浏览器存储设置。</p>}
      </div>
    </details>
  )
}
