import { CitationExcerpt } from './citation-excerpt'
import { readerError } from '../reader/account'
import { FieldText, SourceText, ReaderLink } from '../global/reader-view'
import { useReaderView, useMessages } from '../i18n/provider'
import { registry } from '../i18n/registry'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { ChatComposer, ChatProgress, type ComposerContext, type ComposerControls, type ComposerStarter } from './chat-composer'
import { Icon } from '../post/icons'
import {
  assertionLabel,
  explorationContentHref,
  explorationResponseLocale,
  explorationSessionId,
  explorationSessionUrl,
  latestCompletedExplorationTurn,
  explorationPosition,
  type ExplorationPosition,
  type ExplorationQuestion,
  type ExplorationSession,
  type ExplorationSessionList,
  type ExplorationTurn,
} from '@anime/global-shared/exploration'
import type { ChapterCard, CharacterCard, SceneCard, WorldCard, WorldOverview } from '@anime/global-shared/knowledge'
import { isCreditError, ReaderRequestError, refresh, request, useAccount } from '../reader/account'
import { AnswerContent, CitedWebPages, OutcomeAction, ResearchPanel } from './answer-research'
import { companionTopics } from './work-chat-data'
import { AnswerProcess } from './answer-process'
import { StoryBranches } from './story-branches'
import { authoritativeExplorationTurn, mergeExplorationSession, openExplorationTurnStream, type ExplorationSessionState } from './exploration-stream'
import { WorkChat } from './work-chat'
import { CompanionChapterLabel } from './work-chat-panels'
import './exploration.css'

const noTurns: ExplorationTurn[] = []

type TurnSnapshot = { work: string; sessionId: string; turn: ExplorationTurn }

function clearLocaleConflict(session: ExplorationSessionState, id: string) {
  return { ...session, localeConflicts: session.localeConflicts?.filter(conflict => conflict !== id) }
}

function replaceSessionInUrl(id: string) {
  const url = new URL(location.href)
  url.searchParams.set('session', id)
  url.searchParams.delete('chapter')
  url.searchParams.delete('scene')
  history.replaceState(history.state, '', url)
}

type Context = {
  stageKey?: string
  work: WorldCard
  workEntry?: boolean
  overview?: WorldOverview
  routeSession?: string
  chapter?: ChapterCard
  scene?: SceneCard
  person?: CharacterCard
  chapters?: ChapterCard[]
  scenes?: SceneCard[]
}




export function Exploration(props: Context) {
  const reader = useAccount()
  const [detailSession, setDetailSession] = useState<string | null>()
  const isWorkPage = Boolean(props.overview)
  useEffect(() => {
    if (props.stageKey) {
      let id: string | null = null
      try { id = sessionStorage.getItem(props.stageKey + '.session') } catch {}
      setDetailSession(explorationSessionId(id) ?? null)
    } else if (!isWorkPage) setDetailSession(explorationSessionId(new URL(location.href).searchParams.get('session')) ?? null)
  }, [isWorkPage, props.stageKey])
  // On the work route TanStack reacts to replaceState. Read its live session
  // atomically with the chapter/scene props even when the panel is remounted.
  const requestedSession = isWorkPage ? props.routeSession ?? null : detailSession
  const identity = reader && reader !== 'error' ? reader.id : undefined
  return (
    <ExplorationPanel
      key={JSON.stringify([identity, props.work.slug, props.chapter?.slug, props.scene?.slug, props.person?.slug, requestedSession])}
      {...props}
      readerId={requestedSession === undefined ? undefined : identity}
      requestedSession={requestedSession ?? undefined}
      accountPending={reader === undefined || requestedSession === undefined}
      accountError={reader === 'error'}
    />
  )
}

function ExplorationPanel({
  work, overview, chapter, scene, person, chapters, scenes, workEntry, stageKey, readerId, requestedSession, accountPending, accountError,
}: Context & {
  readerId?: string
  requestedSession?: string
  accountPending: boolean
  accountError: boolean
}) {
  const { locale } = useReaderView()
  const { t: copy } = useMessages()
  const cardLabel: Record<string, string> = {
    character: copy('nav.characters'),
    person: copy('nav.characters'),
    scene: copy('exploration.scene'),
    relation: copy('exploration.relationship'),
    evidence: copy('exploration.passage'),
    chapter: copy('exploration.chapter'),
    work: copy('exploration.edition'),
  }

  const isWorkPage = Boolean(overview)
  const path = 'exploration/' + work.slug
  const chapterSlug = chapter?.slug ?? ''
  const sceneSlug = scene?.slug ?? ''
  const [selected, setSelected] = useState(requestedSession)
  const pinnedSession = useRef(selected)
  const recoveringLink = useRef(false)
  const [sessions, setSessions] = useState<ExplorationSessionList['sessions']>()
  const [listError, setListError] = useState('')
  const createAttempt = useRef<(ExplorationPosition & { id: string }) | undefined>(undefined)
  const [session, setSession] = useState<ExplorationSessionState>()
  const [attempt, setAttempt] = useState<ExplorationQuestion>()
  const [draft, setDraft] = useState(() => {
    try { return stageKey ? sessionStorage.getItem(stageKey + '.draft') ?? '' : '' } catch { return '' }
  })
  useEffect(() => {
    if (!stageKey) return
    try {
      if (draft) sessionStorage.setItem(stageKey + '.draft', draft)
      else sessionStorage.removeItem(stageKey + '.draft')
    } catch {}
  }, [draft, stageKey])
  const [guestChat, setGuestChat] = useState(0)
  const [error, setError] = useState('')
  const [creditsExhausted, setCreditsExhausted] = useState(false)
  const [connectionIssue, setConnectionIssue] = useState('')
  const [busy, setBusy] = useState(false)
  const [load, setLoad] = useState(0)
  const mutation = useRef(false)
  const positionSaved = useRef(false)
  const entrySession = useRef<{ id: string; request?: Promise<ExplorationSession> } | undefined>(undefined)
  const heading = useRef<HTMLHeadingElement>(null)
  const dock = useRef<HTMLDivElement>(null)
  const turns = session?.turns ?? noTurns
  const lastCompleted = latestCompletedExplorationTurn(turns)
  const running = turns.find((turn) => turn.status === 'running')
  const streamTurnId = running?.streamVersion === 1 ? running.id : undefined
  const sessionId = session?.sessionId
  useEffect(() => {
    if (stageKey && sessionId) {
      try { sessionStorage.setItem(stageKey + '.session', sessionId) } catch {}
    }
  }, [stageKey, sessionId])
  const localeConflicts = session?.localeConflicts
  const streamLocaleConflict = Boolean(streamTurnId && localeConflicts?.includes(streamTurnId))
  const pollStreamSnapshot = useRef<() => void>(undefined)
  const getRunningTurn = useEffectEvent(() => running)
  const hasStreamLocaleConflict = useEffectEvent(() => streamLocaleConflict)
  // A route gives the initial position. Once loaded, the server owns the
  // session position, including any changes made by an explicit topic.
  const currentPosition: ExplorationPosition = session
    ? explorationPosition(session.chapter, session.scene, session.contextKind)
    : explorationPosition(chapterSlug, sceneSlug)
  const currentChapter = currentPosition.contextKind === 'work' ? undefined : chapter?.slug === currentPosition.chapter ? chapter
    : chapters?.find(item => item.slug === currentPosition.chapter)
  const currentScene = scene?.slug === currentPosition.scene && scene.chapter_slug === currentPosition.chapter ? scene
    : scenes?.find(item => item.slug === currentPosition.scene && item.chapter_slug === currentPosition.chapter)
  const pageHref = scene?.href ?? chapter?.href ?? person?.href ?? work.href
  const sourceContext = [
    !currentChapter && work.edition_label && { owner: work, field: 'edition_label', text: work.edition_label },
    currentScene && { owner: currentScene, field: 'title', text: currentScene.title },
    person && { owner: person, field: 'name', text: person.name },
  ].filter(part => part && part.text)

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
    if (!readerId || busy || streamTurnId) return
    let active = true
    let timer = 0
    const explicitPosition = Boolean(chapterSlug)
    async function sync() {
      clearTimeout(timer)
      const requested = pinnedSession.current
      try {
        let data: ExplorationSession
        const scopedEntry = (isWorkPage || stageKey) && (explicitPosition || workEntry) && !requested && !positionSaved.current
        if (scopedEntry) {
          // Entering a scene from the overview starts its own conversation. Keep
          // the creation key for retries; never move a previously opened chat.
          const entry = entrySession.current ??= { id: crypto.randomUUID() }
          entry.request ??= request(path + '/sessions', { id: entry.id, ...explorationPosition(chapterSlug, sceneSlug) }, readerId)
            .catch(cause => { entry.request = undefined; throw cause })
          data = await entry.request
        } else if (!isWorkPage && !stageKey && explicitPosition && !positionSaved.current) {
          data = await request(explorationSessionUrl(path + '/position', requested), explorationPosition(chapterSlug, sceneSlug), readerId)
        } else {
          data = await request(explorationSessionUrl(path, requested), undefined, readerId)
        }
        if (!active || mutation.current || pinnedSession.current !== requested) return
        if ((!requested && isWorkPage) || recoveringLink.current) {
          replaceSessionInUrl(data.sessionId)
          recoveringLink.current = false
        }
        positionSaved.current = true
        pinnedSession.current = data.sessionId
        setSession(current => mergeExplorationSession(current, data))
        setConnectionIssue('')
        if (data.turns.some((turn) => turn.status === 'running' && turn.streamVersion !== 1))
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
        setConnectionIssue(readerError((err as Error), copy, 'status.unavailable'))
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
  }, [readerId, path, chapterSlug, sceneSlug, selected, busy, load, isWorkPage, workEntry, streamTurnId])

  useEffect(() => {
    const turn = getRunningTurn()
    if (!readerId || !sessionId || !streamTurnId || !turn) return
    const turnId = streamTurnId
    const lifecycle = new AbortController()
    let timer: number | undefined
    let pollRequest: AbortController | undefined
    let polling = false
    let connected = false
    const snapshotPath = explorationSessionUrl(path + '/turns/' + turnId, sessionId)

    function stopPolling() {
      polling = false
      clearTimeout(timer)
      pollRequest?.abort()
    }

    function schedule(delay: number) {
      clearTimeout(timer)
      if (polling) timer = window.setTimeout(poll, delay)
    }

    function startPolling() {
      polling = true
      schedule(0)
    }

    async function poll() {
      if (!polling || pollRequest) return
      const controller = new AbortController()
      pollRequest = controller
      let delay = 900
      try {
        const data: TurnSnapshot = await request(snapshotPath, undefined, readerId, false, controller.signal)
        if (controller.signal.aborted || lifecycle.signal.aborted || data.sessionId !== sessionId || data.work !== work.slug) return
        if (stream.acceptSnapshot(data.turn)) {
          setSession(current => current?.sessionId === sessionId && current.localeConflicts?.includes(turnId)
            ? clearLocaleConflict(current, turnId) : current)
          if (connected) stopPolling()
        }
        setConnectionIssue('')
      } catch (error) {
        if (controller.signal.aborted) return
        setConnectionIssue(readerError((error as Error), copy, 'status.unavailable'))
        if (error instanceof ReaderRequestError && [401, 403, 404].includes(error.status)) {
          stopPolling()
          // A fresh session read handles a missing link or changed account.
          setSession(current => current?.sessionId === sessionId ? undefined : current)
          return
        }
        delay = 5000
      } finally {
        pollRequest = undefined
        if (!lifecycle.signal.aborted && (navigator.onLine || delay === 900)) schedule(delay)
      }
    }

    const stream = openExplorationTurnStream({
      work: work.slug, sessionId, readerId, turn, signal: lifecycle.signal,
      onTurn(next) {
        setSession(current => {
          if (current?.sessionId !== sessionId) return current
          const existing = current.turns.find(item => item.id === next.id)
          if (existing?.status !== 'running') return current
          return { ...current, turns: current.turns.map(item => item.id === next.id ? next : item) }
        })
      },
      onConnection(online, status) {
        connected = online
        if (connected) {
          if (!hasStreamLocaleConflict()) stopPolling()
          setConnectionIssue('')
        } else {
          if (status === 401) void refresh()
          startPolling()
        }
      },
      onTerminal: stopPolling,
    })
    pollStreamSnapshot.current = startPolling

    function wake(event: Event) {
      const visible = document.visibilityState === 'visible'
      if (!visible && event.type !== 'online') return
      stream.reconnect()
      if (visible && !pollRequest) schedule(0)
    }
    window.addEventListener('online', wake)
    document.addEventListener('visibilitychange', wake)
    return () => {
      pollStreamSnapshot.current = undefined
      lifecycle.abort()
      stopPolling()
      window.removeEventListener('online', wake)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [readerId, path, work.slug, sessionId, streamTurnId])

  useEffect(() => {
    // Keep the stream's cursor and its single-turn reads in sync.
    if (streamLocaleConflict) pollStreamSnapshot.current?.()
  }, [sessionId, streamTurnId, streamLocaleConflict])

  useEffect(() => {
    if (!readerId || !sessionId) return
    const ids = localeConflicts?.filter(id => id !== streamTurnId) ?? []
    if (!ids.length) return
    const lifecycle = new AbortController()
    let timer: number | undefined
    async function reconcile(id: string) {
      const snapshotPath = explorationSessionUrl(path + '/turns/' + id, sessionId)
      try {
        const data: TurnSnapshot = await request(snapshotPath, undefined, readerId, false, lifecycle.signal)
        if (lifecycle.signal.aborted || data.sessionId !== sessionId || data.work !== work.slug || data.turn.id !== id) return
        setSession(current => {
          if (current?.sessionId !== sessionId || !current.localeConflicts?.includes(id)) return current
          const accepted = current.turns.find(turn => turn.id === id)
          if (!accepted) return clearLocaleConflict(current, id)
          const turn = authoritativeExplorationTurn(accepted, data.turn)
          if (!turn) return current
          return { ...clearLocaleConflict(current, id), turns: current.turns.map(item => item.id === id ? turn : item) }
        })
      } catch {
        // Keep the accepted turn visible while retrying the scoped read.
      }
    }
    async function poll() {
      await Promise.all(ids.map(reconcile))
      if (!lifecycle.signal.aborted) timer = window.setTimeout(poll, 1500)
    }
    void poll()
    return () => {
      lifecycle.abort()
      clearTimeout(timer)
    }
  }, [localeConflicts, readerId, path, work.slug, sessionId, streamTurnId])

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
    setCreditsExhausted(false)
    setError('')
    try {
      const data: ExplorationSession = await request(explorationSessionUrl(path + suffix, pinnedSession.current), body, readerId)
      setSession(current => mergeExplorationSession(current, data))
      if (!suffix) {
        setAttempt(undefined)
        setDraft('')
      }
    } catch (err) {
      setCreditsExhausted(isCreditError(err))
      setError(isCreditError(err) ? copy('workChat.creditError') : readerError(err, copy, 'status.unavailable'))
    } finally {
      mutation.current = false
      setBusy(false)
    }
  }

  function sendQuestion(text: string, position: ExplorationPosition) {
    if (!session || running || attempt || mutation.current || !text.trim()) return
    const question = { ...position, id: crypto.randomUUID(), question: text.trim(), locale: registry[locale].tag }
    setAttempt(question)
    heading.current?.scrollIntoView({ block: 'start' })
    void mutate('', question)
  }

  function submit(text: string, target?: ExplorationPosition) {
    if (!text.trim()) return
    sendQuestion(person ? copy('exploration.aboutCharacter', { name: person.name, question: text.trim() }) : text, target ?? currentPosition)
  }

  function retry(turn: ExplorationTurn) {
    sendQuestion(turn.question, explorationPosition(turn.chapter, turn.scene, turn.contextKind))
  }

  async function listSessions() {
    if (!readerId) return
    setListError('')
    try {
      const list: ExplorationSessionList = await request(path + '/sessions', undefined, readerId)
      setSessions(list.sessions)
    } catch (err) {
      setListError(readerError((err as Error), copy, 'status.unavailable'))
    }
  }

  const firstTurnId = turns[0]?.id
  useEffect(() => {
    if (!isWorkPage || !readerId || !sessionId) return
    let active = true
    request(path + '/sessions', undefined, readerId).then((list: ExplorationSessionList) => {
      if (active) { setSessions(list.sessions); setListError('') }
    }).catch((err: Error) => { if (active) setListError(readerError(err, copy, 'status.unavailable')) })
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
    setSession(current => data && mergeExplorationSession(current, data))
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
      ...currentPosition,
    }
    createAttempt.current = pending
    try {
      const data: ExplorationSession = await request(path + '/sessions', pending, readerId)
      select(data.sessionId, data)
      if (!overview) await listSessions()
    } catch (err) {
      setListError(readerError((err as Error), copy, 'status.unavailable'))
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

  const restoredHref = (overview || !chapter) && (currentScene?.href ?? currentChapter?.href)
  const sessionMenu = readerId && (
    <details className="exploration-sessions" open={overview ? true : undefined} onToggle={(event) => {
      if (event.currentTarget.open) void listSessions()
    }}>
      <summary>{copy('exploration.myConversations')}</summary>
      <div>
        <button type="button" disabled={busy || Boolean(attempt)} onClick={() => void createSession()}>
          {createAttempt.current ? copy('exploration.retry') : copy('exploration.startANewConversation')}
        </button>
        {sessions?.map((item) => (
          <button key={item.id} type="button" aria-pressed={item.id === session?.sessionId}
            disabled={busy || Boolean(attempt) || item.id === session?.sessionId} onClick={() => select(item.id)}>
            <SourceText lang="">{item.title}</SourceText>
          </button>
        ))}
      </div>
      {listError && <div role="status">{listError} <button type="button" onClick={() => void listSessions()}>{copy('exploration.retry')}</button></div>}
    </details>
  )
  const creative = readerId && sessionId && session?.storyBranchesEnabled ? <StoryBranches key={readerId+'/'+sessionId} work={work.slug} session={sessionId} reader={readerId} turns={turns}/> : null
  const loading = accountPending || Boolean(readerId && !session)
  const controls: ComposerControls = {
    draft, setDraft, busy, creditsExhausted: Boolean(error) && creditsExhausted,
    mode: running ? 'running' : attempt ? (error && !busy ? 'retry' : 'sending') : loading || busy ? 'unavailable' : 'ready',
    error: error || connectionIssue || (accountError ? copy('exploration.couldNotConnectToYourAccount') : ''),
    retrySend: () => attempt && void mutate('', attempt),
    edit: () => {
      if (attempt && overview) setDraft(attempt.question)
      setAttempt(undefined)
      setError('')
    },
    reconnect: () => accountError ? void refresh() : setLoad(n => n + 1),
    stop: () => running && void mutate('/interrupt', { id: running.id }),
  }
  if (overview) {
    function login(target?: ExplorationPosition) {
      const entryQuery = new URLSearchParams({ explore: '1' })
      const entry = target ?? { chapter: chapterSlug, scene: sceneSlug }
      if (!selected && entry.contextKind === 'work') entryQuery.set('contextKind', 'work')
      if (!selected && entry.contextKind !== 'work' && entry.chapter) entryQuery.set('chapter', entry.chapter)
      if (!selected && entry.scene) entryQuery.set('scene', entry.scene)
      return '/login?returnTo=' + encodeURIComponent(explorationSessionUrl(work.href + '?' + entryQuery, selected))
    }
    const activeId = sessionId ?? selected
    const activeTitle = turns[0]?.question ?? attempt?.question
    const entries = (sessions ?? []).slice()
    if (sessionId && !entries.some(item => item.id === sessionId)) {
      entries.unshift({ id: sessionId, title: copy('exploration.newConversation'), chapter: '', scene: '' })
    }
    const handleNewChat = () => {
      if (readerId) void createSession()
      else { setDraft(''); setGuestChat(n => n + 1) }
    }
    const currentEntryTitle = (activeTitle || sessions?.find(item => item.id === activeId)?.title) ?? ''
    const navigation = <nav className="wc-chats" aria-label={copy('exploration.workConversation')}>
      <button type="button" className="wc-new" disabled={accountPending || busy || Boolean(attempt)}
        onClick={handleNewChat}><span aria-hidden="true">＋</span>{copy('exploration.newConversation')}</button>
      {entries.length > 0 && <div className="wc-chat-list">
        <span className="wc-rail-section-label">{copy('exploration.conversationHistory')}</span>
        {entries.map(item => {
          const active = item.id === activeId
          const title = (active && activeTitle) || item.title
          return <button type="button" key={item.id} aria-pressed={active} title={locale === 'zh' ? title : undefined}
            disabled={busy || Boolean(attempt)} onClick={() => { if (!active) select(item.id) }}>
            {title === copy('exploration.newConversation') ? title : <SourceText lang="">{title}</SourceText>}
          </button>
        })}
      </div>}
      {listError && <div role="status">{listError} <button type="button" onClick={() => setLoad(n => n + 1)}>{copy('exploration.retry')}</button></div>}
    </nav>
    return <WorkChat key={guestChat} world={overview} turns={turns} navigation={navigation}
      onNewChat={handleNewChat} activeSessionTitle={currentEntryTitle}
      creative={creative} sessionId={activeId}
      chapter={currentChapter} lockChapter={Boolean(currentChapter)} scene={currentScene}
      sessionPending={Boolean(selected && !session)}
      contextLabel={[currentChapter?.title, currentScene?.title].filter(Boolean).join(' · ')}
      positionHref={restoredHref ? contentHref(restoredHref) : undefined}
      linkTo={contentHref} loginHref={login}
      signedIn={Boolean(readerId)} loading={loading} topicsReady={!selected || Boolean(session)} controls={controls} send={submit} position={currentPosition} pending={attempt} retry={retry} />
  }
  const fullChatHref = chapter || person
    ? explorationSessionUrl(work.href + '?explore=1', session?.sessionId ?? selected)
    : undefined
  const detailStarters: ComposerStarter[] = companionTopics(currentPosition.contextKind ?? 'work', work, currentChapter, locale)
    .map(prompt => ({ icon: 'spark', label: prompt, prompt }))
  const dockScope = person ? copy('nav.characters') : scene ? copy('exploration.thisScene') : chapter ? copy('exploration.thisChapter') : copy('nav.works')
  const dockTitle = person?.name ? { owner: person, field: 'name', text: person.name }
    : { owner: scene?.title ? scene : chapter?.title ? chapter : work, field: 'title', text: scene?.title || chapter?.title || work.title }
  const composerContext: ComposerContext = {
    scope: dockScope,
    title: dockTitle,
    status: running ? undefined : attempt && !error ? copy('exploration.sending') : undefined,
    turnCount: turns.length,
    onJumpToThread: () => heading.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
    fullChatHref,
  }
  const loginReturnHref = '/login?returnTo=' + encodeURIComponent(explorationSessionUrl(pageHref + '?explore=1', selected))
  return (
    <section className="exploration" aria-labelledby="exploration">
      <header>
        <div>
          <h2 id="exploration" ref={heading}>{copy('exploration.discuss')}<FieldText owner={work} field="title">{work.title}</FieldText>{copy('exploration.discussSuffix')}</h2>
          <p>{currentChapter && <CompanionChapterLabel work={work} chapter={currentChapter} />}{sourceContext.map((part, index) => part && <FieldText key={part.field} owner={part.owner} field={part.field}>{currentChapter || index ? ' · ' : ''}{part.text}</FieldText>)}</p>
        </div>
        {fullChatHref ? (
          <ReaderLink href={fullChatHref}>{copy('exploration.backToWorkConversation')}</ReaderLink>
        ) : restoredHref ? (
          <ReaderLink href={contentHref(restoredHref) ?? restoredHref}>{copy('exploration.keepReading')}</ReaderLink>
        ) : null}
      </header>
      {!stageKey && sessionMenu}
      {!stageKey && creative}
      {readerId && (
        <div className="exploration-turns" role="log" aria-label={copy('exploration.conversationHistory')}>
          {attempt && !turns.some(turn => turn.id === attempt.id) && <article key={attempt.id}>
            <h3><SourceText lang="">{attempt.question}</SourceText></h3>
            {!error && <ChatProgress>{copy('exploration.sending')}</ChatProgress>}
          </article>}
          {[...turns].reverse().map((turn) => (
            <article key={turn.id}>
              <h3><SourceText lang="">{turn.question}</SourceText></h3>
              <AnswerProcess turn={turn}/>
              <AnswerContent turn={turn} linkTo={contentHref} paragraphClass="exploration-answer"/>
              <CitedWebPages turn={turn}/>
              <OutcomeAction turn={turn} locked={busy || Boolean(running || attempt)}
                onRetry={() => retry(turn)}/>
              {turn.status === 'interrupted' && <p className="exploration-meta">{copy('exploration.stopped')}</p>}
              {turn.id === lastCompleted?.id && Boolean(turn.followUps?.length) &&
                <nav className="wc-follow" aria-label={copy('exploration.keepChatting')}>
                  <small>{copy('exploration.keepChatting')}</small>
                  <div className="wc-follow-list">
                    {turn.followUps?.map(question => <button type="button" key={question}
                      disabled={busy || Boolean(running || attempt)} onClick={() => sendQuestion(question, currentPosition)}>
                      <span lang={explorationResponseLocale(turn.response_locale) ?? 'zh-CN'}>{question}</span>
                    </button>)}
                  </div>
                </nav>}
              {!!turn.research?.length && <details className="exploration-research"><summary>{copy('exploration.viewSourcesForThisAnswer')}</summary>
                <ResearchPanel turn={turn} linkTo={contentHref}/>
              </details>}
              {turn.status === 'interrupted' && !running && !attempt && (
                <button disabled={busy} type="button" onClick={() => retry(turn)}>{copy('exploration.askAgain')}</button>
              )}
              {(!turn.streamVersion || turn.status !== 'running') && turn.cards?.some(card => card.kind !== 'web') && <ul className="exploration-cards">
                {turn.cards.filter(card => card.kind !== 'web').map((card) => {
                  const href = contentHref(card.href)
                  return (
                    <li key={card.id}>
                      <small>{assertionLabel(card, kind => copy(`labels.${kind}`)) ?? cardLabel[card.kind] ?? copy('exploration.relatedMaterial')}</small>
                      <strong>{href ? <ReaderLink href={href}>{card.title ? <SourceText>{card.title}</SourceText> : copy('exploration.viewOriginal')}</ReaderLink> : <SourceText>{card.title}</SourceText>}</strong>
                      {card.text && <p><CitationExcerpt href={card.href} original={card.text}/></p>}
                      {card.source && <small><SourceText>{card.source}</SourceText></small>}
                    </li>
                  )
                })}
              </ul>}
            </article>
          ))}
          {!session && !connectionIssue && <p className="exploration-meta">{copy('exploration.loadingConversation')}</p>}
          {session && !attempt && turns.length === 0 && <p className="exploration-meta">{copy('exploration.whichPartOfTheStoryOrCharacterWouldYou')}</p>}
        </div>
      )}
      <div className="exploration-dock" ref={dock}>
        <div className="exploration-dock-inner">
          {readerId ? (
            <ChatComposer
              controls={controls}
              send={submit}
              context={composerContext}
              starters={detailStarters}
              label={person ? copy('chat.characterComposerLabel') : scene ? copy('exploration.questionAboutThisScene') : copy('exploration.questionAboutThisWork')}
              placeholder={person ? copy('chat.characterPlaceholder') : scene ? copy('exploration.whatWouldYouLikeToDiscussAboutThisScene') : copy('exploration.whatWouldYouLikeToDiscussAboutThisWork')}
            />
          ) : accountPending ? (
            <div className="exploration-dock-card" role="status">
              <ChatProgress>{copy('exploration.loadingYourReaderAccount')}</ChatProgress>
            </div>
          ) : accountError ? (
            <div className="exploration-dock-card" role="status">
              <span>{copy('exploration.couldNotConnectToYourAccount')}</span>
              <button type="button" className="exploration-dock-retry" onClick={() => void refresh()}>{copy('exploration.retry')}</button>
            </div>
          ) : (
            <div className="exploration-dock-card exploration-dock-guest">
              <div className="exploration-dock-guest-copy">
                <span className="chat-scope-kind">{dockScope}</span>
                <strong><FieldText owner={dockTitle.owner} field={dockTitle.field}>{dockTitle.text}</FieldText></strong>
                <span>{copy('exploration.signInToDiscussThisPartOfTheStory')}</span>
              </div>
              <ReaderLink className="exploration-dock-cta" href={loginReturnHref}>{copy('exploration.signInToStartChatting')}<Icon name="arrow" size={14} />
              </ReaderLink>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
