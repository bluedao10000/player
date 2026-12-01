import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { WorldOverview } from '@anime/shared/knowledge'
import type { ExplorationPosition, ExplorationQuestion, ExplorationTurn } from '@anime/shared/exploration'
import { Layout, SectionHeader } from '../post/design'
import { Icon } from '../post/icons'
import { getStoryGuide, nextStoryQuestion } from './work-chat-data'
import { scopeOf, StoryClues, WorkInfo } from './work-chat-panels'

type Sheet = '作品信息' | '故事线索' | '故事背景' | '换个话题' | '探索会话'
type Props = {
  world: WorldOverview
  turns: ExplorationTurn[]
  sessionMenu: ReactNode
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

const cardKinds: Record<string, string> = {
  character: '人物', person: '人物', scene: '场景', relation: '关系',
  evidence: '证据', chapter: '章节', work: '作品版本',
}

export function WorkChat({
  world, turns, sessionMenu, contextLabel, positionHref, linkTo, loginHref, signedIn,
  loading, draft, setDraft, send, running, busy, pending, error, retrySend, edit,
  reconnect, stop, retry,
}: Props) {
  const { work } = world
  const guide = getStoryGuide(world)
  const primary = guide.opening.question
  const topics = guide.groups.map(group => ({
    ...group, questions: group.questions.filter(q => q !== primary),
  })).filter(group => group.questions.length)
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const shell = useRef<HTMLDivElement>(null)
  const thread = useRef<HTMLDivElement>(null)
  const latest = useRef<HTMLElement>(null)
  const latestId = turns.at(-1)?.id
  const followUp = nextStoryQuestion(world, turns)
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

  useEffect(() => {
    if (latest.current && thread.current) {
      thread.current.scrollTop += latest.current.getBoundingClientRect().top - thread.current.getBoundingClientRect().top - 16
    }
  }, [latestId])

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
    send(question, guide.positions.get(question))
  }
  function toStory() {
    dialog.current?.close()
    thread.current?.focus()
    thread.current?.scrollTo({ top: 0 })
  }
  const info = <WorkInfo world={world} toStory={toStory} linkTo={linkTo} />
  const clues = <StoryClues world={world} cards={turns.at(-1)?.cards}
    openingCharacters={guide.opening.characterSlugs} linkTo={linkTo} />

  return <div className="work-chat-shell" ref={shell}><Layout active="works"><div className="wc-layout">
    <aside className="wc-side" aria-label="作品信息">{info}</aside>
    <section className="wc-center" aria-label="作品故事">
      <header className="wc-head"><div><h1>{work.title}</h1><small>{work.edition_label}</small></div>
        <span className="wc-scope">{scopeOf(world)}</span>
        <nav className="wc-actions" aria-label="查看作品资料">
          <span className="wc-tools">{(['作品信息', '故事线索'] as const).map((name, i) =>
            <button key={name} type="button" aria-haspopup="dialog" onClick={() => show(name)}><Icon name={i ? 'compass' : 'book'} size={14}/>{name}</button>)}</span>
          {signedIn && <button type="button" aria-haspopup="dialog" onClick={() => show('探索会话')}>探索会话</button>}
          {positionHref && <a href={positionHref}>{contextLabel || '回到探索位置'}</a>}
        </nav>
      </header>
      <div className="wc-thread" ref={thread} tabIndex={0} aria-label="故事对话记录" role="region">
        <div className="wc-welcome">
          <h2>{guide.opening.title}</h2><p>{guide.opening.text}</p>
          {primary && <button className="wc-first-question" type="button" disabled={locked} onClick={() => ask(primary)}>{primary}<Icon name="forward" size={16}/></button>}
        </div>
        <div role="log" aria-label="探索记录">
          {turns.map(turn => <article className="wc-turn" key={turn.id} ref={turn.id === latestId ? latest : undefined}>
            <p className="wc-user" aria-label="你的问题">{turn.question}</p>
            {turn.answer && <div className="wc-answer">
              <p>{turn.answer}</p>
              {!!turn.cards?.length && <details className="wc-citations"><summary><Icon name="book" size={15}/>查看出处 · {turn.cards.length}<Icon name="right" size={12}/></summary>
                <ul className="wc-sources">{turn.cards.map(card => <li key={card.id}>
                  <a href={linkTo(card.href)}>{cardKinds[card.kind] || '相关内容'} · {card.title}</a>
                  {card.text && <span>{card.text}</span>}{card.source && <small>{card.source}</small>}
                </li>)}</ul>
              </details>}
              {followUp && turn.id === latestId && <div className="wc-follow">
                <small>继续问</small>
                <button type="button" disabled={locked} onClick={() => send(followUp.question, followUp.position)}>
                  {followUp.question}<Icon name="forward" size={14}/>
                </button>
              </div>}
              {turn.cards?.some(c => c.kind === 'scene') && <div className="wc-follow">
                {turn.cards.filter(c => c.kind === 'scene').map(c => <a key={c.id} href={linkTo(c.href)}>去「{c.title}」继续探索 <Icon name="forward" size={14}/></a>)}
              </div>}
            </div>}
            {turn.status === 'running' && <p className="wc-pending"><Icon name="book" size={16}/>正在翻阅作品资料…</p>}
            {(turn.status === 'failed' || turn.status === 'interrupted') && <p className="wc-retry">
              {turn.status === 'failed' ? '这次未能完成' : '已停止'} <button disabled={locked} onClick={() => retry(turn)}>重试问题</button>
            </p>}
          </article>)}
        </div>
      </div>
      {(primary || turns.length > 0 || world.storylines.some(line => line.chapters.length)) && <form className="wc-composer" onSubmit={e => { e.preventDefault(); ask(draft) }}>
        {error && <div role="status" className="wc-retry">{error} {pending ? <>
          <button type="button" disabled={busy} onClick={retrySend}>重试发送</button>
          <button type="button" disabled={busy} onClick={edit}>继续编辑</button>
        </> : <button type="button" onClick={reconnect}>重新连接</button>}</div>}
        <div className="wc-inputbox">
          <textarea aria-label={`关于《${work.title}》的问题`} placeholder="想问哪一段？" rows={1} maxLength={600} value={draft}
            disabled={Boolean(pending)} onChange={e => setDraft(e.target.value)} onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
                e.preventDefault()
                e.currentTarget.form?.requestSubmit()
              }
            }} />
          <div className="wc-compose-foot">
            {!!topics.length && <button type="button" className="wc-browse" aria-haspopup="dialog" onClick={() => show('换个话题')}><Icon name="book" size={15}/>换个话题</button>}
            <small>{signedIn ? '根据已发布的作品资料回答' : loading ? '' : '登录后可提问并保存对话'}</small>
            {running ? <button type="button" className="wc-send" aria-label="停止回答" disabled={busy} onClick={stop}><span className="wc-stop"/></button> :
              <button type="submit" className="wc-send" aria-label="发送问题" disabled={locked || !draft.trim()}><Icon name="arrow" size={19}/></button>}
          </div>
        </div>
      </form>}
    </section>
    <aside className="wc-side wc-right" aria-label="故事线索">{clues}</aside>
    <dialog ref={dialog} className={`wc-sheet${sheet === '换个话题' ? ' wc-topic-sheet' : ''}`} aria-label={sheet ?? undefined}
      onClose={() => setSheet(null)} onClick={e => { if (e.target === dialog.current) dialog.current.close() }}>
      <div className="wc-sheet-inner"><div className="wc-sheet-head"><b>{sheet}</b><button onClick={() => dialog.current?.close()}>关闭</button></div>
        {sheet === '作品信息' && info}{sheet === '故事线索' && clues}
        {sheet === '故事背景' && <p id="world-setting">{setting}</p>}
        {sheet === '探索会话' && sessionMenu}
        {sheet === '换个话题' && topics.map(group => <section key={group.title}><SectionHeader>{group.title}</SectionHeader>
          <div className="wc-questions">{group.questions.map(q => <button type="button" key={q} disabled={locked} onClick={() => { dialog.current?.close(); ask(q) }}>{q}<Icon name="arrow" size={14}/></button>)}</div>
        </section>)}
      </div>
    </dialog>
  </div></Layout></div>
}
