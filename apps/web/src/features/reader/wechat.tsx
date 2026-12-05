import { useState, useEffect, useCallback } from 'react'
import { Icon } from '../post/icons'
import { request } from './account'

export type WechatAvailability = 'checking' | 'enabled' | 'disabled' | 'error'

export function WechatIcon({ size = 19 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M9.3 4C5.15 4 1.8 6.82 1.8 10.3c0 1.98 1.08 3.74 2.78 4.9l-.7 2.13 2.48-1.24c.92.26 1.91.41 2.94.41.3 0 .59-.02.88-.05a5.54 5.54 0 0 1-.23-1.57c0-3.2 3.04-5.78 6.79-5.78.26 0 .52.01.77.04C16.84 6.18 13.42 4 9.3 4Zm-2.5 5.15a.95.95 0 1 1 0-1.9.95.95 0 0 1 0 1.9Zm5 0a.95.95 0 1 1 0-1.9.95.95 0 0 1 0 1.9Z" />
      <path d="M16.74 10.2c-3.09 0-5.6 2.1-5.6 4.69 0 2.59 2.51 4.69 5.6 4.69.72 0 1.4-.11 2.04-.32l1.86.93-.52-1.59c1.33-.86 2.22-2.2 2.22-3.71 0-2.59-2.51-4.69-5.6-4.69Zm-1.85 3.9a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5Zm3.7 0a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5Z" />
    </svg>
  )
}

export function useWechatAvailability(enabled = true) {
  const [availability, setAvailability] = useState<WechatAvailability>(
    enabled ? 'checking' : 'disabled',
  )
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!enabled) return
    let active = true
    void request('methods')
      .then((v) => {
        if (active) setAvailability(v?.wechat === true ? 'enabled' : 'disabled')
      })
      .catch(() => {
        if (active) setAvailability('error')
      })
    return () => {
      active = false
    }
  }, [attempt, enabled])

  const retry = useCallback(() => {
    setAvailability('checking')
    setAttempt((value) => value + 1)
  }, [])

  return { availability, retry }
}

export function WechatButton({
  readerId,
  returnTo,
  visible = true,
  variant = 'primary',
  availability: externalAvailability,
  onRetry,
}: {
  readerId?: string
  returnTo: string
  visible?: boolean
  variant?: 'primary' | 'inline'
  availability?: WechatAvailability
  onRetry?: () => void
}) {
  const own = useWechatAvailability(externalAvailability === undefined)
  const availability = externalAvailability ?? own.availability
  const retry = onRetry ?? own.retry
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  if (!visible || availability === 'disabled') return null

  const label = readerId ? '绑定微信' : '使用微信扫码登录'

  if (availability === 'error') {
    return (
      <div className={variant === 'inline' ? 'wechat-inline-wrap' : 'wechat-action'}>
        <p className="wechat-status-note" role="status">
          暂时查不到微信登录状态。
        </p>
        <button
          type="button"
          className={variant === 'inline' ? 'me-pill-btn' : 'login-secondary-btn'}
          onClick={retry}
        >
          重试微信登录
        </button>
      </div>
    )
  }

  async function startWechat() {
    setError('')
    setBusy(true)
    try {
      const res = await request(
        readerId ? 'wechat/link' : 'wechat/start',
        { returnTo },
        readerId,
      )
      location.assign(res.url)
    } catch (e) {
      setError(e instanceof Error ? e.message : '打开微信失败，请重试。')
      setBusy(false)
    }
  }

  if (variant === 'inline') {
    return (
      <div className="wechat-inline-wrap">
        <button
          type="button"
          className="me-pill-btn me-pill-wechat"
          disabled={busy || availability === 'checking'}
          onClick={() => void startWechat()}
        >
          {busy ? '正在打开…' : availability === 'checking' ? '检查中…' : label}
        </button>
        {error && (
          <p className="me-inline-error" role="alert">
            {error}
          </p>
        )}
      </div>
    )
  }

  return (
    <div className="wechat-action">
      <button
        type="button"
        className="wechat-primary"
        disabled={busy || availability === 'checking'}
        onClick={() => void startWechat()}
      >
        <WechatIcon size={20} />
        <span>
          {busy
            ? '正在打开微信…'
            : availability === 'checking'
              ? '正在准备微信登录…'
              : label}
        </span>
        {!busy && availability === 'enabled' && <Icon name="arrow" size={16} />}
      </button>
      {error && (
        <p className="reader-alert" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

export function LinkEmail({ readerId }: { readerId: string }) {
  const [open, setOpen] = useState(false)
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  return (
    <div className="me-bind-email-block">
      <div className="me-bind-row">
        <div className="me-bind-info">
          <span className="me-bind-icon">
            <Icon name="mail" size={16} />
          </span>
          <div>
            <strong>邮箱</strong>
            <small>未绑定，可用于备用登录</small>
          </div>
        </div>
        <button
          type="button"
          className="me-pill-btn"
          aria-expanded={open}
          onClick={() => {
            setOpen((prev) => !prev)
            setError('')
          }}
        >
          {open ? '收起' : '去绑定'}
        </button>
      </div>

      {open && (
        <form
          className="me-inline-form"
          onSubmit={async (e) => {
            e.preventDefault()
            setBusy(true)
            setError('')
            try {
              if (sent) {
                await request('email/link', { email, code }, readerId)
                location.reload()
              } else {
                await request('code', { email })
                setSent(true)
              }
            } catch (err) {
              setError(err instanceof Error ? err.message : '绑定邮箱失败，请重试。')
            } finally {
              setBusy(false)
            }
          }}
        >
          <label>
            <span>邮箱地址</span>
            <input
              required
              type="email"
              autoComplete="email"
              placeholder="name@example.com"
              value={email}
              disabled={sent}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          {sent && (
            <label>
              <span>6 位验证码</span>
              <input
                required
                autoFocus
                className="login-otp-input"
                value={code}
                autoComplete="one-time-code"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                placeholder="输入 6 位数字"
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              />
            </label>
          )}
          <div className="me-inline-form-actions">
            <button
              className="me-form-submit"
              disabled={busy || (sent && code.length !== 6)}
            >
              {busy ? '处理中…' : sent ? '确认绑定' : '获取验证码'}
            </button>
            {sent && (
              <button
                type="button"
                className="me-text-btn"
                disabled={busy}
                onClick={() => {
                  setSent(false)
                  setCode('')
                  setError('')
                }}
              >
                返回填写邮箱
              </button>
            )}
          </div>
          {error && (
            <p className="me-inline-error" role="alert">
              {error}
            </p>
          )}
        </form>
      )}
    </div>
  )
}
