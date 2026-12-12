import { FieldText, ReaderLink } from '../global/reader-view'
import { useMessages } from '../i18n/provider'
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react'
import { Icon, type IconName } from '../post/icons'
import { GlideMenu, PixelLoader, ShimmerText, useElapsedSeconds } from '../../components'
import './chat-composer.css'

export const questionLimit = 600

export type ComposerControls = {
  draft: string
  setDraft: (value: string) => void
  mode: 'ready' | 'unavailable' | 'sending' | 'running' | 'retry'
  busy: boolean
  error: string
  retrySend: () => void
  edit: () => void
  reconnect: () => void
  stop: () => void
}

export type ComposerStarter = {
  icon?: IconName
  label: string
  prompt: string
}

export type ComposerContext = {
  scope: string
  title: { text: string; owner: unknown; field: string; generated?: boolean }
  options?: { value: string; label: string; attributes?: { lang?: string; 'data-source-text'?: string } }[]
  value?: string
  onSelect?: (value: string) => void
  status?: string
  turnCount?: number
  onJumpToThread?: () => void
  fullChatHref?: string
}

export function submitOnEnter(event: KeyboardEvent<HTMLTextAreaElement>) {
  if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
  event.preventDefault()
  if (!event.repeat) event.currentTarget.form?.requestSubmit()
}

export function ChatProgress({ children }: { children: ReactNode }) {
  const { elapsed } = useElapsedSeconds(true)
  return (
    <p className="chat-progress" role="status">
      <PixelLoader className="chat-dot-matrix" />
      <ShimmerText className="chat-shimmer">{children}</ShimmerText>
      {elapsed >= 0.2 && <span className="chat-elapsed">{elapsed.toFixed(1)}s</span>}
    </p>
  )
}

export function ChatComposer({ controls, send, label, placeholder, context, starters, children, ref }: {
  controls: ComposerControls
  send: (value: string) => void
  label: string
  placeholder: string
  context?: ComposerContext
  starters?: ComposerStarter[]
  children?: ReactNode
  ref?: Ref<HTMLFormElement>
}) {
  const { t: copy } = useMessages()

  const { draft, setDraft, mode, busy, error, retrySend, edit, reconnect, stop } = controls
  const input = useRef<HTMLTextAreaElement>(null)
  const shell = useRef<HTMLDivElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const hasStarters = Boolean(starters && starters.length > 0)
  const canSend = mode === 'ready' && !busy && !!draft.trim() && draft.length <= questionLimit
  const nearLimit = draft.length > questionLimit * 0.8
  const { elapsed: liveElapsed } = useElapsedSeconds(Boolean(context?.status))
  const contextTitle = context?.title.generated ? context.title.text : context && <FieldText owner={context.title.owner} field={context.title.field}>{context.title.text}</FieldText>

  useEffect(() => {
    if (!menuOpen) return
    function onPointerDown(event: PointerEvent) {
      if (shell.current && !shell.current.contains(event.target as Node)) setMenuOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [menuOpen])

  function chooseStarter(item: ComposerStarter) {
    setMenuOpen(false)
    if (draft.trim() === '/') setDraft('')
    if (mode === 'ready' && !busy) {
      send(item.prompt)
      return
    }
    setDraft(item.prompt)
    requestAnimationFrame(() => input.current?.focus())
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (menuOpen && hasStarters && starters) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setActiveIndex((i) => (i + 1) % starters.length)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setActiveIndex((i) => (i - 1 + starters.length) % starters.length)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setMenuOpen(false)
        if (draft === '/') setDraft('')
        return
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && !event.nativeEvent.isComposing) {
        event.preventDefault()
        chooseStarter(starters[activeIndex] ?? starters[0])
        return
      }
    }
    submitOnEnter(event)
  }

  return (
    <form
      ref={ref}
      className="chat-composer"
      data-mode={mode}
      onSubmit={(event) => {
        event.preventDefault()
        if (canSend) {
          setMenuOpen(false)
          send(draft.trim())
        }
      }}
    >
      <div className="chat-shell" ref={shell}>
        {menuOpen && hasStarters && starters && (
          <div className="chat-tray" role="listbox" aria-label={copy('composer.suggestedQuestions')}>
            <GlideMenu className="chat-tray-list">
              {starters.map((item, i) => (
                <button
                  key={item.prompt}
                  type="button"
                  data-menu-row
                  role="option"
                  aria-selected={i === activeIndex}
                  data-active={i === activeIndex ? 'true' : undefined}
                  className="chat-tray-row"
                  onMouseEnter={() => setActiveIndex(i)}
                  onClick={() => chooseStarter(item)}
                >
                  <span className="chat-tray-icon" aria-hidden="true">
                    <Icon name={item.icon ?? 'spark'} size={15} />
                  </span>
                  <span className="chat-tray-copy">
                    <strong>{item.label}</strong>
                    <span>{item.prompt}</span>
                  </span>
                  <span className="chat-tray-arrow" aria-hidden="true">
                    <Icon name="arrow" size={13} />
                  </span>
                </button>
              ))}
            </GlideMenu>
            {(context?.fullChatHref || (context?.turnCount && context.onJumpToThread)) && (
              <div className="chat-tray-links">
                {Boolean(context.turnCount) && context.onJumpToThread && (
                  <button
                    type="button"
                    className="chat-tray-row"
                    onClick={() => {
                      setMenuOpen(false)
                      context.onJumpToThread?.()
                    }}
                  >
                    <span className="chat-tray-icon" aria-hidden="true">
                      <Icon name="clock" size={15} />
                    </span>
                    <span className="chat-tray-copy">
                      <strong>{copy('composer.viewCurrentConversation')}</strong>
                      <span>{copy('composer.conversation')}{' '}{context.turnCount}{' '}{copy('composer.turns')}</span>
                    </span>
                  </button>
                )}
                {context.fullChatHref && (
                  <ReaderLink className="chat-tray-row" href={context.fullChatHref}>
                    <span className="chat-tray-icon" aria-hidden="true">
                      <Icon name="compass" size={15} />
                    </span>
                    <span className="chat-tray-copy">
                      <strong>{copy('composer.openFullConversation')}</strong>
                      <span>{copy('composer.seeSourcesAndHistoryInTheFullConversationView')}</span>
                    </span>
                    <span className="chat-tray-badge">{copy('composer.open')}</span>
                  </ReaderLink>
                )}
              </div>
            )}
            <div className="chat-tray-foot">
              <span>{context ? <>{context.scope} · {contextTitle}</> : copy('composer.suggestedQuestions2')}</span>
              <small>{copy('composer.selectEnterSendEscClose')}</small>
            </div>
          </div>
        )}

        {error && (
          <div className="chat-notice" role="status">
            <span>{error}</span>
            <span className="chat-notice-actions">
              {mode === 'retry' ? (
                <>
                  <button type="button" onClick={retrySend}>{copy('composer.resendQuestion')}</button>
                  <button
                    type="button"
                    onClick={() => {
                      edit()
                      input.current?.focus()
                    }}
                  >{copy('composer.keepEditing')}</button>
                </>
              ) : (
                <button type="button" disabled={busy} onClick={reconnect}>{copy('composer.retry')}</button>
              )}
            </span>
          </div>
        )}

        <div className="chat-inputbox" data-has-context={context ? 'true' : undefined}>
          <textarea
            ref={input}
            aria-label={label}
            placeholder={placeholder}
            rows={1}
            maxLength={questionLimit}
            value={mode === 'sending' ? '' : draft}
            readOnly={mode === 'sending' || mode === 'retry'}
            onChange={(event) => {
              const next = event.target.value
              setDraft(next)
              if (hasStarters) {
                if (next === '/') {
                  setMenuOpen(true)
                  setActiveIndex(0)
                } else if (menuOpen && !next.startsWith('/')) {
                  setMenuOpen(false)
                }
              }
            }}
            onKeyDown={handleKeyDown}
          />

          <div className="chat-compose-foot">
            <div className="chat-foot-left">
              {hasStarters && (
                <button
                  type="button"
                  className="chat-plus-btn"
                  aria-label={copy('composer.showSuggestedQuestionsAndOptions')}
                  aria-expanded={menuOpen}
                  aria-haspopup="listbox"
                  data-open={menuOpen ? 'true' : undefined}
                  disabled={mode === 'running' || mode === 'sending'}
                  onClick={() => {
                    setMenuOpen((open) => !open)
                    setActiveIndex(0)
                  }}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                </button>
              )}

              {context && (
                context.options && context.options.length > 1 ? (
                  <select className="chat-scope-select" aria-label={copy('workChat.scope')} value={context.value}
                    onFocus={() => setMenuOpen(false)} onChange={event => context.onSelect?.(event.target.value)}>
                    {context.options.map(item => <option key={item.value} value={item.value} {...item.attributes}>{item.label}</option>)}
                  </select>
                ) : hasStarters && !context.options ? (
                  <button
                    type="button"
                    className="chat-scope-trigger"
                    aria-expanded={menuOpen}
                    onClick={() => {
                      setMenuOpen((open) => !open)
                      setActiveIndex(0)
                    }}
                  >
                    <span className="chat-scope-kind">{context.scope}</span>
                    <span className="chat-scope-title">{contextTitle}</span>
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m6 9 6 6 6-6" />
                    </svg>
                  </button>
                ) : (
                  <span className="chat-scope-trigger">
                    <span className="chat-scope-kind">{context.scope}</span>
                    <span className="chat-scope-title">{contextTitle}</span>
                  </span>
                )
              )}

              {children}
            </div>

            <div className="chat-foot-right">
              {context?.status ? (
                <span className="chat-live-status" role="status">
                  <PixelLoader className="chat-dot-matrix" />
                  <ShimmerText className="chat-shimmer">{context.status}</ShimmerText>
                  {liveElapsed >= 0.2 && <span className="chat-elapsed">{liveElapsed.toFixed(1)}s</span>}
                </span>
              ) : nearLimit ? (
                <span className="chat-count" aria-live="polite">
                  {draft.length}/{questionLimit}
                </span>
              ) : context?.turnCount && context.onJumpToThread ? (
                <button
                  type="button"
                  className="chat-thread-chip"
                  onClick={context.onJumpToThread}
                >{copy('composer.conversation')}{' '}{context.turnCount}{' '}{copy('composer.turns')}</button>
              ) : context?.fullChatHref ? (
                <ReaderLink className="chat-thread-chip" href={context.fullChatHref}>{copy('composer.fullConversation')}</ReaderLink>
              ) : null}

              {mode === 'running' ? (
                <button
                  className="chat-send"
                  data-state="running"
                  type="button"
                  aria-label={copy('composer.stopAnswer')}
                  disabled={busy}
                  onClick={stop}
                >
                  <span className="chat-stop" />
                </button>
              ) : mode === 'sending' ? (
                <button
                  className="chat-send"
                  data-state="sending"
                  type="button"
                  aria-label={copy('composer.sending')}
                  disabled
                >
                  <span className="chat-spinner" aria-hidden="true" />
                </button>
              ) : (
                <button
                  className="chat-send"
                  data-ready={canSend ? 'true' : undefined}
                  type="submit"
                  aria-label={copy('composer.sendQuestion')}
                  disabled={!canSend}
                >
                  <Icon name="arrow" size={16} />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </form>
  )
}
