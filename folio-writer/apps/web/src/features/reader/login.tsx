import { ReaderLink, SourceText } from '../global/reader-view'
import { displayHref, sameReaderPage } from '../global/paths'
export { returnPath } from './return-path'
import { useMessages, useReaderView } from '../i18n/provider'
import { ViewportImage } from '../../lib/viewport-image'
import { imageUrl } from '../../lib/images'
import { brandMark } from '../../lib/brand'
import { useGlobalMethods, WalletAuth } from './wallet-controls'
import { useEffect, useState } from 'react'
import { useWechatAvailability, WechatButton } from './wechat'
import { Layout } from '../post/design'
import { Icon } from '../post/icons'
import { guestPositions } from '../post/progress'
import { ReaderRequestError, identityChanged, legacyReaderText, progressPayload, readerError, refresh, request, useAccount } from './account'
import { readBookmarks } from './bookmarks'
import { type GoogleResult } from './route-data'
import './guest.css'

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
  wechat: wechatQuery,
  google: googleQuery,
}: {
  returnTo: string
  wechat?: string
  google?: GoogleResult
  chapters: { href: string; work: string; title: string; image: string }[]
}) {
  const { t: copy } = useMessages()
  const view = useReaderView()
  const global = view.sitePolicy === 'global'
  const wechat = global ? undefined : wechatQuery
  const google = global ? googleQuery : undefined
  const confirmEmail = google === 'confirm-email'
  const methods = useGlobalMethods(global)

  const reader = useAccount()
  const { availability: wechatAvailability, retry: retryWechat } =
    useWechatAvailability(!global)
  const [emailMode, setEmailMode] = useState(false)
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [challenge, setChallenge] = useState<Challenge | null>(null)
  const [time, setTime] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const chapter = chapters.find((c) => sameReaderPage(c.href, returnTo))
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

  async function run(fn: () => Promise<void>, action?: 'verify' | 'code') {

    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (err) {
      if (confirmEmail && err instanceof ReaderRequestError && err.message === 'expired')
        setError(copy('web3.google.expired'))
      else setError(readerError(err, copy, 'auth.theActionFailedTryAgain', action))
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
            bookmarks: localBookmarks.map(({ href, order, title, work }) => {
              const source = chapters.find(chapter => chapter.href === href)
              return { href, recordedAt: order, title: legacyReaderText(source?.title ?? title) || '章节',
                work: legacyReaderText(source?.work ?? work) || '作品' }
            }),
            positions: positions.map(progressPayload),
          }
        : { choice }
    await request('merge', data, reader.id)
    await identityChanged()
  }

  const wait = challenge
    ? Math.max(0, Math.ceil((challenge.resend - time) / 1000))
    : 0
  const expired = !!challenge && time >= challenge.expires
  const wechatAvailable = !global && wechatAvailability !== 'disabled'
  const showEmailForm =
    global || emailMode || !!challenge || wechatAvailability === 'disabled'
  const guest = global ? !reader || reader === 'error' : reader === null
  const googleHref = '/reader-auth/google/start?' + new URLSearchParams({ locale: view.locale, returnTo })

  return (
    <Layout active="me">
      <section className="reader-login">
        <figure>
          <ViewportImage
            src={imageUrl(chapter?.image || '/art/night-post.webp')}
            alt=""
          />
          <figcaption>
            <small>{chapter ? copy('auth.returnToThisChapter') : copy('auth.featuredScene')}</small>
            <strong><SourceText>{chapter?.work || '潮汐邮局'}</SourceText></strong>
          </figcaption>
        </figure>

        <div className="reader-form">
          <ReaderLink className="login-back" href={returnTo}>
            <Icon name="back" size={15} />
            <span>{chapter ? copy('auth.backToChapter') : copy('auth.back')}</span>
          </ReaderLink>

          <div className="login-brand">
            <img src={brandMark} width="22" height="22" alt="" />
            <span>{copy('brand.name')}</span>
          </div>

          <h1>{pending ? copy('auth.bringYourReadingRecordsWithYou') : copy('page.login.title')}</h1>

          {!pending && (
            <p className="login-lead">{copy('auth.signInToPickUpYourReadingAndConversations')}</p>
          )}

          {wechat && (
            <div className="reader-alert" role="alert">
              <p>
                {{
                  conflict: copy('auth.thisWechatAccountIsLinkedToAnotherReaderAccount'),
                  cancelled: copy('auth.wechatSignInWasCancelled'),
                  expired: copy('auth.authorizationExpiredSignInAgain'),
                }[wechat] || copy('auth.wechatSignInCouldNotFinishSignInAgain')}
              </p>
              {wechat === 'conflict' && !showEmailForm && (
                <button
                  type="button"
                  className="reader-alert-action"
                  onClick={() => setEmailMode(true)}
                >{copy('auth.signInWithEmailInstead')}</button>
              )}
            </div>
          )}

          {reader === undefined && (
            <p className="login-status" role="status">{copy('auth.checkingSignInStatus')}</p>
          )}

          {reader === 'error' && (
            <div className="login-status-card" role="status">
              <p>{copy('auth.couldNotCheckYourSignInStatus')}</p>
              <button
                type="button"
                className="me-pill-btn"
                onClick={() => void refresh()}
              >{copy('auth.retry')}</button>
            </div>
          )}

          {reader === null && !showEmailForm && (
            <div className="login-methods">
              <WechatButton
                returnTo={returnTo}
                availability={wechatAvailability}
                onRetry={retryWechat}
              />
              <p className="login-wechat-hint">{copy('auth.scanAWechatQrCodeToSignInWithout')}</p>

              <div className="login-divider" role="separator">
                <span>{copy('auth.otherOptions')}</span>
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
                <span>{copy('auth.signInWithAnEmailCode')}</span>
              </button>

              <p className="login-footnote">{copy('auth.alreadyHaveAnEmailAccountSignInWithEmail')}</p>
            </div>
          )}

          {google && google !== 'confirm-email' && (
            <p className="reader-alert" role="alert">{copy(`web3.google.${google}`)}</p>
          )}
          {guest && global && (methods?.google || methods?.wallet) && (
            <div className="login-methods">
              {methods.google && <a className="login-secondary-btn" href={googleHref}>{copy('web3.google.signIn')}</a>}
              {methods.wallet && !confirmEmail && <WalletAuth />}
            </div>
          )}
          {guest && confirmEmail && (
            <form className="login-email-form" onSubmit={event => {
              event.preventDefault()
              void run(async () => {
                await request('google/confirm-email', { code })
                remember(null)
                setCode('')
                await identityChanged()
              }, 'verify')
            }}>
              <p>{copy('web3.google.confirmEmail')}</p>
              <label>
                <span>{copy('auth.6DigitCode')}</span>
                <input className="login-otp-input" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}"
                  required maxLength={6} value={code} onChange={event => setCode(event.target.value.replace(/\D/g, ''))} />
              </label>
              <button className="reader-primary" disabled={busy || code.length !== 6}>
                {copy(busy ? 'auth.verifying' : 'auth.confirmSignIn')}
              </button>
            </form>
          )}
          {guest && showEmailForm && !confirmEmail && (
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
                      displayHref('/login?returnTo=' + encodeURIComponent(returnTo), view),
                    )
                  else await identityChanged()
                }, challenge ? 'verify' : 'code')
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
                  <span>{copy('auth.signInWithWechatInstead')}</span>
                </button>
              )}

              {challenge ? (
                <>
                  <div className="login-otp-banner">
                    <Icon name="mail" size={16} />
                    <div>
                      <strong>{copy('auth.codeSent', { email: challenge.email })}</strong>
                      <small>{copy('auth.enterThe6DigitCodeWithin5Minutes')}</small>
                    </div>
                  </div>
                  <label>
                    <span>{copy('auth.6DigitCode')}</span>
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
                    <p className="reader-alert" role="status">{copy('auth.theCodeExpiredRequestANewOne')}</p>
                  )}
                  <button
                    className="reader-primary"
                    disabled={busy || expired || code.length !== 6}
                  >
                    {busy ? copy('auth.verifying') : copy('auth.confirmSignIn')}
                  </button>
                  <div className="reader-actions">
                    <button
                      type="button"
                      disabled={busy || wait > 0}
                      onClick={() => void run(send, 'code')}
                    >
                      {wait ? copy('auth.resendIn', { seconds: wait }) : copy('auth.resendCode')}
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
                    >{copy('auth.changeEmailAddress')}</button>
                  </div>
                </>
              ) : (
                <>
                  <label>
                    <span>{copy('auth.email')}</span>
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
                    {busy ? copy('auth.sending') : copy('auth.getACode')}
                  </button>
                </>
              )}
            </form>
          )}

          {pending && (
            <div className="login-merge-card">
              <p>{copy('auth.mergeDescription', { identity: reader.email || (global ? reader.googleVerifiedEmail || reader.wallets?.[0] || copy('library.readerAccount') : copy('auth.wechat')) })}</p>
              <div className="login-merge-stats">
                <span>{copy('shelf.itemCount', { count: localBookmarks.length })}</span>
                <span>{copy('auth.positionCount', { count: positions.length })}</span>
              </div>
              <button
                className="reader-primary"
                disabled={busy}
                onClick={() => void run(() => decide('merge'))}
              >
                {busy ? copy('auth.merging') : copy('auth.mergeIntoMyAccount')}
              </button>
              <button
                type="button"
                className="login-secondary-btn"
                disabled={busy}
                onClick={() => void run(() => decide('skip'))}
              >{copy('auth.keepOnThisDevice')}</button>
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
