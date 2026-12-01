import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { WorldOverview } from '@anime/shared/knowledge'
import type { ExplorationPosition, ExplorationQuestion, ExplorationTurn } from '@anime/shared/exploration'
import { Layout, SectionHeader } from '../post/design'
import { Icon } from '../post/icons'
import { getStoryGuide } from './work-chat-data'
import { AnswerGallery } from './answer-gallery'
import { nextStoryQuestions } from './answer-materials'
import { scopeOf, StoryClues, WorkInfo } from './work-chat-panels'

type Sheet = '作品档案' | '剧情线索' | '故事背景' | '挑个话题'
type Props = {
  world: WorldOverview
  turns: ExplorationTurn[]
  navigation: ReactNode
  sessionId?: string
  contextLabel: string
  positionHref?: string
  linkTo: (href: string) => string | undefined
  loginHref: string
  signedIn: boolean
  loading: boolean
  draft: string
  setDraft: (value: string) => void
  send: (value: string, target?: ExplorationPosition) => void
  running: boolean
  busy: boolean
  pending?: ExplorationQuestion
  error: string
  retrySend: () => void
  edit: () => void
  reconnect: () => void
  stop: () => void
  retry: (turn: ExplorationTurn) => void
}

const toolProgress: Record<string, string> = {
  resolve_entity: '翻完了角色和设定',
  get_context: '翻完了剧情原文',
  get_relations: '理清了角色关系',
  get_timeline: '对上了时间线',
  search_evidence: '找到了对应片段',
}

const cardKinds: Record<string, string> = {
  character: '角色', person: '角色', scene: '场景', relation: '关系',
  evidence: '片段', chapter: '章节', work: '版本',
}

export function WorkChat({
  world, turns, navigation, sessionId, contextLabel, positionHref, linkTo, loginHref, signedIn,
  loading, draft, setDraft, send, running, busy, pending, error, retrySend, edit,
  reconnect, stop, retry,
}: Props) {
  const { work } = world
  const guide = getStoryGuide(world)
  const primary = guide.opening.question
  const topics = guide.groups.map(group => ({
    ...group, questions: group.questions.filter(q => q !== primary),
  })).filter(group => group.questions.length)
  const [offset, setOffset] = useState(0)
  const shortcuts = Array.from(new Set([
    ...(primary ? [primary] : []),
    ...Array.from({ length: Math.max(0, ...guide.groups.map(group => group.questions.length)) }, (_, i) =>
      guide.groups.map(group => group.questions[i]).filter(Boolean)).flat(),
  ]))
  const suggestions = Array.from({ length: Math.min(3, shortcuts.length) }, (_, i) => shortcuts[(offset + i) % shortcuts.length])
  const optimistic = pending && !turns.some(turn => turn.id === pending.id) ? pending : undefined
  const hasMessages = Boolean(turns.length || optimistic)
  useEffect(() => { setOffset(0) }, [sessionId])
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const shell = useRef<HTMLDivElement>(null)
  const thread = useRef<HTMLDivElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const openingTop = useRef<number | undefined>(undefined)
  useLayoutEffect(() => {
    const top = openingTop.current
    if (!hasMessages || top === undefined || !form.current) return
    openingTop.current = undefined
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const offset = top - form.current.getBoundingClientRect().top
    const motion = form.current.animate([{ transform: `translateY(${offset}px)` }, { transform: 'translateY(0)' }],
      { duration: 280, easing: 'cubic-bezier(.22,1,.36,1)' })
    return () => motion.cancel()
  }, [hasMessages])
  const followEnd = useRef(true)
  const lastAnswer = turns.at(-1)
  const completedId = lastAnswer?.status === 'completed' ? lastAnswer.id : undefined
  const latestId = optimistic?.id ?? turns.at(-1)?.id
  const followUps = nextStoryQuestions(world, turns)
  const locked = loading || busy || running || Boolean(pending)
  const setting = world.reader_intro?.setting || world.world_setting
  const draftKey = 'folio.work-question.' + work.slug

  function show(name: Sheet) {
    setSheet(name)
    if (!dialog.current?.open) dialog.current?.showModal()
  }

  useEffect(() => {
    function followSettingLink() {
      if (location.hash === '#world-setting' && setting) show('故事背景')
    }
    followSettingLink()
    window.addEventListener('hashchange', followSettingLink)
    return () => window.removeEventListener('hashchange', followSettingLink)
  }, [setting])

  useEffect(() => {
    if (!signedIn) return
    try {
      const saved = sessionStorage.getItem(draftKey)
      if (saved) {
        setDraft(saved.slice(0, 600))
        sessionStorage.removeItem(draftKey)
      }
    } catch { /* Storage can be disabled. */ }
  }, [signedIn, draftKey, setDraft])

  useLayoutEffect(() => {
    followEnd.current = true
    const pane = thread.current
    if (pane) pane.scrollTop = pane.scrollHeight
  }, [sessionId, latestId])

  useLayoutEffect(() => {
    const pane = thread.current
    const article = pane?.querySelector('.wc-turn:last-child')
    if (!pane || !article || !completedId || !followEnd.current || article.clientHeight <= pane.clientHeight) return
    // Start a long illustrated reply at its question when it arrives.
    followEnd.current = false
    pane.scrollTop += article.getBoundingClientRect().top - pane.getBoundingClientRect().top
  }, [completedId])

  useEffect(() => {
    const pane = thread.current
    const log = pane?.firstElementChild
    if (!pane || !log) return
    const rememberPosition = () => {
      followEnd.current = pane.scrollHeight - pane.clientHeight - pane.scrollTop < 80
    }
    const observer = new ResizeObserver(() => {
      if (followEnd.current) pane.scrollTop = pane.scrollHeight
    })
    observer.observe(log, { box: 'border-box' })
    observer.observe(pane)
    pane.addEventListener('scroll', rememberPosition, { passive: true })
    return () => { observer.disconnect(); pane.removeEventListener('scroll', rememberPosition) }
  }, [hasMessages])

  useEffect(() => {
    const viewport = window.visualViewport
    const element = shell.current
    if (!viewport || !element) return
    const resize = () => {
      if (viewport.scale === 1) element.style.height = viewport.height + 'px'
    }
    resize()
    viewport.addEventListener('resize', resize)
    return () => viewport.removeEventListener('resize', resize)
  }, [])

  function ask(input: string) {
    const question = input.trim()
    if (!question || locked || question.length > 600) return
    if (!signedIn) {
      try { sessionStorage.setItem(draftKey, question) } catch { /* Login still works. */ }
      location.assign(loginHref)
      return
    }
    if (!hasMessages) openingTop.current = form.current?.getBoundingClientRect().top
    send(question, guide.positions.get(question))
  }
  function toStory() {
    dialog.current?.close()
    thread.current?.focus()
    thread.current?.scrollTo({ top: 0 })
  }
  const info = <WorkInfo world={world} toStory={toStory} linkTo={linkTo} />
  const clues = <StoryClues world={world} cards={optimistic ? undefined : turns.at(-1)?.cards}
    openingCharacters={guide.opening.characterSlugs} linkTo={linkTo} />

  return <div className="work-chat-shell" ref={shell}><Layout active="works"><div className="wc-layout">
    <div className="wc-left">{navigation}<aside className="wc-side" aria-label="作品档案">{info}</aside></div>
    <section className={hasMessages ? "wc-center" : "wc-center wc-empty"} aria-label="作品故事">
      <header className="wc-head"><div><h1>{work.title}</h1><small>{work.edition_label}</small></div>
        <span className="wc-scope">{scopeOf(world)}</span>
        <nav className="wc-actions" aria-label="查看作品档案">
          <span className="wc-tools">{(['作品档案', '剧情线索'] as const).map((name, i) =>
            <button key={name} type="button" aria-haspopup="dialog" onClick={() => show(name)}><Icon name={i ? 'compass' : 'book'} size={14}/>{name}</button>)}</span>
          {positionHref && <a href={positionHref}>{contextLabel || '回到刚才看的'}</a>}
        </nav>
      </header>
      {hasMessages && <div className="wc-thread" ref={thread} tabIndex={0} aria-label="故事对话记录" role="region">
        <div role="log" aria-label="探索记录">
          {turns.map(turn => <article className="wc-turn" key={turn.id}>
            <p className="wc-user" aria-label="你的问题">{turn.question}</p>
            {turn.answer && <div className="wc-answer">
              <p>{turn.answer}</p>
              <AnswerGallery world={world} turn={turn} linkTo={linkTo}/>
              {!!turn.cards?.length && <details className="wc-citations"><summary><Icon name="book" size={15}/>对应剧情 · {turn.cards.length}<Icon name="right" size={12}/></summary>
                <ul className="wc-sources">{turn.cards.map(card => <li key={card.id}>
                  <a href={linkTo(card.href)}>{cardKinds[card.kind] || '相关内容'} · {card.title}</a>
                  {card.text && <span>{card.text}</span>}{card.source && <small>{card.source}</small>}
                </li>)}</ul>
              </details>}
              {followUps.length > 0 && turn.id === latestId && <nav className="wc-follow" aria-label="顺着聊">
                <small>顺着聊</small>
                {followUps.map(q => <button type="button" key={q} disabled={locked}
                  onClick={() => send(q, { chapter: turn.chapter, scene: turn.scene })}>
                  {q}<Icon name="forward" size={14}/>
                </button>)}
              </nav>}
            </div>}
            {turn.status === 'running' && <p className="wc-pending" role="status"><Icon name="book" size={16}/>
              {toolProgress[turn.lastTool ?? ''] || '正在翻剧情…'}</p>}
            {(turn.status === 'failed' || turn.status === 'interrupted') && <p className="wc-retry">
              {turn.status === 'failed' ? '刚才卡了一下' : '已停止'} <button disabled={locked} onClick={() => retry(turn)}>再问一次</button>
            </p>}
          </article>)}
          {optimistic && <article key={optimistic.id} className="wc-turn">
            <p className="wc-user" aria-label="你的问题">{optimistic.question}</p>
            {!error && <p className="wc-pending" role="status"><Icon name="book" size={16}/>正在发送…</p>}
          </article>}
        </div>
      </div>}
      <div className="wc-entry">
        {!hasMessages && <div className="wc-welcome">
          <h2>{guide.opening.title}</h2><p>{guide.opening.text}</p>
        </div>}
        {(primary || turns.length > 0 || world.storylines.some(line => line.chapters.length)) && <form className="wc-composer" ref={form} onSubmit={e => { e.preventDefault(); ask(draft) }}>
          {error && <div role="status" className="wc-retry">{error} {pending ? <>
            <button type="button" disabled={busy} onClick={retrySend}>重新发</button>
            <button type="button" disabled={busy} onClick={edit}>继续编辑</button>
          </> : <button type="button" onClick={reconnect}>重试</button>}</div>}
          <div className="wc-inputbox">
            <textarea aria-label={`关于《${work.title}》的问题`} placeholder={hasMessages ? '接着聊点什么…' : '想聊哪段剧情，或者哪个角色？'} rows={1} maxLength={600} value={optimistic && !error ? '' : draft}
              disabled={Boolean(pending)} onChange={e => setDraft(e.target.value)} onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
                  e.preventDefault()
                  e.currentTarget.form?.requestSubmit()
                }
              }} />
            <div className="wc-compose-foot">
              {hasMessages && !!topics.length && <button type="button" className="wc-browse" aria-haspopup="dialog" onClick={() => show('挑个话题')}><Icon name="book" size={15}/>挑个话题</button>}
              <small>{signedIn ? '只聊已收录剧情，不乱剧透' : loading ? '' : '登录后就能开聊，记录也会帮你存着'}</small>
              {running ? <button type="button" className="wc-send" aria-label="停止回答" disabled={busy} onClick={stop}><span className="wc-stop"/></button> :
                <button type="submit" className="wc-send" aria-label="发送问题" disabled={locked || !draft.trim()}><Icon name="arrow" size={19}/></button>}
            </div>
          </div>
        </form>}
        {!hasMessages && shortcuts.length > 0 && <nav className="wc-shortcuts" aria-label="快捷提问">
          {suggestions.map(q => <button type="button" key={q} disabled={locked} onClick={() => ask(q)}>
            <Icon name={guide.positions.get(q)?.scene ? 'compass' : guide.positions.has(q) ? 'book' : 'spark'} size={16}/><span>{q}</span>
          </button>)}
          {shortcuts.length > 3 && <button type="button" className="wc-shuffle" onClick={() =>
            setOffset(n => (n + 3) % shortcuts.length)}>换一组 <Icon name="forward" size={13}/></button>}
        </nav>}
      </div>
    </section>
    <aside className="wc-side wc-right" aria-label="剧情线索">{clues}</aside>
    <dialog ref={dialog} className={`wc-sheet${sheet === '挑个话题' ? ' wc-topic-sheet' : ''}`} aria-label={sheet ?? undefined}
      onClose={() => setSheet(null)} onClick={e => { if (e.target === dialog.current) dialog.current.close() }}>
      <div className="wc-sheet-inner"><div className="wc-sheet-head"><b>{sheet}</b><button onClick={() => dialog.current?.close()}>关闭</button></div>
        {sheet === '作品档案' && info}{sheet === '剧情线索' && clues}
        {sheet === '故事背景' && <p id="world-setting">{setting}</p>}
        {sheet === '挑个话题' && topics.map(group => <section key={group.title}><SectionHeader>{group.title}</SectionHeader>
          <div className="wc-questions">{group.questions.map(q => <button type="button" key={q} disabled={locked} onClick={() => { dialog.current?.close(); ask(q) }}>{q}<Icon name="arrow" size={14}/></button>)}</div>
        </section>)}
      </div>
    </dialog>
  </div></Layout></div>
}
