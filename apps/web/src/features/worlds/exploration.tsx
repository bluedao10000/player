import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  explorationContentHref,
  explorationSessionId,
  explorationSessionUrl,
  type ExplorationPosition,
  type ExplorationQuestion,
  type ExplorationSession,
  type ExplorationSessionList,
  type ExplorationTurn,
} from '@anime/shared/exploration'
import type { ChapterCard, CharacterCard, SceneCard, WorldCard, WorldOverview } from '@anime/shared/knowledge'
import { ReaderRequestError, refresh, request, useAccount } from '../reader/account'
import { AnswerContent, CitedWebPages, ResearchPanel, searchProgress } from './answer-research'
import { WorkChat } from './work-chat'
import './exploration.css'

const noTurns: ExplorationTurn[] = []

function replaceSessionInUrl(id: string) {
  const url = new URL(location.href)
  url.searchParams.set('session', id)
  history.replaceState(history.state, '', url)
}

type Context = {
  work: WorldCard
  overview?: WorldOverview
  chapter?: ChapterCard
  scene?: SceneCard
  person?: CharacterCard
  chapters?: ChapterCard[]
  scenes?: SceneCard[]
}

const stateLabel = {
  running: '正在翻剧情…',
  completed: '',
  interrupted: '已停止',
  failed: '刚才卡了一下',
}

const cardLabel: Record<string, string> = {
  character: '角色',
  person: '角色',
  scene: '场景',
  relation: '关系',
  evidence: '片段',
  chapter: '章节',
  work: '版本',
}

export function Exploration(props: Context) {
  const reader = useAccount()
  const [requestedSession, setRequestedSession] = useState<string>()
  useEffect(() => {
    setRequestedSession(explorationSessionId(new URL(location.href).searchParams.get('session')))
  }, [])
  const identity = reader && reader !== 'error' ? reader.id : undefined
  return (
    <ExplorationPanel
      key={JSON.stringify([identity, props.work.slug, props.chapter?.slug, props.scene?.slug, props.person?.slug, requestedSession])}
      {...props}
      readerId={identity}
      requestedSession={requestedSession}
      accountPending={reader === undefined}
      accountError={reader === 'error'}
    />
  )
}

function ExplorationPanel({
  work, overview, chapter, scene, person, chapters, scenes, readerId, requestedSession, accountPending, accountError,
}: Context & {
  readerId?: string
  requestedSession?: string
  accountPending: boolean
  accountError: boolean
}) {
  const path = 'exploration/' + work.slug
  const chapterSlug = chapter?.slug ?? ''
  const sceneSlug = scene?.slug ?? ''
  const [selected, setSelected] = useState(requestedSession)
  const pinnedSession = useRef(selected)
  const recoveringLink = useRef(false)
  const [sessions, setSessions] = useState<ExplorationSessionList['sessions']>()
  const [listError, setListError] = useState('')
  const createAttempt = useRef<(ExplorationPosition & { id: string }) | undefined>(undefined)
  const [session, setSession] = useState<ExplorationSession>()
  const [attempt, setAttempt] = useState<ExplorationQuestion>()
  const [draft, setDraft] = useState('')
  const [guestChat, setGuestChat] = useState(0)
  const [error, setError] = useState('')
  const [connectionIssue, setConnectionIssue] = useState('')
  const [busy, setBusy] = useState(false)
  const [load, setLoad] = useState(0)
  const mutation = useRef(false)
  const positionSaved = useRef(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const dock = useRef<HTMLDivElement>(null)
  const turns = session?.turns ?? noTurns
  const running = turns.find((turn) => turn.status === 'running')
  const currentChapter = chapter ?? chapters?.find((item) => item.slug === session?.chapter)
  const currentScene = scene ?? scenes?.find((item) => item.slug === session?.scene)
  const pageHref = scene?.href ?? chapter?.href ?? person?.href ?? work.href
  const context = [work.edition_label, currentChapter?.title, currentScene?.title, person?.name].filter(Boolean).join(' · ')

  useEffect(() => {
    if (new URLSearchParams(location.search).get('explore') === '1' && !location.hash)
      heading.current?.scrollIntoView()
    const viewport = window.visualViewport
    const element = dock.current
    if (!viewport || !element) return
    function syncKeyboard() {
      if (!viewport || !element) return
      const inset = Math.max(0, document.documentElement.clientHeight - viewport.height - viewport.offsetTop)
      element.style.setProperty('--exploration-keyboard', inset + 'px')
    }
    viewport.addEventListener('resize', syncKeyboard)
    viewport.addEventListener('scroll', syncKeyboard)
    return () => {
      viewport.removeEventListener('resize', syncKeyboard)
      viewport.removeEventListener('scroll', syncKeyboard)
    }
  }, [])

  useEffect(() => {
    if (!readerId || busy) return
    let active = true
    let timer = 0
    const explicitPosition = Boolean(chapterSlug)
    async function sync() {
      clearTimeout(timer)
      const requested = pinnedSession.current
      try {
        const data: ExplorationSession = explicitPosition && !positionSaved.current
          ? await request(explorationSessionUrl(path + '/position', requested),
            { chapter: chapterSlug, scene: sceneSlug }, readerId)
          : await request(explorationSessionUrl(path, requested), undefined, readerId)
        if (!active || mutation.current || pinnedSession.current !== requested) return
        if (recoveringLink.current) {
          replaceSessionInUrl(data.sessionId)
          recoveringLink.current = false
        }
        positionSaved.current = true
        pinnedSession.current = data.sessionId
        setSession(data)
        setConnectionIssue('')
        if (data.turns.some((turn) => turn.status === 'running'))
          timer = window.setTimeout(wake, 1500)
      } catch (err) {
        if (!active || mutation.current || pinnedSession.current !== requested) return
        if (requested && !positionSaved.current && err instanceof ReaderRequestError &&
          err.status === 404 && err.code === 'session_unavailable') {
          recoveringLink.current = true
          pinnedSession.current = undefined
          setSelected(undefined)
          setConnectionIssue('')
          return
        }
        setConnectionIssue((err as Error).message)
        if (navigator.onLine) timer = window.setTimeout(wake, 5000)
      }
    }
    // Serialize wakeups with an outstanding poll.
    let inFlight: Promise<void> | undefined
    function wake() {
      if (inFlight) return
      inFlight = sync().finally(() => { inFlight = undefined })
    }
    function visible() {
      if (document.visibilityState === 'visible') wake()
    }
    wake()
    window.addEventListener('online', visible)
    document.addEventListener('visibilitychange', visible)
    return () => {
      active = false
      clearTimeout(timer)
      window.removeEventListener('online', visible)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [readerId, path, chapterSlug, sceneSlug, selected, busy, load])

  useEffect(() => {
    if (attempt && turns.some((turn) => turn.id === attempt.id)) {
      setAttempt(undefined)
      setDraft('')
      setError('')
    }
  }, [attempt, turns])

  async function mutate(suffix: string, body: ExplorationQuestion | { id: string }) {
    if (!readerId || mutation.current) return
    mutation.current = true
    setBusy(true)
    setError('')
    try {
      const data: ExplorationSession = await request(explorationSessionUrl(path + suffix, pinnedSession.current), body, readerId)
      setSession(data)
      if (!suffix) {
        setAttempt(undefined)
        setDraft('')
      }
    } catch (err) {
      setError((err as Error).message)
    } finally {
      mutation.current = false
      setBusy(false)
    }
  }

  function submit(text: string, target?: ExplorationPosition) {
    if (!session || running || attempt || mutation.current || !text.trim()) return
    const position: ExplorationPosition = {
      chapter: target?.chapter || chapterSlug || session.chapter,
      scene: target?.scene || (target && target.chapter !== session.chapter ? '' : chapterSlug ? sceneSlug : session.scene),
    }
    const question = { ...position, id: crypto.randomUUID(), question: person ? `关于${person.name}：${text.trim()}` : text.trim() }
    setAttempt(question)
    heading.current?.scrollIntoView({ block: 'start' })
    void mutate('', question)
  }

  function ask(event: FormEvent) {
    event.preventDefault()
    submit(draft)
  }

  function retry(turn: ExplorationTurn) {
    if (running || attempt || mutation.current) return
    const question = { id: crypto.randomUUID(), question: turn.question, chapter: turn.chapter, scene: turn.scene }
    setAttempt(question)
    void mutate('', question)
  }

  async function listSessions() {
    if (!readerId) return
    setListError('')
    try {
      const list: ExplorationSessionList = await request(path + '/sessions', undefined, readerId)
      setSessions(list.sessions)
    } catch (err) {
      setListError((err as Error).message)
    }
  }

  const sessionId = session?.sessionId
  const firstTurnId = turns[0]?.id
  const isWorkPage = Boolean(overview)
  useEffect(() => {
    if (!isWorkPage || !readerId || !sessionId) return
    let active = true
    request(path + '/sessions', undefined, readerId).then((list: ExplorationSessionList) => {
      if (active) { setSessions(list.sessions); setListError('') }
    }).catch((err: Error) => { if (active) setListError(err.message) })
    return () => { active = false }
  }, [isWorkPage, readerId, sessionId, firstTurnId, path, load])

  function select(id: string, data?: ExplorationSession) {
    if (!explorationSessionId(id)) return
    replaceSessionInUrl(id)
    recoveringLink.current = false
    pinnedSession.current = id
    positionSaved.current = Boolean(data)
    createAttempt.current = undefined
    setSelected(id)
    setSession(data)
    setAttempt(undefined)
    setDraft('')
    setError('')
    setConnectionIssue('')
  }

  async function createSession() {
    if (!readerId || mutation.current) return
    mutation.current = true
    setBusy(true)
    setListError('')
    const pending = createAttempt.current ?? {
      id: crypto.randomUUID(),
      chapter: chapterSlug || session?.chapter || '',
      scene: chapterSlug ? sceneSlug : session?.scene || '',
    }
    createAttempt.current = pending
    try {
      const data: ExplorationSession = await request(path + '/sessions', pending, readerId)
      select(data.sessionId, data)
      if (!overview) await listSessions()
    } catch (err) {
      setListError((err as Error).message)
    } finally {
      mutation.current = false
      setBusy(false)
    }
  }

  function contentHref(href: string) {
    const link = explorationContentHref(href)
    const path = link?.split('?')[0]
    return link && (path === work.href || path?.startsWith('/work/' + work.slug + '/') ||
      work.slug === 'tidepost' && /^\/(story|character)\//.test(link))
      ? explorationSessionUrl(link, session?.sessionId)
      : link
  }

  const restoredHref = !chapter && (currentScene?.href ?? currentChapter?.href)
  const sessionMenu = readerId && (
    <details className="exploration-sessions" open={overview ? true : undefined} onToggle={(event) => {
      if (event.currentTarget.open) void listSessions()
    }}>
      <summary>探索会话</summary>
      <div>
        <button type="button" disabled={busy || Boolean(attempt)} onClick={() => void createSession()}>
          {createAttempt.current ? '重试新建' : '新建探索'}
        </button>
        {sessions?.map((item) => (
          <button key={item.id} type="button" aria-pressed={item.id === session?.sessionId}
            disabled={busy || Boolean(attempt) || item.id === session?.sessionId} onClick={() => select(item.id)}>
            {item.title}
          </button>
        ))}
      </div>
      {listError && <div role="status">{listError} <button type="button" onClick={() => void listSessions()}>刷新会话</button></div>}
    </details>
  )
  if (overview) {
    const login = '/login?returnTo=' + encodeURIComponent(explorationSessionUrl(work.href + '?explore=1', selected))
    const activeId = sessionId ?? selected
    const activeTitle = turns[0]?.question ?? attempt?.question
    const entries = (sessions ?? []).slice()
    if (sessionId && !entries.some(item => item.id === sessionId)) {
      entries.unshift({ id: sessionId, title: '新对话', chapter: '', scene: '' })
    }
    const navigation = <nav className="wc-chats" aria-label="作品对话">
      <button type="button" className="wc-new" disabled={accountPending || busy || Boolean(attempt)}
        onClick={() => {
          if (readerId) void createSession()
          else { setDraft(''); setGuestChat(n => n + 1) }
        }}><span aria-hidden="true">＋</span>新对话</button>
      {entries.length > 0 && <div className="wc-chat-list">{entries.map(item => {
        const active = item.id === activeId
        const title = (active && activeTitle) || item.title
        return <button type="button" key={item.id} aria-pressed={active} title={title}
          disabled={busy || Boolean(attempt)} onClick={() => { if (!active) select(item.id) }}>{title}</button>
      })}</div>}
      {listError && <div role="status">{listError} <button type="button" onClick={() => setLoad(n => n + 1)}>刷新</button></div>}
    </nav>
    return <WorkChat key={guestChat} world={overview} turns={turns} navigation={navigation} sessionId={activeId}
      contextLabel={[currentChapter?.title, currentScene?.title].filter(Boolean).join(' · ')}
      positionHref={restoredHref ? contentHref(restoredHref) : undefined}
      linkTo={contentHref} loginHref={login}
      signedIn={Boolean(readerId)} loading={accountPending || Boolean(readerId && !session)}
      draft={draft} setDraft={setDraft} send={submit} running={Boolean(running)} busy={busy}
      pending={attempt} error={error || connectionIssue || (accountError ? '读者账户连接失败' : '')}
      retrySend={() => attempt && void mutate('', attempt)}
      edit={() => { if (attempt) setDraft(attempt.question); setAttempt(undefined); setError('') }}
      reconnect={() => accountError ? void refresh() : setLoad(n => n + 1)}
      stop={() => running && void mutate('/interrupt', { id: running.id })} retry={retry} />
  }
  return (
    <section className="exploration" aria-labelledby="exploration">
      <header>
        <div>
          <h2 id="exploration" ref={heading}>探索{work.title}</h2>
          <p>{context}</p>
        </div>
        {chapter || person ? (
          <a href={explorationSessionUrl(work.href + '?explore=1', session?.sessionId ?? selected)}>回到作品探索</a>
        ) : restoredHref ? (
          <a href={contentHref(restoredHref) ?? restoredHref}>回到刚才看的</a>
        ) : null}
      </header>
      {sessionMenu}
      {readerId && (
        <div className="exploration-turns" role="log" aria-label="探索记录">
          {[...turns].reverse().map((turn) => (
            <article key={turn.id}>
              <h3>{turn.question}</h3>
              <AnswerContent turn={turn} linkTo={contentHref} paragraphClass="exploration-answer"/>
              <CitedWebPages turn={turn}/>
              {stateLabel[turn.status] && <p className="exploration-meta">{turn.status === 'running' ? searchProgress(turn) || stateLabel.running : stateLabel[turn.status]}</p>}
              {!!turn.research?.length && <details className="exploration-research"><summary>查看本轮资料</summary>
                <ResearchPanel turn={turn} linkTo={contentHref}/>
              </details>}
              {(turn.status === 'failed' || turn.status === 'interrupted') && !running && !attempt && (
                <button disabled={busy} type="button" onClick={() => retry(turn)}>再问一次</button>
              )}
              {turn.cards?.some(card => card.kind !== 'web') && <ul className="exploration-cards">
                {turn.cards.filter(card => card.kind !== 'web').map((card) => {
                  const href = contentHref(card.href)
                  return (
                    <li key={card.id}>
                      <small>{cardLabel[card.kind] ?? '相关内容'}</small>
                      <strong>{href ? <a href={href}>{card.title || '查看原文'}</a> : card.title}</strong>
                      {card.text && <p>{card.text}</p>}
                      {card.source && <small>{card.source}</small>}
                    </li>
                  )
                })}
              </ul>}
            </article>
          ))}
          {!session && !connectionIssue && <p className="exploration-meta">正在读取探索记录…</p>}
          {session && turns.length === 0 && <p className="exploration-meta">可以问人物动机、剧情因果，也可以查找相关场景。</p>}
        </div>
      )}
      <div className="exploration-dock" ref={dock}>
        <div className="exploration-dock-inner">
          {(error || connectionIssue) && <div role="status" className="exploration-notice">
            <span>{error || connectionIssue}</span>
            {connectionIssue && !attempt && <button onClick={() => setLoad((n) => n + 1)}>重试</button>}
          </div>}
          {readerId ? (
            <form onSubmit={ask}>
              <textarea
                aria-label={person ? `关于${person.name}的问题` : scene ? '关于这幕的问题' : '关于这部作品的问题'}
                placeholder={person ? `关于${person.name}，你想知道什么？` : scene ? '这幕里发生了什么？' : '关于这部作品，你想知道什么？'}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                rows={2}
                maxLength={600}
                disabled={Boolean(attempt) || busy}
              />
              {running ? (
                <button type="button" disabled={busy} onClick={() => void mutate('/interrupt', { id: running.id })}>停止</button>
              ) : attempt ? (
                <>
                  <button type="button" disabled={busy} onClick={() => void mutate('', attempt)}>{busy ? '发送中…' : '重新发'}</button>
                  {!busy && <button type="button" onClick={() => { setAttempt(undefined); setError('') }}>继续编辑</button>}
                </>
              ) : (
                <button type="submit" disabled={!session || !draft.trim() || busy}>提问</button>
              )}
            </form>
          ) : accountPending ? (
            <p role="status">正在连接读者账户…</p>
          ) : accountError ? (
            <button type="button" onClick={() => void refresh()}>重新连接读者账户</button>
          ) : (
            <a href={'/login?returnTo=' + encodeURIComponent(explorationSessionUrl(pageHref + '?explore=1', selected))}>登录后提问</a>
          )}
        </div>
      </div>
    </section>
  )
}
