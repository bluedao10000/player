import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { chapterLabel, worldScene, type WorldOverview, type ChapterCard, type SceneCard, type SceneDetail } from '@anime/shared/knowledge'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import { brandMark } from '../../lib/brand'
import { siteName } from '../../site'
import { latestCompletedExplorationTurn, explorationPosition, type ExplorationPosition, type ExplorationQuestion, type ExplorationTurn } from '@anime/shared/exploration'
import { ReadingStatistics } from '../analytics/preferences'
import { Layout } from '../post/design'
import { Icon } from '../post/icons'
import { ChatComposer, ChatProgress, questionLimit, type ComposerControls } from './chat-composer'
import { companionChapterLabel, companionTopics, readableChapters, scopeOf, storyOpening } from './work-chat-data'
import { AnswerContent, CitedWebPages, LocalCitations, OutcomeAction, ResearchPanel } from './answer-research'
import { AnswerProcess } from './answer-process'
import { AnswerGallery } from './answer-gallery'
import { GlideMenu, TopicDock } from '../../components'
import { StoryClues, WorkInfo } from './work-chat-panels'

const sheetLabels = { work: '目录与对话', research: '出处与依据', clues: '剧情线索', setting: '故事背景' }
type Sheet = keyof typeof sheetLabels
type Props = {
  world: WorldOverview
  turns: ExplorationTurn[]
  creative?: ReactNode
  navigation: ReactNode
  onNewChat?: () => void
  activeSessionTitle?: string
  chapter?: ChapterCard
  lockChapter?: boolean
  scene?: SceneCard
  sessionId?: string
  contextLabel: string
  positionHref?: string
  linkTo: (href: string) => string | undefined
  loginHref: (target?: ExplorationPosition) => string
  signedIn: boolean
  loading: boolean
  topicsReady?: boolean
  controls: ComposerControls
  send: (value: string, target?: ExplorationPosition) => void
  position?: ExplorationPosition
  pending?: ExplorationQuestion
  retry: (turn: ExplorationTurn) => void
}

function PanelIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="3" width="18" height="18" rx="3" />
      <path d="M15 3v18" />
    </svg>
  )
}

export function WorkChat({
  world, turns, navigation, onNewChat, activeSessionTitle, creative, sessionId, chapter, lockChapter, scene, contextLabel, positionHref, linkTo, loginHref, signedIn,
  loading, topicsReady = true, controls, send, position, pending, retry,
}: Props) {
  const { work } = world
  const orderedChapters = readableChapters(world)
  const readerPosition = explorationPosition(position?.chapter ?? chapter?.slug, position?.scene ?? scene?.slug,
    position?.contextKind ?? (scene ? 'scene' : lockChapter && chapter ? 'chapter' : 'work'))
  const kind = readerPosition.contextKind ?? 'work'
  const opening = storyOpening(world, orderedChapters[0])
  const hasChapters = orderedChapters.length > 0
  const workOnly = !hasChapters && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(work.work_id) &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(work.slug)
  const [topicsOpen, setTopicsOpen] = useState(false)
  const [rightOpen, setRightOpen] = useState(true)
  const suggestions = topicsReady ? companionTopics(kind, work, chapter) : []
  const topicDockGroups = [{
    id: kind,
    title: kind === 'work' ? '聊这部' : '这一集',
    items: suggestions.map(question => ({ id: question, label: question, icon: <Icon name="spark" size={13}/>,
      payload: { question, target: readerPosition } })),
  }]
  const optimistic = pending && !turns.some(turn => turn.id === pending.id) ? pending : undefined
  const hasMessages = Boolean(turns.length || optimistic)
  useEffect(() => {
    setTopicsOpen(false)
  }, [sessionId, kind, readerPosition.chapter, readerPosition.scene])
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const [selectedTurnId, setSelectedTurnId] = useState<string>()
  const researchPane = useRef<HTMLElement>(null)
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
  const lastCompleted = latestCompletedExplorationTurn(turns)
  const completedId = lastAnswer?.status === 'completed' ? lastAnswer.id : undefined
  const latestId = optimistic?.id ?? turns.at(-1)?.id
  const panelTurn = turns.find(turn => turn.id === selectedTurnId)
  const sourceTrigger = useRef<HTMLButtonElement | null>(null)
  const [detail, setDetail] = useState<SceneDetail>()
  const sceneSlug = scene?.slug
  useEffect(() => {
    if (!sceneSlug) return
    let current = true
    worldScene(work.slug, sceneSlug).then(result => {
      if (current && result.work.work_id === work.work_id && result.work.revision === work.revision &&
          result.scene.slug === sceneSlug && result.chapter.slug === chapter?.slug) setDetail(result)
    }).catch(() => { /* The scene title and its published link remain usable. */ })
    return () => { current = false }
  }, [work.slug, work.work_id, work.revision, chapter?.slug, sceneSlug])
  const scenePage = detail && detail.work.work_id === work.work_id && detail.work.revision === work.revision &&
    detail.scene.slug === sceneSlug && detail.chapter.slug === chapter?.slug ? detail : undefined
  const followUps = lastCompleted?.followUps ?? []
  const { error, setDraft } = controls
  const locked = controls.mode !== 'ready' || controls.busy
  const setting = world.reader_intro?.setting || world.world_setting
  const draftKey = 'folio.work-question.' + work.slug
  const locationLabel = kind === 'work' ? scopeOf(world, orderedChapters.length) || '聊这部'
    : chapter ? companionChapterLabel(work, chapter)
    : scene?.title || '聊这部'

  function show(name: Sheet) {
    setSheet(name)
    if (!dialog.current?.open) dialog.current?.showModal()
  }

  useEffect(() => {
    setSelectedTurnId(undefined)
    dialog.current?.close()
  }, [sessionId])

  function returnToStory() {
    setSelectedTurnId(undefined)
    sourceTrigger.current?.focus({ preventScroll: true })
  }

  function inspectTurn(turn: ExplorationTurn, trigger: HTMLButtonElement) {
    sourceTrigger.current = trigger
    setSelectedTurnId(turn.id)
    if (window.matchMedia('(max-width: 940px)').matches) {
      show('research')
    } else {
      setRightOpen(true)
      researchPane.current?.focus({ preventScroll: true })
      researchPane.current?.scrollTo({ top: 0 })
    }
  }

  useEffect(() => {
    function followSettingLink() {
      if (location.hash === '#world-setting' && setting) show('setting')
    }
    followSettingLink()
    window.addEventListener('hashchange', followSettingLink)
    return () => window.removeEventListener('hashchange', followSettingLink)
  }, [setting])

  useEffect(() => {
    if (loading) return
    try {
      const saved = sessionStorage.getItem(draftKey)
      if (saved) {
        setDraft(saved.slice(0, questionLimit))
        if (signedIn) sessionStorage.removeItem(draftKey)
      }
    } catch { /* Storage can be disabled. */ }
  }, [signedIn, loading, draftKey, setDraft])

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

  function ask(input: string, target?: ExplorationPosition) {
    const question = input.trim()
    if (!question || locked || question.length > questionLimit) return
    const effectiveTarget = target ?? readerPosition
    if (!signedIn) {
      try { sessionStorage.setItem(draftKey, question) } catch { /* Login still works. */ }
      location.assign(loginHref(effectiveTarget))
      return
    }
    if (!hasMessages) openingTop.current = form.current?.getBoundingClientRect().top
    send(question, effectiveTarget)
  }

  function toStory() {
    dialog.current?.close()
    form.current?.querySelector('textarea')?.focus()
  }

  const overviewHref = chapter ? work.href + '?' + new URLSearchParams({
    chapter: chapter.slug, ...(scene && { scene: scene.slug }),
  }) + '#current-scene' : work.href
  const info = <WorkInfo world={world} chapterSlug={chapter?.slug} toStory={toStory} linkTo={linkTo} />
  const firstChapter = orderedChapters[0]
  const clues = <StoryClues world={world} chapter={chapter ?? firstChapter} scene={scene} scenePage={scenePage}
    openingCharacters={opening.characterSlugs} overviewHref={overviewHref} linkTo={linkTo}/>
  const sources = panelTurn && <ResearchPanel key={panelTurn.id} turn={panelTurn} linkTo={linkTo}/>
  const tabTitle = activeSessionTitle || turns[0]?.question || optimistic?.question || work.title

  return <div className="work-chat-shell" ref={shell}><Layout active="works"><div className="wc-layout" data-right-open={rightOpen ? 'true' : 'false'}>
    <div className="wc-left">
      <div className="wc-rail-top">
        <div className="wc-rail-brand">
          <a className="wc-rail-logo" href="/">
            <img src={brandMark} width="24" height="24" alt="" />
            <b>{siteName}</b>
          </a>
          <a className="wc-rail-me" href="/me" aria-label="我的" title="我的">
            <Icon name="user" size={16} />
          </a>
        </div>
        <nav className="wc-rail-links" aria-label="站点导航">
          <a href="/"><Icon name="compass" size={14}/><span>发现</span></a>
          <a href="/works" aria-current="page"><Icon name="map" size={14}/><span>作品</span></a>
          <a href="/characters"><Icon name="people" size={14}/><span>角色</span></a>
          <a href="/stories"><Icon name="book" size={14}/><span>故事</span></a>
        </nav>
      </div>
      {navigation}
      <aside className="wc-side" aria-label="作品目录">{info}</aside>
      {import.meta.env.VITE_FOLIO_ANALYTICS === '1' && (
        <div className="wc-rail-foot">
          <ReadingStatistics />
        </div>
      )}
    </div>

    <section className={hasMessages ? "wc-center" : "wc-center wc-empty"} aria-label="作品故事">
      <div className="wc-center-bar">
        <div className="wc-center-tabs">
          <span className="wc-tab" title={tabTitle}>
            <span>{tabTitle}</span>
          </span>
          {onNewChat && (
            <button type="button" className="wc-tab-add" aria-label="新对话" title="新对话" disabled={locked} onClick={onNewChat}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 5v14M5 12h14" />
              </svg>
            </button>
          )}
          <span className="wc-tools">
            {(['work', 'clues'] as const).map((name, i) => (
              <button key={name} type="button" aria-haspopup="dialog" onClick={() => show(name)}>
                <Icon name={i ? 'compass' : 'book'} size={14}/>
                {i ? '作品概览' : '目录'}
              </button>
            ))}
          </span>
        </div>

        <div className="wc-center-controls">
          <span className="wc-location">{locationLabel}</span>

          {!rightOpen && (
            <button
              type="button"
              className="wc-pane-toggle"
              aria-label="展开作品概览侧栏"
              title="展开作品概览"
              onClick={() => setRightOpen(true)}
            >
              <PanelIcon />
            </button>
          )}
        </div>
      </div>

      {hasMessages && <div className="wc-thread" ref={thread} tabIndex={0} aria-label="故事对话记录" role="region">
        <div role="log" aria-label="对话记录">
          {turns.map(turn => {
            return <article className="wc-turn" key={turn.id}>
              <p className="wc-user" aria-label="你的问题">{turn.question}</p>
              <AnswerProcess turn={turn}/>
              {!turn.answer && (Boolean(turn.research?.length || turn.cards?.length) || turn.artifact) && (
                <button className="wc-open-research" type="button"
                  aria-label={'看这次的出处：' + turn.question} onClick={event => inspectTurn(turn, event.currentTarget)}>
                  <Icon name="compass" size={14}/>{turn.cards?.length ? '看出处 · ' + turn.cards.length : '看出处'}
                  <Icon name="forward" size={11}/>
                </button>
              )}
              {turn.answer && (
                <div className="wc-answer">
                  <AnswerContent turn={turn} linkTo={linkTo}/>
                  {!turn.streamVersion && !turn.outcome && turn.media === undefined && <AnswerGallery world={world} turn={turn} linkTo={linkTo}/>}
                  <CitedWebPages turn={turn}/>
                  {(!turn.streamVersion || turn.status !== 'running') &&
                    <LocalCitations turn={turn} linkTo={linkTo} onInspect={trigger => inspectTurn(turn, trigger)}/>}
                  {followUps.length > 0 && turn.id === lastCompleted?.id && (
                    <nav className="wc-follow" aria-label="接着聊">
                      <small>接着聊</small>
                      <GlideMenu className="wc-follow-list">
                        {followUps.map((q, index) => (
                          <button
                            type="button"
                            key={q}
                            data-menu-row
                            disabled={locked}
                            style={{ animationDelay: `${index * 80}ms` }}
                            onClick={() => ask(q, readerPosition)}
                          >
                            <svg className="wc-follow-return" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <path d="M9 10l-5 5 5 5" />
                              <path d="M20 4v7a4 4 0 0 1-4 4H4" />
                            </svg>
                            <span>{q}</span>
                          </button>
                        ))}
                      </GlideMenu>
                    </nav>
                  )}
                </div>
              )}
              <OutcomeAction turn={turn} locked={locked} onRetry={() => retry(turn)}/>
              {turn.status === 'interrupted' && <p className="wc-retry">
                已停止 <button type="button" disabled={locked} onClick={() => retry(turn)}>再问一次</button>
              </p>}
            </article>
          })}
          {optimistic && <article key={optimistic.id} className="wc-turn">
            <p className="wc-user" aria-label="你的问题">{optimistic.question}</p>
            {!error && <ChatProgress>正在发送…</ChatProgress>}
          </article>}
        </div>
        {creative}
      </div>}

      <div className="wc-entry">
        {!hasMessages && <div className="wc-welcome">
          {scene?.image && <ResponsiveArtwork className="wc-scene-thumb" reference={scene.image}
            sizes="(max-width: 940px) min(94vw, 740px), min(62vw, 740px)" width={740} height={240} alt={scene.image_caption || scene.title}/>}
          <div className="wc-welcome-copy">
            {scene && <small>{[chapter && chapterLabel(work, chapter), scene.place].filter(Boolean).join(' · ')}</small>}
            <h2>{scene?.title || chapter?.title || opening.title}</h2>
            <p>{scene ? '可以拆解这幕戏、聊人物动机，也可以指定这幕里的角色来一段同人对话。' : workOnly ? '可以一起拆解剧情和伏笔、聊角色关系，或指定一个角色来段同人对话。' : chapter?.intro || opening.text}</p>
          </div>
        </div>}

        {hasMessages && suggestions.length > 0 && (
          <TopicDock
            groups={topicDockGroups}
            open={topicsOpen}
            showStrip={followUps.length === 0}
            onOpenChange={setTopicsOpen}
            onSelect={item => ask(item.payload.question, item.payload.target)}
            disabled={locked}
            resetKey={sessionId}
          />
        )}

        {(turns.length > 0 || hasChapters || workOnly) && <ChatComposer ref={form} controls={controls} send={ask}
          label={`关于《${work.title}》的问题`} placeholder={hasMessages ? '接着聊点什么…' : workOnly ? '关于这部作品，你想聊什么？' : '想聊哪段剧情，或者哪个角色？'}>
          {hasMessages && suggestions.length > 0 && <button type="button" data-topic-dock-trigger className="wc-browse" aria-expanded={topicsOpen} onClick={() => setTopicsOpen(open => !open)}><Icon name="book" size={15}/>挑个话题</button>}
          {!signedIn && !loading && <small>登录后就能保存对话，下次接着聊。</small>}
        </ChatComposer>}
        {!hasMessages && suggestions.length > 0 && (
          <nav className="wc-shortcuts" aria-label="快捷提问">
            <GlideMenu className="wc-shortcuts-nav" rowSelector="button[data-menu-row]">
              {suggestions.map((q, idx) => (
                <button
                  type="button"
                  key={q}
                  data-menu-row
                  disabled={locked}
                  style={{ animationDelay: `${idx * 60}ms` }}
                  onClick={() => ask(q)}
                >
                  <Icon name="spark" size={15}/>
                  <span>{q}</span>
                </button>
              ))}
            </GlideMenu>
          </nav>
        )}
      </div>
    </section>

    {rightOpen && (
      <aside className="wc-side wc-right" ref={researchPane} tabIndex={-1} aria-label={panelTurn ? sheetLabels.research : sheetLabels.clues}
        onKeyDown={event => { if (event.key === 'Escape' && panelTurn) returnToStory() }}>
        <div className="wc-right-head">
          <strong>{panelTurn ? '出处与依据' : '作品概览'}</strong>
          <div className="wc-right-head-actions">
            {positionHref && !panelTurn && (
              <a className="wc-right-read-link" href={positionHref} title={contextLabel || '接着读'}>
                接着读 <Icon name="forward" size={12}/>
              </a>
            )}
            <button
              type="button"
              className="wc-pane-toggle"
              aria-label="收起右侧栏"
              title="收起右侧栏"
              onClick={() => setRightOpen(false)}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>
        <div className="wc-right-body">
          {panelTurn ? <><button type="button" className="wc-back-context" onClick={returnToStory}>
            <Icon name="left" size={14}/>回到作品概览</button>{sources}</> : clues}
        </div>
      </aside>
    )}

    <dialog ref={dialog} className={`wc-sheet`} aria-label={sheet ? sheetLabels[sheet] : undefined}
      onClose={() => { setSheet(null); if (sheet === 'research') returnToStory() }} onClick={e => { if (e.target === dialog.current) dialog.current.close() }}>
      <div className="wc-sheet-inner"><div className="wc-sheet-head"><b>{sheet && sheetLabels[sheet]}</b><button onClick={() => dialog.current?.close()}>关闭</button></div>
        {sheet === 'work' && <>{navigation}{info}</>}{sheet === 'clues' && clues}{sheet === 'research' && sources}
        {sheet === 'setting' && <p id="world-setting">{setting}</p>}

      </div>
    </dialog>
  </div></Layout></div>
}
