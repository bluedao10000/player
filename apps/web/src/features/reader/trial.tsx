import { useEffect, useState } from 'react'
import { request } from './account'

type Allowance = { remaining: number; used: number; freeCredits: number }

export function useGuestAllowance(enabled: boolean, guest?: string, turn?: string) {
  const [value, setValue] = useState<Allowance>()
  useEffect(() => {
    setValue(undefined)
    if (!enabled) return
    const controller = new AbortController()
    void request('guest/allowance', undefined, undefined, false, controller.signal).then(result => {
      if (!controller.signal.aborted && result &&
          [result.remaining, result.used, result.freeCredits].every(n => Number.isSafeInteger(n) && n >= 0))
        setValue(result)
    }).catch(() => {})
    return () => controller.abort()
  }, [enabled, guest, turn])
  return enabled ? value : undefined
}

export function TrialNotice({ guest, turn, href, onLogin }: { guest?: string; turn?: string; href?: string; onLogin?: () => void }) {
  const allowance = useGuestAllowance(true, guest, turn)
  if (!allowance || allowance.remaining > 2) return null
  return <div className="chat-notice trial-reminder" role="status">
    <span>{allowance.remaining ? '免登录还剩 ' + allowance.remaining + ' 轮' : '免登录试聊已用完'} · 免费账户每月 {allowance.freeCredits} 积分</span>
    {href && <span className="chat-notice-actions"><a href={href} onClick={onLogin}>登录保存对话</a></span>}
  </div>
}
