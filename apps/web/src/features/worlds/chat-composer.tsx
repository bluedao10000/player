import { CommunityLink } from '../post/community'
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react'
import type { CharacterCard } from '@anime/shared/knowledge'
import { CharacterAvatar } from './character-avatar'
import { mentionCandidates } from './work-chat-data'
import { keptDraftNotice, selectSuggestionDraft } from './suggestion-draft'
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
  creditsExhausted?: boolean
  loginHref?: string
  trialExhausted?: boolean
  trialNotice?: ReactNode
  recoveryHref?: string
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
  title: string
  options?: { value: string; label: string }[]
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

export function ChatComposer({ controls, send, label, placeholder, compactPlaceholder, context, starters, people, fanNames, onFan, rightControls, topSlot, children, ref }: {
  controls: ComposerControls
  send: (value: string) => void
  label: string
  placeholder: string
  compactPlaceholder?: string
  context?: ComposerContext
  people?: CharacterCard[]
  fanNames?: string[]
  onFan?: (name: string) => void
  rightControls?: ReactNode
  topSlot?: ReactNode
  starters?: ComposerStarter[]
  children?: ReactNode
  ref?: Ref<HTMLFormElement>
}) {
  const { draft, setDraft, mode, busy, error, retrySend, edit, reconnect, stop } = controls
  const [compact, setCompact] = useState(false)
  useEffect(() => {
    if (!compactPlaceholder) return
    const media = window.matchMedia('(max-width: 480px)')
    const sync = () => setCompact(media.matches)
    sync()
    media.addEventListener('change', sync)
    return () => media.removeEventListener('change', sync)
  }, [compactPlaceholder])
  const input = useRef<HTMLTextAreaElement>(null)
  const shell = useRef<HTMLDivElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const [keptDraft, setKeptDraft] = useState(false)
  const [mention, setMention] = useState<{ start: number; end: number; query: string }>()
  const composing = useRef(false)
  const choices = mention ? mentionCandidates(people ?? [], mention.query).flatMap(person => [
    { person, fan: false }, ...(fanNames?.includes(person.name) ? [{ person, fan: true }] : []),
  ]) : []
  function updateMenu(value: string, caret: number) {
    const match = people?.length && /(?:^|[^A-Za-z0-9_@])@([^\s@]*)$/u.exec(value.slice(0, caret))
    setMention(match ? { start: caret - match[1].length - 1, end: caret, query: match[1] } : undefined)
    setMenuOpen(Boolean(match || (hasStarters && value === '/')))
    setActiveIndex(0)
  }
  function choosePerson(choice: typeof choices[number]) {
    if (!mention) return
    setMenuOpen(false)
    setMention(undefined)
    if (choice.fan) { onFan?.(choice.person.name); return }
    const prefix = draft.slice(0, mention.start) + '@' + choice.person.name + ' '
    const next = prefix + draft.slice(mention.end).trimStart()
    setDraft(next.slice(0, questionLimit))
    requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.setSelectionRange(prefix.length, prefix.length)
    })
  }
  const hasStarters = Boolean(starters && starters.length > 0)
  const canSend = mode === 'ready' && !busy && !!draft.trim() && draft.length <= questionLimit
  const nearLimit = draft.length > questionLimit * 0.8
  const { elapsed: liveElapsed } = useElapsedSeconds(Boolean(context?.status))

  useEffect(() => {
    if (!menuOpen) return
    function onPointerDown(event: PointerEvent) {
      if (shell.current && !shell.current.contains(event.target as Node)) setMenuOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [menuOpen])

  useEffect(() => {
    if (!draft.trim()) setKeptDraft(false)
  }, [draft])

  function chooseStarter(item: ComposerStarter) {
    setMenuOpen(false)
    const siblings = (starters ?? []).map(s => s.prompt)
    const result = selectSuggestionDraft(draft, item.prompt, siblings)
    if (result.keptExisting) {
      setKeptDraft(true)
      requestAnimationFrame(() => input.current?.focus())
      return
    }
    setKeptDraft(false)
    const next = result.nextDraft.slice(0, questionLimit)
    setDraft(next)
    requestAnimationFrame(() => {
      const el = input.current
      if (!el) return
      el.focus()
      if (el.value !== next) return
      try { el.setSelectionRange(next.length, next.length) } catch {}
    })
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    const count = mention ? choices.length : starters?.length ?? 0
    if (menuOpen && count) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setActiveIndex((i) => (i + 1) % count)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setActiveIndex((i) => (i - 1 + count) % count)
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
        if (mention) choosePerson(choices[activeIndex] ?? choices[0])
        else if (starters) chooseStarter(starters[activeIndex] ?? starters[0])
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
        {menuOpen && mention && choices.length > 0 && <div className="chat-tray" role="listbox" aria-label="角色候选">
          <GlideMenu className="chat-tray-list">
            {choices.map((choice, i) => <button type="button" key={choice.person.slug + choice.fan}
              data-menu-row role="option" aria-selected={i === activeIndex} data-active={i === activeIndex || undefined}
              className="chat-tray-row" onMouseEnter={() => setActiveIndex(i)} onClick={() => choosePerson(choice)}>
              <CharacterAvatar {...choice.person} size={28}/>{choice.fan ? '和' + choice.person.name + '聊（同人）' : '@' + choice.person.name}
            </button>)}
          </GlideMenu>
        </div>}
        {menuOpen && !mention && hasStarters && starters && (
          <div className="chat-tray" role="listbox" aria-label="快捷提问">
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
                      <strong>查看当前对话</strong>
                      <span>已聊 {context.turnCount} 轮</span>
                    </span>
                  </button>
                )}
                {context.fullChatHref && (
                  <a className="chat-tray-row" href={context.fullChatHref}>
                    <span className="chat-tray-icon" aria-hidden="true">
                      <Icon name="compass" size={15} />
                    </span>
                    <span className="chat-tray-copy">
                      <strong>打开完整作品对话</strong>
                      <span>切到三栏对话页，查看出处与历史记录</span>
                    </span>
                    <span className="chat-tray-badge">打开 ↗</span>
                  </a>
                )}
              </div>
            )}
            <div className="chat-tray-foot">
              <span>{context ? `${context.scope} · ${context.title}` : '快捷问题'}</span>
              <small>↑↓ 选择 · Enter 填入 · Esc 关闭</small>
            </div>
          </div>
        )}

        {!error && controls.trialNotice}
        {error && (
          <div className="chat-notice" role="status">
            <span>{error}</span>
            <span className="chat-notice-actions">
              {controls.loginHref && <a href={controls.loginHref}>登录继续聊</a>}
              {controls.loginHref && controls.trialExhausted && <CommunityLink trial/>}
              {controls.recoveryHref ? <a href={controls.recoveryHref}>回到剧情问答</a> : controls.loginHref ? null : controls.creditsExhausted ? <a href="/me#membership">升级账号</a> : mode === 'retry' ? (
                <>
                  <button type="button" onClick={retrySend}>重新发送</button>
                  <button
                    type="button"
                    onClick={() => {
                      edit()
                      input.current?.focus()
                    }}
                  >
                    继续编辑
                  </button>
                </>
              ) : (
                <button type="button" disabled={busy} onClick={reconnect}>重试</button>
              )}
            </span>
          </div>
        )}

        {topSlot}

        <div className="chat-inputbox" data-has-context={context ? 'true' : undefined}>
          <textarea
            ref={input}
            aria-label={label}
            placeholder={compact && compactPlaceholder ? compactPlaceholder : placeholder}
            rows={1}
            maxLength={questionLimit}
            value={mode === 'sending' ? '' : draft}
            readOnly={mode === 'sending' || mode === 'retry' || Boolean(controls.recoveryHref)}
            onChange={(event) => {
              const next = event.target.value
              setDraft(next)
              if (!composing.current) updateMenu(next, event.target.selectionStart)
            }}
            onCompositionStart={() => { composing.current = true; setMenuOpen(false) }}
            onCompositionEnd={event => {
              composing.current = false
              updateMenu(event.currentTarget.value, event.currentTarget.selectionStart)
            }}
            onKeyDown={handleKeyDown}
          />

          <div className="chat-compose-foot">
            <div className="chat-foot-left">
              {hasStarters && (
                <button
                  type="button"
                  className="chat-plus-btn"
                  aria-label="展开快捷提问与选项"
                  aria-expanded={menuOpen}
                  aria-haspopup="listbox"
                  data-open={menuOpen ? 'true' : undefined}
                  disabled={mode === 'running' || mode === 'sending'}
                  onClick={() => {
                    setMention(undefined)
                    setMenuOpen(open => Boolean(mention) || !open)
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
                  <span className="chat-scope-picker" title={context.scope + ' · ' + context.title}>
                    <span className="chat-scope-short" aria-hidden="true">{context.scope} ▾</span>
                    <select title={context.scope + ' · ' + context.title} className="chat-scope-select" aria-label="聊天范围" value={context.value}
                      onFocus={() => setMenuOpen(false)} onChange={event => context.onSelect?.(event.target.value)}>
                      {context.options.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
                    </select>
                  </span>
                ) : hasStarters && !context.options ? (
                  <button
                    type="button"
                    className="chat-scope-trigger"
                    aria-expanded={menuOpen}
                    onClick={() => {
                      setMention(undefined)
                    setMenuOpen(open => Boolean(mention) || !open)
                      setActiveIndex(0)
                    }}
                  >
                    <span className="chat-scope-kind">{context.scope}</span>
                    <span className="chat-scope-title">{context.title}</span>
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m6 9 6 6 6-6" />
                    </svg>
                  </button>
                ) : (
                  <span className="chat-scope-trigger" title={context.scope + ' · ' + context.title}>
                    <span className="chat-scope-kind">{context.scope}</span>
                    <span className="chat-scope-title">{context.title}</span>
                  </span>
                )
              )}

              {children}
            </div>

            <div className="chat-foot-right">
              {rightControls}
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
                >
                  已聊 {context.turnCount} 轮
                </button>
              ) : context?.fullChatHref ? (
                <a className="chat-thread-chip" href={context.fullChatHref}>
                  完整对话 ↗
                </a>
              ) : null}

              {mode === 'running' ? (
                <button
                  className="chat-send"
                  data-state="running"
                  type="button"
                  aria-label="停止回答"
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
                  aria-label="正在发送"
                  disabled
                >
                  <span className="chat-spinner" aria-hidden="true" />
                </button>
              ) : (
                <button
                  className="chat-send"
                  data-ready={canSend ? 'true' : undefined}
                  type="submit"
                  aria-label="发送问题"
                  disabled={!canSend}
                >
                  <Icon name="arrow" size={16} />
                </button>
              )}
            </div>
          </div>
        </div>
        {keptDraft && draft.trim() && (
          <div className="chat-draft-notice" role="status">{keptDraftNotice}</div>
        )}
      </div>
    </form>
  )
}
