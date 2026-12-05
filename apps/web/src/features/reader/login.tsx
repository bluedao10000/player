import { ViewportImage } from '../../lib/viewport-image'
import { imageUrl } from '../../lib/images'
import { brandMark } from '../../lib/brand'
import { siteName } from '../../site'
import { useEffect, useState } from 'react'
import { useWechatAvailability, WechatButton } from './wechat'
import { Layout } from '../post/design'
import { Icon } from '../post/icons'
import { guestPositions } from '../post/progress'
import { identityChanged, refresh, request, useAccount } from './account'
import { readBookmarks } from './bookmarks'
import './guest.css'

export function returnPath(raw: unknown) {
  if (
    typeof raw !== 'string' ||
    !raw.startsWith('/') ||
    /[\\\x00-\x1f]/.test(raw)
  )
    return '/me'
  try {
    const url = new URL(raw, 'https://local.invalid')
    if (
      url.origin === 'https://local.invalid' &&
      /^\/(?:$|(?:me|shelf|works|stories|characters)$|(?:story|work|character|scene|world)\/[a-z0-9/-]+$)/.test(
        url.pathname,
      )
    )
      return url.pathname + url.search + url.hash
  } catch {}
  return '/me'
}

type Challenge = { email: string; expires: number; resend: number }
const challengeKey = 'folio.pending-email'
function remember(c: Challenge | null) {
  try {
    if (c) sessionStorage.setItem(challengeKey, JSON.stringify(c))
    else sessionStorage.removeItem(challengeKey)
  } catch {}
}

export function ReaderLogin({
  returnTo,
  chapters,
  wechat,
}: {
  returnTo: string
  wechat?: string
  chapters: { href: string; work: string; title: string; image: string }[]
}) {
  const reader = useAccount()
  const { availability: wechatAvailability, retry: retryWechat } =
    useWechatAvailability(true)
  const [emailMode, setEmailMode] = useState(false)
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [challenge, setChallenge] = useState<Challenge | null>(null)
  const [time, setTime] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const chapter = chapters.find((c) => c.href === returnTo.split(/[?#]/)[0])
  const pending = reader && reader !== 'error' && reader.pending

  useEffect(() => {
    try {
      const c: Challenge = JSON.parse(
        sessionStorage.getItem(challengeKey) || 'null',
      )
      if (c?.expires > Date.now() && typeof c.email === 'string') {
        setChallenge(c)
        setEmail(c.email)
        setEmailMode(true)
      }
    } catch {}
    setTime(Date.now())
  }, [])

  useEffect(() => {
    if (!challenge) return
    const interval = setInterval(() => setTime(Date.now()), 1000)
    return () => clearInterval(interval)
  }, [challenge])

  useEffect(() => {
    if (!wechat && reader && reader !== 'error' && !reader.pending)
      location.replace(returnTo)
  }, [reader, returnTo, wechat])

  async function run(fn: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败，请重试。')
    } finally {
      setBusy(false)
    }
  }

  async function send() {
    await request('code', { email })
    const now = Date.now()
    const c = {
      email: email.trim(),
      expires: now + 300000,
      resend: now + 60000,
    }
    setChallenge(c)
    remember(c)
    setCode('')
    setTime(now)
  }

  const localBookmarks = pending ? readBookmarks() : []
  const positions = pending ? guestPositions(chapters) : []

  async function decide(choice: 'merge' | 'skip') {
    if (!reader || reader === 'error') return
    const data =
      choice === 'merge'
        ? {
            choice,
            bookmarks: localBookmarks.map(({ order, ...b }) => ({
              ...b,
              recordedAt: order,
            })),
            positions,
          }
        : { choice }
    await request('merge', data, reader.id)
    await identityChanged()
  }

  const wait = challenge
    ? Math.max(0, Math.ceil((challenge.resend - time) / 1000))
    : 0
  const expired = !!challenge && time >= challenge.expires
  const wechatAvailable = wechatAvailability !== 'disabled'
  const showEmailForm =
    emailMode || !!challenge || wechatAvailability === 'disabled'

  return (
    <Layout active="me">
      <section className="reader-login">
        <figure>
          <ViewportImage
            src={imageUrl(chapter?.image || '/art/night-post.webp')}
            alt=""
          />
          <figcaption>
            <small>{chapter ? '回到这一章' : '精选场景'}</small>
            <strong>{chapter?.work || '潮汐邮局'}</strong>
          </figcaption>
        </figure>

        <div className="reader-form">
          <a className="login-back" href={returnTo}>
            <Icon name="back" size={15} />
            <span>{chapter ? '回到章节' : '返回'}</span>
          </a>

          <div className="login-brand">
            <img src={brandMark} width="22" height="22" alt="" />
            <span>{siteName}</span>
          </div>

          <h1>{pending ? '带上本机阅读记录' : '读者登录'}</h1>

          {!pending && (
            <p className="login-lead">
              登录后，换台设备也能从上次停下的地方接着读、接着聊。
            </p>
          )}

          {wechat && (
            <div className="reader-alert" role="alert">
              <p>
                {{
                  conflict: '这个微信已经绑定了另一个读者账户。',
                  cancelled: '已取消微信授权。',
                  expired: '授权已过期，请重新登录。',
                }[wechat] || '微信授权未完成，请重新登录。'}
              </p>
              {wechat === 'conflict' && !showEmailForm && (
                <button
                  type="button"
                  className="reader-alert-action"
                  onClick={() => setEmailMode(true)}
                >
                  改用邮箱登录
                </button>
              )}
            </div>
          )}

          {reader === undefined && (
            <p className="login-status" role="status">
              正在检查登录状态…
            </p>
          )}

          {reader === 'error' && (
            <div className="login-status-card" role="status">
              <p>暂时查不到登录状态。</p>
              <button
                type="button"
                className="me-pill-btn"
                onClick={() => void refresh()}
              >
                重试
              </button>
            </div>
          )}

          {reader === null && !showEmailForm && (
            <div className="login-methods">
              <WechatButton
                returnTo={returnTo}
                availability={wechatAvailability}
                onRetry={retryWechat}
              />
              <p className="login-wechat-hint">微信扫一扫快捷登录，无需记密码</p>

              <div className="login-divider" role="separator">
                <span>其他方式</span>
              </div>

              <button
                type="button"
                className="login-secondary-btn"
                onClick={() => {
                  setEmailMode(true)
                  setError('')
                }}
              >
                <Icon name="mail" size={17} />
                <span>使用邮箱验证码登录</span>
              </button>

              <p className="login-footnote">
                已有邮箱账户？先用邮箱登录，再到「我的」绑定微信。
              </p>
            </div>
          )}

          {reader === null && showEmailForm && (
            <form
              className="login-email-form"
              onSubmit={(e) => {
                e.preventDefault()
                void run(async () => {
                  if (!challenge) {
                    await send()
                    return
                  }
                  await request('verify', { email: challenge.email, code })
                  remember(null)
                  setCode('')
                  if (wechat)
                    location.replace(
                      '/login?returnTo=' + encodeURIComponent(returnTo),
                    )
                  else await identityChanged()
                })
              }}
            >
              {wechatAvailable && !challenge && (
                <button
                  type="button"
                  className="login-switch-back"
                  onClick={() => {
                    setEmailMode(false)
                    setError('')
                  }}
                >
                  <Icon name="back" size={14} />
                  <span>改用微信扫码登录</span>
                </button>
              )}

              {challenge ? (
                <>
                  <div className="login-otp-banner">
                    <Icon name="mail" size={16} />
                    <div>
                      <strong>验证码已发到 {challenge.email}</strong>
                      <small>输入 6 位验证码，5 分钟内有效。</small>
                    </div>
                  </div>
                  <label>
                    <span>6 位验证码</span>
                    <input
                      autoFocus
                      className="login-otp-input"
                      autoComplete="one-time-code"
                      inputMode="numeric"
                      pattern="[0-9]{6}"
                      maxLength={6}
                      required
                      placeholder="000000"
                      value={code}
                      onChange={(e) =>
                        setCode(e.target.value.replace(/\D/g, ''))
                      }
                    />
                  </label>
                  {expired && (
                    <p className="reader-alert" role="status">
                      验证码已过期，请重新发送。
                    </p>
                  )}
                  <button
                    className="reader-primary"
                    disabled={busy || expired || code.length !== 6}
                  >
                    {busy ? '正在验证…' : '确认登录'}
                  </button>
                  <div className="reader-actions">
                    <button
                      type="button"
                      disabled={busy || wait > 0}
                      onClick={() => void run(send)}
                    >
                      {wait ? wait + ' 秒后可重新发送' : '重新发送'}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        remember(null)
                        setChallenge(null)
                        setCode('')
                        setError('')
                      }}
                    >
                      更换邮箱
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <label>
                    <span>邮箱</span>
                    <input
                      autoFocus={emailMode}
                      type="email"
                      autoComplete="email"
                      required
                      maxLength={254}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="name@example.com"
                    />
                  </label>
                  <button className="reader-primary" disabled={busy}>
                    {busy ? '正在发送…' : '获取验证码'}
                  </button>
                </>
              )}
            </form>
          )}

          {pending && (
            <div className="login-merge-card">
              <p>
                检测到这台设备已有阅读记录，合并后用{' '}
                <strong>{reader.email || '微信'}</strong> 登录就能接着读。
              </p>
              <div className="login-merge-stats">
                <span>
                  <b>{localBookmarks.length}</b> 项书架记录
                </span>
                <span>
                  <b>{positions.length}</b> 条阅读进度
                </span>
              </div>
              <button
                className="reader-primary"
                disabled={busy}
                onClick={() => void run(() => decide('merge'))}
              >
                {busy ? '正在合并…' : '合并到我的账户'}
              </button>
              <button
                type="button"
                className="login-secondary-btn"
                disabled={busy}
                onClick={() => void run(() => decide('skip'))}
              >
                跳过，仅保留在本机
              </button>
            </div>
          )}

          {error && (
            <p className="reader-alert" role="alert">
              {error}
            </p>
          )}
        </div>
      </section>
    </Layout>
  )
}
