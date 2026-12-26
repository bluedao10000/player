import { recordLanding } from '../analytics/pack'
import { TrialNotice } from '../reader/trial'
import { Speaker } from './conversation'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { ChatComposer, ChatProgress, questionLimit, type ComposerContext, type ComposerControls, type ComposerStarter } from './chat-composer'
import { Icon } from '../post/icons'
import { ChatCompanion } from './companion/ChatCompanion'
import { CompanionConversationTracker } from './companion/controller'
import {
  assertionLabel,
  explorationContentHref,
  explorationSessionId,
  explorationSessionUrl,
  latestCompletedExplorationTurn,
  explorationPosition,
  type ExplorationPosition,
  type ExplorationQuestion,
  type ExplorationSession,
  type ExplorationSessionList,
  type ExplorationTurn,
} from '@anime/shared/exploration'
import type { ChapterCard, CharacterCard, SceneCard, WorldCard, WorldOverview } from '@anime/shared/knowledge'
import { cachedGuestId, ensureGuestSession, isGuestTrialError, isCreditError, ReaderRequestError, refresh, request, useAccount } from '../reader/account'
import { AnswerContent, CitedWebPages, OutcomeAction, ResearchPanel } from './answer-research'
import { companionChapterLabel, companionTopics, formatSessionEntries, normalizeSessionTitle } from './work-chat-data'
import { focusComposerTextarea, keptDraftNotice, selectSuggestionDraft } from './suggestion-draft'
import { AnswerProcess } from './answer-process'
import { openExplorationTurnStream } from './exploration-stream'
import './exploration.css'

const noTurns: ExplorationTurn[] = []

function replaceSessionInUrl(id: string) {
  const url = new URL(location.href)
  url.searchParams.set('session', id)
  url.searchParams.delete('chapter')
  url.searchParams.delete('scene')
  history.replaceState(history.state, '', url)
}

type Context = (
  | { overview: WorldOverview; chatView: typeof import('./work-chat').WorkChat }
  | { overview?: never; chatView?: never }
) & {
  stageKey?: string
  work: WorldCard
  workEntry?: boolean
  routeSession?: string
  chapter?: ChapterCard
  scene?: SceneCard
  person?: CharacterCard
  characterTopics?: string[]
  chapters?: ChapterCard[]
  scenes?: SceneCard[]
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
  work, overview, chatView: WorkChat, chapter, scene, person, characterTopics, chapters, scenes, workEntry, stageKey, readerId: accountId, requestedSession, accountPending, accountError,
}: Context & {
  readerId?: string
  requestedSession?: string
  accountPending: boolean
  accountError: boolean
}) {
  const isWorkPage = Boolean(overview)
  const [guestId, setGuestId] = useState(() => !accountId && requestedSession ? cachedGuestId() : undefined)
  const readerId = accountPending || accountError ? undefined : accountId ?? guestId
  const [exhausted, setExhausted] = useState(false)
  const [trialMessage, setTrialMessage] = useState('')
  const path = 'exploration/' + work.slug
  const chapterSlug = chapter?.slug ?? ''
  useEffect(() => { if (chapterSlug && !requestedSession && !stageKey) recordLanding() }, [chapterSlug, requestedSession, stageKey])
  const sceneSlug = scene?.slug ?? ''
  const guestStageKey = stageKey && 'folio.guest-question.' + work.slug + '.' + chapterSlug
  const [selected, setSelected] = useState(requestedSession)
  const pinnedSession = useRef(selected)
  const [sessionUnavailable, setSessionUnavailable] = useState(false)
  const missingSession = sessionUnavailable || Boolean(!accountPending && !accountError && selected && !readerId)
  const [sessions, setSessions] = useState<ExplorationSessionList['sessions']>()
  const [listError, setListError] = useState('')
  const createAttempt = useRef<(ExplorationPosition & { id: string }) | undefined>(undefined)
  const [session, setSession] = useState<ExplorationSession>()
  const thread = useRef<HTMLDivElement>(null)
  const [attempt, setAttempt] = useState<ExplorationQuestion>()
  const [draft, setDraft] = useState('')
  const [keptDraft, setKeptDraft] = useState(false)
  const [guestChat, setGuestChat] = useState(0)
  const [error, setError] = useState('')
  const [creditsExhausted, setCreditsExhausted] = useState(false)
  const [connectionIssue, setConnectionIssue] = useState('')
  const [busy, setBusy] = useState(false)
  const [load, setLoad] = useState(0)
  const reconnectStream = useRef<() => void>(undefined)
  const mutation = useRef(false)
  const positionSaved = useRef(false)
  const entrySession = useRef<{ id: string; request?: Promise<ExplorationSession> } | undefined>(undefined)
  const heading = useRef<HTMLHeadingElement>(null)
  const dock = useRef<HTMLDivElement>(null)
  const companionTrackerRef = useRef<CompanionConversationTracker | null>(null)
  if (!companionTrackerRef.current) companionTrackerRef.current = new CompanionConversationTracker()
  const companionTracker = companionTrackerRef.current
  const [companionActive, setCompanionActive] = useState(false)
  const turns = session?.turns ?? noTurns
  const lastCompleted = latestCompletedExplorationTurn(turns)
  const running = turns.find((turn) => turn.status === 'running')
  const streamTurnId = running?.streamVersion === 1 ? running.id : undefined
  const sessionId = session?.sessionId
  useEffect(() => {
    if (stageKey && sessionId) {
      try {
        sessionStorage.setItem(stageKey + '.session', sessionId)
        if (!accountId && guestStageKey) sessionStorage.setItem(guestStageKey, stageKey)
      } catch {}
    }
  }, [stageKey, sessionId, accountId, guestStageKey])
  const getRunningTurn = useEffectEvent(() => running)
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
  const draftPrefix = 'folio.work-question.' + work.slug
  const draftKey = stageKey ?? draftPrefix + '.' + (selected ?? pageHref)
  const context = [currentChapter ? companionChapterLabel(work, currentChapter) : work.edition_label,
    currentScene?.title, person?.name].filter(Boolean).join(' · ')

  useEffect(() => {
    if (accountPending || accountError) return
    const url = new URL(location.href)
    let initial = stageKey ? null : url.searchParams.get('prompt')
    try {
      const saved = sessionStorage.getItem(draftKey)
      if (saved !== null) initial = saved
      if (initial) sessionStorage.setItem(draftKey, initial.slice(0, questionLimit))
    } catch {}
    setDraft(initial?.slice(0, questionLimit) ?? '')
    if (!stageKey && url.searchParams.has('prompt')) {
      url.searchParams.delete('prompt')
      if (isWorkPage) url.searchParams.set('explore', '1')
      history.replaceState(history.state, '', url)
    }
  }, [accountPending, accountError, draftKey, stageKey, isWorkPage])

  function updateDraft(value: string) {
    setDraft(value)
    if (!value.trim()) setKeptDraft(false)
    try {
      if (value) sessionStorage.setItem(draftKey, value)
      else sessionStorage.removeItem(draftKey)
    } catch {}
  }

  function pickSuggestion(candidate: string, siblings: readonly string[]) {
    const result = selectSuggestionDraft(draft, candidate, siblings)
    if (result.keptExisting) {
      setKeptDraft(true)
      requestAnimationFrame(() => focusComposerTextarea(dock.current))
      return
    }
    setKeptDraft(false)
    const next = result.nextDraft.slice(0, questionLimit)
    updateDraft(next)
    requestAnimationFrame(() => focusComposerTextarea(dock.current, 'textarea', next))
  }

  const pinDraft = useEffectEvent((id: string) => {
    try {
      const value = sessionStorage.getItem(draftKey)
      const nextKey = draftPrefix + '.' + id
      if (value && draftKey !== nextKey) {
        sessionStorage.setItem(nextKey, value)
        sessionStorage.removeItem(draftKey)
      }
    } catch {}
  })

  useEffect(() => {
    if (new URLSearchParams(location.search).get('explore') === '1' && !location.hash)
      heading.current?.scrollIntoView()
  }, [])

  function openEntry(id: string) {
    const entry = entrySession.current ??= { id: crypto.randomUUID() }
    entry.request ??= request(path + '/sessions', { id: entry.id, ...explorationPosition(chapterSlug, sceneSlug) }, id)
      .catch(cause => { entry.request = undefined; throw cause })
    return entry.request
  }

  // Guest sessions move to the account on login. Check ownership and chapter
  // on the server before restoring any draft from the previous identity.
  async function claimedEntry(id: string) {
    if (!stageKey || !guestStageKey || !accountId) return
    let key: string | null = null, session: string | undefined
    try {
      key = sessionStorage.getItem(guestStageKey)
      if (key) session = explorationSessionId(sessionStorage.getItem(key + '.session'))
    } catch {}
    if (!key || !session) return
    try {
      const data: ExplorationSession = await request(explorationSessionUrl(path, session), undefined, id)
      if (data.sessionId === session && data.chapter === chapterSlug && data.contextKind === 'chapter') return { key, data }
    } catch (err) {
      if (!(err instanceof ReaderRequestError && err.code === 'session_unavailable' && err.status === 404)) throw err
    }
  }

  useEffect(() => {
    if (!readerId || busy || streamTurnId || missingSession) return
    const activeReader = readerId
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
          const claimed = await claimedEntry(activeReader)
          if (!active) return
          if (claimed && guestStageKey) {
            data = claimed.data
            try {
              const value = sessionStorage.getItem(claimed.key)
              if (value && !sessionStorage.getItem(draftKey)) updateDraft(value.slice(0, questionLimit))
              sessionStorage.removeItem(guestStageKey)
            } catch {}
          } else data = await openEntry(activeReader)
        } else if (!isWorkPage && !stageKey && explicitPosition && !positionSaved.current) {
          data = await request(explorationSessionUrl(path + '/position', requested), explorationPosition(chapterSlug, sceneSlug), readerId)
        } else {
          data = await request(explorationSessionUrl(path, requested), undefined, readerId)
        }
        if (!active || mutation.current || pinnedSession.current !== requested) return
        if (!requested && isWorkPage) {
          pinDraft(data.sessionId)
          replaceSessionInUrl(data.sessionId)
        }
        positionSaved.current = true
        pinnedSession.current = data.sessionId
        setSession(data)
        setConnectionIssue('')
        if (data.turns.some((turn) => turn.status === 'running' && turn.streamVersion !== 1))
          timer = window.setTimeout(wake, 1500)
      } catch (err) {
        if (!active || mutation.current || pinnedSession.current !== requested) return
        if (!accountId && err instanceof ReaderRequestError && err.status === 401) {
          setGuestId(undefined)
          setSessionUnavailable(true)
          setSession(undefined)
          return
        }
        if (requested && err instanceof ReaderRequestError &&
          err.status === 404 && err.code === 'session_unavailable') {
          setSessionUnavailable(true)
          setSession(undefined)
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
  }, [accountId, readerId, path, chapterSlug, sceneSlug, selected, busy, load, isWorkPage, workEntry, streamTurnId, missingSession])

  useEffect(() => {
    const turn = getRunningTurn()
    if (!readerId || !sessionId || !streamTurnId || !turn) return
    const lifecycle = new AbortController()
    let timer: number | undefined
    let pollRequest: AbortController | undefined
    let fallback = false
    const snapshotPath = explorationSessionUrl(path + '/turns/' + streamTurnId, sessionId)

    function stopPolling() {
      fallback = false
      clearTimeout(timer)
      pollRequest?.abort()
    }

    function schedule(delay: number) {
      clearTimeout(timer)
      if (fallback) timer = window.setTimeout(poll, delay)
    }

    async function poll() {
      if (!fallback || pollRequest) return
      const controller = new AbortController()
      pollRequest = controller
      let delay = 900
      try {
        const data: { work: string; sessionId: string; turn: ExplorationTurn } =
          await request(snapshotPath, undefined, readerId, false, controller.signal)
        if (controller.signal.aborted || lifecycle.signal.aborted || data.sessionId !== sessionId) return
        stream.acceptSnapshot(data.turn)
        setConnectionIssue('')
      } catch (error) {
        if (controller.signal.aborted) return
        setConnectionIssue((error as Error).message)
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
      onConnection(connected, status) {
        if (connected) {
          stopPolling()
          setConnectionIssue('')
        } else {
          if (status === 401) void refresh()
          fallback = true
          schedule(0)
        }
      },
      onTerminal: stopPolling,
    })

    function wake(event: Event) {
      const visible = document.visibilityState === 'visible'
      if (!visible && event.type !== 'online') return
      stream.reconnect()
      if (visible && !pollRequest) schedule(0)
    }
    reconnectStream.current = () => {
      stream.reconnect()
      if (fallback) schedule(0)
    }
    window.addEventListener('online', wake)
    document.addEventListener('visibilitychange', wake)
    return () => {
      reconnectStream.current = undefined
      lifecycle.abort()
      stopPolling()
      window.removeEventListener('online', wake)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [readerId, path, work.slug, sessionId, streamTurnId])

  useEffect(() => {
    if (attempt && turns.some((turn) => turn.id === attempt.id)) {
      setAttempt(undefined)
      clearSentDraft()
      setError('')
    }
  }, [attempt, turns])

  const clearSentDraft = useEffectEvent(() => updateDraft(''))

  async function mutate(suffix: string, body: ExplorationQuestion | { id: string }) {
    if (mutation.current || accountPending || accountError) return
    mutation.current = true
    setBusy(true)
    setCreditsExhausted(false)
    setError('')
    try {
      const id = readerId ?? await ensureGuestSession()
      let requested = pinnedSession.current
      if (stageKey && !requested && !accountId) {
        const opened = await openEntry(id)
        requested = pinnedSession.current = opened.sessionId
        setGuestId(id)
        setSelected(requested)
        setSession(opened)
      }
      const data: ExplorationSession = await request(explorationSessionUrl(path + suffix, requested), body, id)
      if (!suffix) updateDraft('')
      if (!accountId) {
        setGuestId(id)
        pinnedSession.current = data.sessionId
        positionSaved.current = true
        setSelected(data.sessionId)
        if (!stageKey && requested !== data.sessionId) replaceSessionInUrl(data.sessionId)
      }
      setSession(data)
      setTrialMessage('')
      if (!suffix) {
        setAttempt(undefined)
      }
    } catch (err) {
      if (isGuestTrialError(err) && 'question' in body) {
        updateDraft(displayQuestion(body.question))
        setAttempt(undefined)
        setExhausted(err.code === 'guest_trial_exhausted')
        setTrialMessage(err.message)
        return
      }
      setCreditsExhausted(isCreditError(err))
      setError((err as Error).message)
    } finally {
      mutation.current = false
      setBusy(false)
    }
  }

  function sendQuestion(text: string, position: ExplorationPosition, failedId?: string) {
    if (accountPending || accountError || missingSession || (readerId && !session) || running || attempt || mutation.current || !text.trim()) return
    const question = { ...position, id: failedId ?? crypto.randomUUID(), question: text.trim(),
      ...(failedId ? { retryFailed: true } : {}) }
    updateDraft(displayQuestion(question.question))
    setAttempt(question)
    requestAnimationFrame(() => thread.current?.lastElementChild?.scrollIntoView({ block: 'start' }))
    void mutate('', question)
  }

  function displayQuestion(question: string) {
    const prefix = person && '关于' + person.name + '：'
    return prefix && question.startsWith(prefix) ? question.slice(prefix.length) : question
  }

  function submit(text: string, target?: ExplorationPosition) {
    if (!text.trim()) return
    sendQuestion(person ? `关于${person.name}：${text.trim()}` : text, target ?? currentPosition)
  }

  function retry(turn: ExplorationTurn) {
    const reuse = stageKey && turn.status === 'failed' && turn.streamAttempt === 1 &&
      turn.errorCode !== 'unsafe_output' && turn.errorCode !== 'scope_changed'
    sendQuestion(turn.question, explorationPosition(turn.chapter, turn.scene, turn.contextKind), reuse ? turn.id : undefined)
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

  const firstTurnId = turns[0]?.id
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
    setSessionUnavailable(false)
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
      ...currentPosition,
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
    return link && (path === work.href || path?.startsWith('/work/' + work.slug + '/'))
      ? explorationSessionUrl(link, session?.sessionId)
      : link
  }

  const restoredHref = (overview || !chapter) && (currentScene?.href ?? currentChapter?.href)
  const sessionMenu = readerId && (
    <details className="exploration-sessions" open={overview ? true : undefined} onToggle={(event) => {
      if (event.currentTarget.open) void listSessions()
    }}>
      <summary>
        <Icon name="clock" size={14} />
        <span>我的对话</span>
      </summary>
      <div className="exploration-sessions-panel">
        <button type="button" className="exploration-session-new" disabled={busy || Boolean(attempt)} onClick={() => void createSession()}>
          {createAttempt.current ? '重试' : '＋ 开新对话'}
        </button>
        {sessions?.map((item) => (
          <button key={item.id} type="button" aria-pressed={item.id === session?.sessionId}
            disabled={busy || Boolean(attempt) || item.id === session?.sessionId} onClick={() => select(item.id)}>
            {normalizeSessionTitle(item.title)}
          </button>
        ))}
        {listError && <div className="exploration-sessions-err" role="status">{listError} <button type="button" onClick={() => void listSessions()}>重试</button></div>}
      </div>
    </details>
  )
  const loading = accountPending || Boolean(readerId && !session)
  const controls: ComposerControls = {
    draft: missingSession ? '' : draft, busy,
    setDraft: updateDraft,
    creditsExhausted: Boolean(error) && creditsExhausted,
    mode: missingSession ? 'unavailable' : running ? 'running' : attempt ? (error && !busy ? 'retry' : 'sending') : loading || busy ? 'unavailable' : 'ready',
    loginHref: !accountId && (missingSession || trialMessage) ? loginHref() : undefined,
    trialNotice: !accountId && guestId && !trialMessage && !missingSession && !busy && !running
      ? <TrialNotice guest={guestId} turn={lastCompleted?.id} /> : undefined,
    trialExhausted: exhausted && !accountId && !missingSession && Boolean(trialMessage),
    recoveryHref: missingSession ? freshHref() : undefined,
    error: missingSession ? '这段对话暂时打不开。' : trialMessage || error || connectionIssue || (accountError ? '账户暂时没连上。' : ''),
    retrySend: () => attempt && void mutate('', attempt),
    edit: () => {
      if (attempt) updateDraft(displayQuestion(attempt.question))
      setAttempt(undefined)
      setError('')
    },
    reconnect: () => {
      if (accountError) void refresh()
      else if (reconnectStream.current) reconnectStream.current()
      else setLoad(n => n + 1)
    },
    stop: () => running && void mutate('/interrupt', { id: running.id }),
  }
  function freshHref() {
    const query = new URLSearchParams({ explore: '1' })
    if (overview) {
      if (currentPosition.contextKind === 'work') query.set('contextKind', 'work')
      if (chapterSlug) query.set('chapter', chapterSlug)
      if (sceneSlug) query.set('scene', sceneSlug)
    }
    return (overview ? work.href : pageHref) + '?' + query
  }
  function loginHref() {
    if (stageKey) return '/login?returnTo=' + encodeURIComponent(location.pathname + location.search + location.hash)
    const target = explorationSessionUrl(freshHref(), sessionId ?? selected)
    return '/login?returnTo=' + encodeURIComponent(target + (overview ? '' : location.hash))
  }
  if (overview) {
    const activeId = sessionId ?? selected
    const activeTitle = turns[0]?.question ?? attempt?.question
    const entries = (sessions ?? []).slice()
    if (sessionId && !entries.some(item => item.id === sessionId)) {
      entries.unshift({ id: sessionId, title: '新对话', chapter: currentPosition.chapter ?? '', scene: currentPosition.scene ?? '' })
    }
    const formattedEntries = formatSessionEntries(entries, overview, activeId, activeTitle)
    const handleNewChat = () => {
      if (readerId) void createSession()
      else { updateDraft(''); setGuestChat(n => n + 1) }
    }
    const rawCurrentTitle = activeTitle || entries.find(item => item.id === activeId)?.title
    const currentEntryTitle = rawCurrentTitle ? normalizeSessionTitle(rawCurrentTitle) : ''
    const navigation = <nav className="wc-chats" aria-label="作品对话">
      <button type="button" className="wc-new" disabled={accountPending || busy || Boolean(attempt)}
        onClick={handleNewChat}><span aria-hidden="true">＋</span>新对话</button>
      {formattedEntries.length > 0 && <div className="wc-chat-list">
        <span className="wc-rail-section-label">对话记录</span>
        {formattedEntries.map(item => {
          const active = item.id === activeId
          return <button type="button" key={item.id} aria-pressed={active} title={item.displayTitle}
            disabled={busy || Boolean(attempt)} onClick={() => { if (!active) select(item.id) }}>{item.displayTitle}</button>
        })}
      </div>}
      {listError && <div role="status">{listError} <button type="button" onClick={() => setLoad(n => n + 1)}>重试</button></div>}
    </nav>
    return <WorkChat key={guestChat} world={overview} turns={turns} navigation={navigation}
      onNewChat={handleNewChat} activeSessionTitle={currentEntryTitle}
      sessionId={activeId}
      chapter={currentChapter} lockChapter={Boolean(currentChapter)} scene={currentScene}
      contextLabel={[currentChapter?.title, currentScene?.title].filter(Boolean).join(' · ')}
      positionHref={restoredHref ? contentHref(restoredHref) : undefined}
      linkTo={contentHref}
      loginHref={!accountId && !accountPending && !accountError ? loginHref() : undefined}
      signedIn={Boolean(accountId)} loading={loading} topicsReady={!selected || Boolean(session)} controls={controls} send={submit} position={currentPosition} pending={attempt} retry={retry} />
  }
  const fullChatHref = chapter || person
    ? explorationSessionUrl(work.href + '?explore=1', session?.sessionId ?? selected)
    : undefined
  const rawTopics = person
    ? (characterTopics ?? []).map(item => item.trim()).filter(Boolean)
    : currentPosition.contextKind === 'scene'
      ? []
      : companionTopics(currentPosition.contextKind ?? 'work', work, currentChapter)
  const detailStarters: ComposerStarter[] = [...new Set(rawTopics)]
    .slice(0, 4)
    .map(prompt => ({ icon: 'spark', label: prompt, prompt }))
  const firstScreenStarters = detailStarters.slice(0, 2)
  const menuStarters = detailStarters.slice(firstScreenStarters.length)
  const dockScope = person ? '角色' : scene ? '本幕' : chapter ? '本章' : '作品'
  const dockTitle = person?.name || scene?.title || chapter?.title || work.title
  const composerContext: ComposerContext = {
    scope: dockScope,
    title: dockTitle,
    status: running ? undefined : attempt && !error ? '正在发送…' : undefined,
    turnCount: turns.length,
    onJumpToThread: () => heading.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
    fullChatHref,
  }
  const showPersonCompanion = Boolean(person && !isWorkPage && !stageKey)
  const companionSnap = showPersonCompanion
    ? companionTracker.sync({
        accountId,
        guestId,
        work: work.slug,
        chapter: 'character-profile',
        revision: undefined,
        sceneId: 'character-profile:' + person!.slug,
        rawSceneCharacter: person!.slug,
        sessionId: sessionId ?? selected,
        initialTurnCount: turns.length,
      })
    : undefined
  const companionNode = showPersonCompanion && person && companionSnap ? (
    <ChatCompanion
      work={work.slug}
      sceneCharacter={person.slug}
      cast={[person]}
      visible={!accountPending && !accountError}
      readingHistory={false}
      keyboardOpen={false}
      conversationId={companionSnap.localConversationId}
      skipEntrance={companionSnap.skipEntrance}
      tracker={companionTracker}
      eventTick={0}
      onStageActiveChange={setCompanionActive}
    />
  ) : null
  const hasConversation = Boolean(turns.length || attempt)
  return (
    <section
      className="exploration"
      data-has-messages={hasConversation ? 'true' : undefined}
      data-has-person={person ? 'true' : undefined}
      data-companion-active={companionActive ? '1' : undefined}
      aria-labelledby="exploration"
    >
      <header className="exploration-head">
        <div className="exploration-head-copy">
          <h2 id="exploration" ref={heading}>{person ? `跟 Folio 聊${person.name}` : `聊聊《${work.title}》`}</h2>
          {context && <p className="exploration-context">{context}</p>}
        </div>
        <div className="exploration-head-actions">
          {!stageKey && sessionMenu}
          {fullChatHref ? (
            <a className="exploration-full-link" href={fullChatHref}>
              <span>回到作品对话</span>
              <Icon name="forward" size={13} />
            </a>
          ) : restoredHref ? (
            <a className="exploration-full-link" href={contentHref(restoredHref) ?? restoredHref}>
              <span>接着读</span>
              <Icon name="forward" size={13} />
            </a>
          ) : null}
        </div>
      </header>
      <div className="exploration-body">
        {readerId && (
          <div ref={thread} className="exploration-turns" role="log" aria-label="对话记录">
            {turns.map((turn) => (
              <article key={turn.id} className="exploration-turn">
                <h3 className="conversation-reader">{displayQuestion(turn.question)}</h3>
                <Speaker mode=""/>
                <AnswerContent turn={turn} linkTo={contentHref} paragraphClass="exploration-answer"/>
                {turn.status !== 'completed' && <AnswerProcess turn={turn}/>}

                <OutcomeAction turn={turn} locked={busy || Boolean(running || attempt)}
                  onRetry={() => retry(turn)}/>
                {turn.status === 'interrupted' && <p className="exploration-meta">已停止</p>}
                {turn.id === lastCompleted?.id && Boolean(turn.followUps?.length) &&
                  <nav className="wc-follow" aria-label="接着聊">
                    <small>接着聊</small>
                    <div className="wc-follow-list">
                      {turn.followUps?.map(question => <button type="button" key={question}
                        disabled={busy || Boolean(running || attempt)} onClick={() => pickSuggestion(question, turn.followUps ?? [])}>{question}</button>)}
                    </div>
                  </nav>}
                {turn.status === 'interrupted' && !running && !attempt && (
                  <button disabled={busy} type="button" className="exploration-inline-retry" onClick={() => retry(turn)}>再问一次</button>
                )}
                {(!turn.streamVersion || turn.status !== 'running') && Boolean(turn.cards?.length || turn.research?.length) && <details className="conversation-sources">
                  <summary>回看线索</summary>
                  {!!turn.research?.length && <ResearchPanel turn={turn} linkTo={contentHref}/>}
                  <CitedWebPages turn={turn}/>
                  <ul className="exploration-cards">
                  {turn.cards?.filter(card => card.kind !== 'web').map((card) => {
                    const href = contentHref(card.href)
                    return (
                      <li key={card.id}>
                        <small>{assertionLabel(card) ?? cardLabel[card.kind] ?? '相关内容'}</small>
                        <strong>{href ? <a href={href}>{card.title || '查看原文'}</a> : card.title}</strong>
                        {card.text && <p>{card.text}</p>}
                        {card.source && <small>{card.source}</small>}
                      </li>
                    )
                  })}
                </ul></details>}
              </article>
            ))}
            {attempt && !turns.some(turn => turn.id === attempt.id) && <article key={attempt.id} className="exploration-turn">
              <h3 className="conversation-reader">{displayQuestion(attempt.question)}</h3>
              {!error && <ChatProgress>正在发送…</ChatProgress>}
            </article>}
            {loading && !session && !connectionIssue && <p className="exploration-meta">正在加载对话…</p>}
          </div>
        )}
        {!(readerId && !session) && !missingSession && !hasConversation && (
          <div className="exploration-empty">
            <p className="exploration-empty-lead">
              {person
                ? firstScreenStarters.length > 0
                  ? `挑一句改改再发，或直接问 Folio 关于${person.name}的事`
                  : `直接写下你想跟 Folio 聊的，关于${person.name}的剧情或细节`
                : firstScreenStarters.length > 0
                  ? '挑一句改改再发，或直接写下你的问题'
                  : '你想聊哪段剧情，或是哪个角色？'}
            </p>
            {firstScreenStarters.length > 0 && (
              <div className="exploration-starter-grid" aria-label="快捷提问">
                {firstScreenStarters.map(item => (
                  <button
                    key={item.prompt}
                    type="button"
                    className="exploration-starter-btn"
                    disabled={controls.mode !== 'ready' || busy}
                    aria-pressed={draft.trim() === item.prompt}
                    onClick={() => pickSuggestion(item.prompt, firstScreenStarters.map(s => s.prompt))}
                  >
                    <span>{item.label}</span>
                    <Icon name="arrow" size={14} />
                  </button>
                ))}
              </div>
            )}
            {keptDraft && draft.trim() && (
              <p className="exploration-draft-kept" role="status">{keptDraftNotice}</p>
            )}
          </div>
        )}
      </div>
      <div className="exploration-dock" ref={dock}>
        <div className="exploration-dock-inner">
          {!accountPending && !accountError ? (
            <ChatComposer
              controls={controls}
              send={submit}
              context={composerContext}
              starters={hasConversation ? detailStarters : menuStarters}
              topSlot={companionNode}
              label={person ? `关于${person.name}的问题` : scene ? '关于这个场景的问题' : '关于这部作品的问题'}
              placeholder={person ? `关于${person.name}，你想问 Folio 什么？` : scene ? '想聊这一幕的哪一段？' : '关于这部作品，你想聊什么？'}
            >
              {guestId && !accountId && !controls.loginHref && <a className="exploration-save-link" href={loginHref()}>登录保存对话</a>}
            </ChatComposer>
          ) : accountPending ? (
            <div className="exploration-dock-card" role="status">
              <ChatProgress>正在加载读者账户…</ChatProgress>
            </div>
          ) : (
            <div className="exploration-dock-card" role="status">
              <span>账户暂时没连上。</span>
              <button type="button" className="exploration-dock-retry" onClick={() => void refresh()}>重试</button>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
