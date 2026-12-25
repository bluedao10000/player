import { sourceValue } from '../translations/provenance'
import { useReaderView } from '../i18n/provider'
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import type { WorldOverview } from '@anime/global-shared/knowledge'
import { imageUrl } from '../../lib/images'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import { CharacterAvatar } from './character-avatar'
import { overview } from './api'
import { sceneActor, sceneCopy, sceneReplies, type SceneLocale } from './scene-copy'
import './scene-stage.css'

// The question panel is optional and opens from an already mounted scene.
const Exploration = lazy(() => import('./exploration').then(({ Exploration }) => ({ default: Exploration })))

export function savedScene(key: string) {
  try { return sessionStorage.getItem(key) ?? '' } catch { return '' }
}
export function saveScene(key: string, value: string) {
  try {
    if (value) sessionStorage.setItem(key, value)
    else sessionStorage.removeItem(key)
  } catch { /* Storage can be disabled in private browsing. */ }
}

export function usePendingReply() {
  const request = useRef<AbortController | null>(null)
  const [message, setMessage] = useState('')
  useEffect(() => () => request.current?.abort(), [])
  return {
    message,
    begin(text: string) {
      const controller = new AbortController()
      request.current = controller
      setMessage(text)
      return controller.signal
    },
    stop() { request.current?.abort() },
    finish() { request.current = null; setMessage('') },
  }
}

type StageProps = {
  work: string; chapter: string; locale: SceneLocale; storage: string; embedded?: WorldOverview
  name: string; label: string; identity: string; opening: string; prompt: string; share?: string
  draft: string; busy: boolean; pending: ReturnType<typeof usePendingReply>; onDraft: (value: string) => void
  started: boolean; children: ReactNode; header: ReactNode; canSpeak: boolean
}

export function SceneStage({ work, chapter, locale, storage, embedded, name, label, identity, opening, prompt, share,
  draft, busy, pending, onDraft, started, children, header, canSpeak }: StageProps) {
  const view = useReaderView()
  const copy = sceneCopy[locale]
  const [world, setWorld] = useState(embedded)
  const [failed, setFailed] = useState(false)
  const [attempt, reload] = useState(0)
  const [artFailed, setArtFailed] = useState(false)
  const [ask, setAsk] = useState(() => !embedded && new URLSearchParams(location.search).get('discussion') === '1')
  function switchMode(value: boolean) {
    const url = new URL(location.href)
    if (value) url.searchParams.set('discussion', '1')
    else url.searchParams.delete('discussion')
    history.replaceState(history.state, '', url)
    setAsk(value)
    if (value) setOpened(true)
  }
  const [opened, setOpened] = useState(ask)
  const [kept, setKept] = useState(false)
  const [copied, setCopied] = useState(false)
  const summary = useRef<HTMLDialogElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const role = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const [below, setBelow] = useState(false)
  const [expanded, expand] = useState(false)
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (embedded) { setWorld(embedded); return }
    let live = true
    setFailed(false)
    void overview({ data: work, view }).then(result => {
      if (result.work.slug !== work || !(result.chapters ?? result.storylines?.flatMap(row => row.chapters))?.some(item => item.slug === chapter)) throw Error()
      if (live) setWorld(result)
    }).catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [work, chapter, embedded, attempt])
  useEffect(() => {
    setSlow(false)
    if (!pending.message) return
    const timer = setTimeout(() => setSlow(true), 8000)
    return () => clearTimeout(timer)
  }, [pending.message])
  useEffect(() => {
    const viewport = window.visualViewport
    const root = panel.current
    if (!viewport || !root || embedded) return
    function sync() {
      if (viewport && viewport.scale === 1 && root) {
        root.style.setProperty('--scene-height', viewport.height + 'px')
        root.toggleAttribute('data-keyboard', viewport.height < window.innerHeight * .76)
      }
    }
    sync()
    viewport.addEventListener('resize', sync)
    return () => viewport.removeEventListener('resize', sync)
  }, [embedded])
  useEffect(() => {
    const content = role.current
    const node = embedded ? content?.closest<HTMLElement>('.wc-fan-thread') : content
    if (!content || !node || ask) return
    function trackPosition() {
      if (!node?.clientHeight) return
      const gap = node.scrollHeight - node.clientHeight - node.scrollTop
      following.current = gap < (following.current ? 80 : 28)
      setBelow(!following.current)
      saveScene(storage + '.scroll', following.current ? '' : String(node.scrollTop))
    }
    const position = savedScene(storage + '.scroll')
    if (position && started) {
      following.current = false
      node.scrollTop = Number(position)
    }
    node.addEventListener('scroll', trackPosition)
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => {
      if (following.current && node.clientHeight && started) node.scrollTop = node.scrollHeight
    })
    for (const child of content.children) observer?.observe(child)
    return () => {
      observer?.disconnect()
      node.removeEventListener('scroll', trackPosition)
    }
  }, [storage, started, embedded, ask])
  function latest() {
    const node = embedded ? role.current?.closest<HTMLElement>('.wc-fan-thread') : role.current
    if (node) node.scrollTop = node.scrollHeight
    following.current = true
    setBelow(false)
  }
  const episode = (world?.chapters ?? world?.storylines?.flatMap(row => row.chapters))?.find(item => item.slug === chapter)
  const person = world?.characters?.find(item => item.name === name || sourceValue(item, 'name', item.name) === name)
  const display = sceneActor(work, person?.name || name, locale)
  const art = episode?.image || world?.work.hero_asset_key
  const casino = work === 'sekamajo-tv-2026' && chapter === 'episode-11' && /赌场|casino|カジノ|카지노/i.test(label + opening)
  const sourceLabel = locale !== 'zh' && /[㐀-鿿]/u.test(label)
  const scene = casino ? copy.casinoTitle : (!sourceLabel && label) || episode?.title || display
  const original = locale !== 'zh' && !casino && /[㐀-鿿]/u.test(opening)
  const line = casino && locale !== 'zh' ? copy.casinoLine : original ? '' : opening || (casino ? copy.casinoLine : '')
  const options = sceneReplies(locale, line, casino, prompt)
  const compact = (started || !!pending.message) && !expanded
  const roleName = copy.role.replace('{name}', display)
  const selected = options.includes(draft)
  useEffect(() => {
    if (pending.message && !ask) latest()
  }, [pending.message])
  const first = !started && !pending.message && canSpeak
  async function copyLink() {
    if (!share) return
    try { await navigator.clipboard.writeText(share); setCopied(true) }
    catch { dialog.current?.querySelector('input')?.focus() }
  }
  async function shareLink() {
    if (!share) return
    try { await navigator.share({ url: share }) }
    catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) await copyLink()
    }
  }
  return <div className="scene-stage" data-compact={compact || undefined} data-embedded={!!embedded || undefined} ref={panel}>
    <aside className="scene-cover">
      {art && !artFailed && imageUrl(art) && <ResponsiveArtwork reference={art} alt="" width={720} height={420} loading="eager"
        sizes="(max-width: 760px) 94vw, 440px" onError={() => setArtFailed(true)}/>}
      <div>{art && !artFailed && imageUrl(art) && <small>{copy.art}</small>}<h3>{scene}</h3><p>{episode?.intro}</p></div>
    </aside>
    <div className="scene-chat">
      <div className="scene-toolbar">{header}
        {episode?.intro && <>
          <button type="button" onClick={() => summary.current?.showModal()}>{copy.recap}</button>
          <dialog ref={summary} aria-label={copy.recap}><h3>{episode.title}</h3><p>{episode.intro}</p>
            <button type="button" onClick={() => summary.current?.close()}>{copy.close}</button></dialog>
        </>}
        {started && embedded && <button className="scene-expand" type="button" aria-expanded={!compact} onClick={() => expand(!expanded)}>{compact ? copy.expand : copy.collapse}</button>}
        {share && <button type="button" onClick={() => { setCopied(false); dialog.current?.showModal() }}>{copy.share}</button>}
        {share && <dialog ref={dialog} aria-label={copy.share}><p>{copy.link}</p>
          <input aria-label={copy.copy} readOnly value={share} onFocus={e => e.target.select()}/>
          <button type="button" onClick={() => void copyLink()}>{copy.copy}</button>
          {typeof navigator.share === 'function' && <button type="button" onClick={() => void shareLink()}>{copy.share}</button>}
          {copied && <span role="status">{copy.copied}</span>}
          <button type="button" onClick={() => dialog.current?.close()}>{copy.close}</button></dialog>}
      </div>
      {!embedded && <div className="scene-switch" role="group" aria-label={scene}>
        <button type="button" aria-pressed={!ask} onClick={() => switchMode(false)}>{roleName}</button>
        <button type="button" aria-pressed={ask} onClick={() => switchMode(true)}>{copy.ask}</button>
      </div>}
      <div hidden={ask} className="scene-role" ref={role}>
        <div className="scene-start">
          <div className="scene-speaker"><CharacterAvatar name={display} portrait={person?.portrait} size={46}/>
            <div><strong>{display}</strong><small>{copy.ai} · {identity}</small></div></div>
          {line && <p className="scene-line">{line}</p>}
          {original && <details><summary>{copy.original}</summary><p lang="zh-CN">{opening}</p></details>}
          {first && <div className="scene-options">
            <small role="status">{kept && draft && !selected ? copy.edit : copy.intro}</small>
            {options.map(option => <button key={option} type="button" disabled={busy} aria-pressed={draft === option}
              onClick={() => {
                if (draft.trim() && !selected) { setKept(true); return }
                onDraft(option)
                const el = embedded ? panel.current?.closest('.work-chat-shell') : panel.current
                el?.querySelector<HTMLTextAreaElement>(embedded ? '.wc-fan-dock textarea' : '.scene-role textarea')?.focus()
              }}>{option}</button>)}
          </div>}
        </div>
        {children}
        {pending.message && <div className="scene-pending" role="status">
          <p className="conversation-reader">{pending.message}</p>{copy.waiting}
          <button type="button" data-slow={slow || undefined} onClick={pending.stop}>{copy.stop}</button></div>}
        {below && <button className="scene-latest" type="button" onClick={latest}>{copy.latest}</button>}
      </div>
      {opened && <div hidden={!ask} className="scene-ask">
        {world && episode ? <Suspense fallback={<p role="status">…</p>}><Exploration work={world.work} chapter={episode} stageKey={storage + '.ask'}/></Suspense> : failed ? <button type="button" onClick={() => reload(n => n+1)}>{copy.retry}</button> : <p role="status">…</p>}
      </div>}
    </div>
  </div>
}
