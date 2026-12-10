import { useMessages } from '../i18n/provider'
import { useState } from 'react'
import { Icon } from '../post/icons'
import { request, readerError } from './account'

export function LinkEmail({ readerId }: { readerId: string }) {
  const { t: copy } = useMessages()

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
            <strong>{copy('auth.email')}</strong>
            <small>{copy('auth.linkForAnotherWayToSignIn')}</small>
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
          {open ? copy('auth.collapse') : copy('auth.link')}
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
              setError(readerError(err, copy, 'auth.couldNotLinkYourEmailTryAgain'))
            } finally {
              setBusy(false)
            }
          }}
        >
          <label>
            <span>{copy('auth.emailAddress')}</span>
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
              <span>{copy('auth.6DigitCode')}</span>
              <input
                required
                autoFocus
                className="login-otp-input"
                value={code}
                autoComplete="one-time-code"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                placeholder={copy('auth.enter6Digits')}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              />
            </label>
          )}
          <div className="me-inline-form-actions">
            <button
              className="me-form-submit"
              disabled={busy || (sent && code.length !== 6)}
            >
              {busy ? copy('auth.working') : sent ? copy('auth.confirmLink') : copy('auth.getACode')}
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
              >{copy('auth.backToEmailAddress')}</button>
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
