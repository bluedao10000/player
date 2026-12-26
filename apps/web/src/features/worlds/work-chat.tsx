import { sceneCopy } from './scene-copy'
import { Speaker } from './conversation'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { chapterLabel, worldScene, type WorldOverview, type ChapterCard, type SceneCard, type SceneDetail } from '@anime/shared/knowledge'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import { brandMark } from '../../lib/brand'
import { siteName } from '../../site'
import { explorationPosition, type ExplorationPosition, type ExplorationQuestion, type ExplorationTurn } from '@anime/shared/exploration'
import { Layout } from '../post/design'
import { Icon } from '../post/icons'
import { ChatComposer, ChatProgress, questionLimit, type ComposerControls } from './chat-composer'
import { CharacterAvatar } from './character-avatar'
import { chatCast, topicGroups, openingTopics, companionChapterLabel, readableChapters, scopeOf, storyOpening, prefixMention, mentionedCharacters } from './work-chat-data'
import { focusComposerTextarea, keptDraftNotice, selectSuggestionDraft } from './suggestion-draft'
import { AnswerContent, LocalCitations, OutcomeAction, ResearchPanel } from './answer-research'
import { AnswerProcess } from './answer-process'
import { AnswerGallery } from './answer-gallery'
import { GlideMenu, SegmentedControl, TopicDock } from '../../components'
import { EpisodeRoleplay, type RoleplayCatalog } from './episode-roleplay'
import { AnswerShare, shareExcerpt } from './answer-share'
import { StoryClues, WorkInfo } from './work-chat-panels'

const sheetLabels = { more: '更多', work: '目录与对话', research: '出处与依据', clues: '剧情线索' }
type Sheet = keyof typeof sheetLabels
type Props = {
  world: WorldOverview
  turns: ExplorationTurn[]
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
  signedIn: boolean
  loginHref?: string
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
  world, turns, navigation, onNewChat, activeSessionTitle, sessionId, chapter, lockChapter, scene, contextLabel, positionHref, linkTo, signedIn, loginHref,
  loading, topicsReady = true, controls, send, position, pending, retry,
}: Props) {
  const { work } = world
  const orderedChapters = readableChapters(world)
  const readerPosition = explorationPosition(position?.chapter ?? chapter?.slug, position?.scene ?? scene?.slug,
    position?.contextKind ?? (scene ? 'scene' : lockChapter && chapter ? 'chapter' : 'work'))
  const initialKind = readerPosition.contextKind ?? 'work'
  const opening = storyOpening(world, orderedChapters[0])
  const hasChapters = orderedChapters.length > 0
  const workOnly = !hasChapters && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(work.work_id) &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(work.slug)
  const [topicsOpen, setTopicsOpen] = useState(false)
  const [keptDraft, setKeptDraft] = useState(false)
  const [rightOpen, setRightOpen] = useState(true)
  const scopeKey = JSON.stringify([work.slug, sessionId, initialKind, readerPosition.chapter, readerPosition.scene])
  const [selection, setSelection] = useState<{ key: string; kind: typeof initialKind }>()
  const scopes = [
    ...(scene && chapter && scene.chapter_slug === chapter.slug ? [{ kind: 'scene' as const, label: '这一幕', title: scene.title }] : []),
    ...(chapter ? [{ kind: 'chapter' as const, label: '这一集', title: chapterLabel(work, chapter) || chapter.title }] : []),
    ...(!lockChapter || !chapter ? [{ kind: 'work' as const, label: '全作', title: scopeOf(world) || work.title }] : []),
  ]
  const scope = scopes.find(item => item.kind === (selection?.key === scopeKey ? selection.kind : initialKind)) ?? scopes[0]
  const kind = scope.kind
  const target = explorationPosition(kind === 'work' ? '' : chapter?.slug, kind === 'scene' ? scene?.slug : '', kind)
  const openingChapter = chapter ?? orderedChapters[0]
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
  const followEnd = useRef(true)
  const lastAnswer = turns.at(-1)
  const [showBottom, setShowBottom] = useState(false)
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
  const followUps = lastAnswer?.status === 'completed' && !optimistic ? lastAnswer.followUps ?? [] : []
  const { error, setDraft } = controls
  const locked = controls.mode !== 'ready' || controls.busy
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

  useLayoutEffect(() => {
    followEnd.current = true
    setShowBottom(false)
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
      const distance = pane.scrollHeight - pane.clientHeight - pane.scrollTop
      followEnd.current = distance < 80
      setShowBottom(!followEnd.current && distance > pane.clientHeight)
    }
    const observer = new ResizeObserver(() => {
      if (followEnd.current) pane.scrollTop = pane.scrollHeight
      rememberPosition()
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

  function ask(input: string, effectiveTarget = target) {
    const question = input.trim()
    if (!question || locked || question.length > questionLimit) return
    setKeptDraft(false)
    send(question, effectiveTarget)
  }

  function pickSuggestion(candidate: string, siblings: readonly string[]) {
    const result = selectSuggestionDraft(controls.draft, candidate, siblings)
    if (result.keptExisting) {
      setKeptDraft(true)
      requestAnimationFrame(() => focusComposerTextarea(form.current))
      return
    }
    setKeptDraft(false)
    flushSync(() => setDraft(result.nextDraft.slice(0, questionLimit)))
    focusComposerTextarea(form.current)
  }

  useEffect(() => {
    if (!controls.draft.trim()) setKeptDraft(false)
  }, [controls.draft])

  function toStory() {
    dialog.current?.close()
    form.current?.querySelector('textarea')?.focus()
  }

  const overviewHref = work.href
  const info = <WorkInfo world={world} chapterSlug={chapter?.slug} toStory={toStory} linkTo={linkTo} />
  const firstChapter = orderedChapters[0]
  const [catalog, setCatalog] = useState<RoleplayCatalog>()
  const [fanChoice, setFanChoice] = useState<{ chapter: string; character?: string; paused?: boolean }>()
  const [fanDock, setFanDock] = useState<HTMLDivElement | null>(null)
  const fanAvailable = catalog?.available && catalog.chapter === openingChapter?.slug
  useEffect(() => {
    if (fanAvailable && openingChapter && window.location.hash === '#episode-roleplay') {
      setFanChoice({ chapter: openingChapter.slug })
    }
  }, [fanAvailable, openingChapter?.slug])
  const fan = Boolean(fanAvailable && !fanChoice?.paused && fanChoice?.chapter === openingChapter?.slug)
  const fanNames = fanAvailable ? catalog.names.filter(name => world.characters.filter(person => person.name === name).length === 1) : []
  const groups = topicGroups(world, kind, chapter, scene, { sceneCast: scenePage?.scene_cast, fanNames, editorialReady: topicsReady })
  const suggestions = hasChapters || workOnly || turns.length ? openingTopics(groups) : []
  const shownQuestions = new Set(suggestions.map(item => item.question))
  const menuTopics = hasMessages
    ? suggestions
    : groups.flatMap(g => g.items.map(item => ({ category: g.label, icon: g.icon, question: item.question })))
        .filter(item => !shownQuestions.has(item.question))
        .slice(0, 6)
  const topicDockGroups = groups.map(group => ({
    id: group.id, title: group.label, items: group.items.map(({ question, person }) => ({
      id: question, label: question, payload: question,
      icon: person?.portrait ? <CharacterAvatar {...person} size={24}/> : <Icon name={group.icon} size={13}/>,
    })),
  }))
  const chooseFan = (character?: string) => {
    if (fanAvailable && openingChapter) setFanChoice({ chapter: openingChapter.slug, character })
  }
  const switcher = fanAvailable && <SegmentedControl ariaLabel="回答方式" className="wc-mode-switch"
    options={[{ value: 'read', label: sceneCopy.ask }, { value: 'fan', label: sceneCopy.actor }]} value={fan ? 'fan' : 'read'}
    onChange={value => value === 'fan' ? chooseFan(fanChoice?.chapter === openingChapter?.slug ? fanChoice?.character : undefined) : setFanChoice(current => current && { ...current, paused: true })}/>
  const chapterNames = mentionedCharacters(world, openingChapter?.intro ?? '')
  const cast = chatCast(world.characters, scenePage?.scene_cast ?? [], chapterNames.length ? chapterNames : opening.characterSlugs)
  const heading = scene?.title || chapter?.title || opening.title
  const episodeTag = openingChapter && chapterLabel(work, openingChapter)
  function mentionPerson(name: string) {
    flushSync(() => setDraft(prefixMention(controls.draft, name, world.characters).slice(0, questionLimit)))
    const input = form.current?.querySelector('textarea')
    input?.focus()
    input?.setSelectionRange(input.value.length, input.value.length)
  }
  const artwork = scene?.image || openingChapter?.image || work.hero_asset_key
  const availableScope = scopeOf(world)
  const clues = <StoryClues world={world} chapter={chapter ?? firstChapter} scene={scene} scenePage={scenePage}
    openingCharacters={opening.characterSlugs} overviewHref={overviewHref} linkTo={linkTo}/>
  const sources = panelTurn && <ResearchPanel key={panelTurn.id} turn={panelTurn} linkTo={linkTo}/>
  const conversationLabel = fan ? (fanChoice?.character || '角色试聊')
    : kind === 'work' ? '聊整部作品' : kind === 'scene' ? scope.title : chapter && chapterLabel(work, chapter) || scope.title
  const tabTitle = activeSessionTitle || turns[0]?.question || optimistic?.question || '新对话'

  return <div className="work-chat-shell" data-has-messages={hasMessages || undefined} data-fan={fan || undefined} ref={shell}><Layout active="works"><div className="wc-layout" data-right-open={rightOpen ? 'true' : 'false'}>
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
        </nav>
      </div>
      {navigation}
      <aside className="wc-side" aria-label="作品目录">{info}</aside>
    </div>

    <section className={hasMessages ? "wc-center" : "wc-center wc-empty"} aria-label="作品故事">
      <div className="wc-center-bar">
        <div className="wc-mobile-bar">
          <a href={work.href} aria-label="返回作品"><Icon name="left" size={18}/></a>
          <button type="button" className="wc-mobile-title" aria-haspopup="dialog" onClick={() => show('work')}>
            <small>{conversationLabel}</small><strong>{work.title}</strong>
          </button>
          {onNewChat && <button type="button" aria-label="新对话" disabled={locked} onClick={() => { setFanChoice(undefined); onNewChat() }}>＋</button>}
          <button type="button" aria-label="更多" aria-haspopup="dialog" onClick={() => show('more')}>⋯</button>
        </div>
        <div className="wc-center-tabs">
          <span className="wc-tab" title={tabTitle}>
            <span>{work.title} · {conversationLabel}</span>
          </span>
          {onNewChat && (
            <button type="button" className="wc-tab-add" aria-label="新对话" title="新对话" disabled={locked} onClick={() => { setFanChoice(undefined); onNewChat() }}>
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
              {!turn.answer && (Boolean(turn.research?.length || turn.cards?.length) || turn.artifact) && (
                <button className="wc-open-research" type="button"
                  aria-label={'看这次的出处：' + turn.question} onClick={event => inspectTurn(turn, event.currentTarget)}>
                  <Icon name="compass" size={14}/>{turn.cards?.length ? '看出处 · ' + turn.cards.length : '看出处'}
                  <Icon name="forward" size={11}/>
                </button>
              )}
              {turn.answer && (
                <div className="wc-answer">
                  <Speaker mode=""/>
                  <AnswerContent turn={turn} linkTo={linkTo} people={world.characters} fanNames={fanNames} onFan={chooseFan}/>
                  {!turn.streamVersion && !turn.outcome && turn.media === undefined && <AnswerGallery world={world} turn={turn} linkTo={linkTo}/>}
                  {turn.status !== 'running' &&
                    <LocalCitations chapters={orderedChapters} scenes={world.scenes} turn={turn} linkTo={linkTo}
                      share={<AnswerShare work={work.title} chapter={chapterLabel(work, orderedChapters.find(item => item.slug === turn.chapter) ?? { label: '' })}
                        sharePath={work.href + (turn.chapter ? '/chapter/' + turn.chapter : '')}
                        question={turn.question} excerpt={shareExcerpt(turn.answer)}/>} regenerate={locked ? undefined : () => retry(turn)} onInspect={trigger => inspectTurn(turn, trigger)}/>}
                  {followUps.length > 0 && turn.id === lastAnswer?.id && (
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
                            onClick={() => pickSuggestion(q, followUps)}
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
              {turn.status !== 'completed' && <AnswerProcess turn={turn}/>}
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
      </div>}

      {!hasMessages && <div className="wc-opening">
        <div className="wc-welcome">
          {artwork ? <ResponsiveArtwork className="wc-scene-thumb" reference={artwork}
            sizes="(max-width: 940px) min(94vw, 740px), min(62vw, 740px)" width={740} height={240} alt={scene?.image ? scene.image_caption || scene.title : openingChapter?.image ? openingChapter.image_caption || openingChapter.title : work.title}/> : <span className="wc-scene-thumb wc-placeholder" aria-hidden="true"/>}
          <div className="wc-welcome-copy">
            <div className="wc-meta">
              {episodeTag && !heading.includes(episodeTag) && !/第\s*[\d一二三四五六七八九十百]+\s*[话話集]/u.test(heading) && <span>{episodeTag}</span>}
              {scene?.place && <span>{scene.place}</span>}
              {availableScope && <span className="wc-range">{availableScope}</span>}
            </div>
            <h2>{heading}</h2>
            <p>{scene ? '和 Folio 拆解这幕戏，聊聊人物动机。' : workOnly ? '和 Folio 聊剧情、伏笔和角色关系。' : chapter?.intro || opening.text}</p>
          </div>
        </div>

        {cast.length > 0 && (hasChapters || workOnly) && <section className="wc-cast-start"><h3>聊聊哪些人物</h3>
          <div>{cast.map(person => <button type="button" key={person.slug} title={person.name} aria-label={'@' + person.name}
            onClick={() => mentionPerson(person.name)}>
            <CharacterAvatar {...person}/><span className="wc-cast-name">{person.name.split(/[（(]/u)[0].trim() || person.name}</span></button>)}</div>
        </section>}
        {suggestions.length > 0 && <nav className="wc-shortcuts" aria-label="快捷提问">
          <h3>从这里聊起</h3>
          <div className="wc-starter-grid">
            {suggestions.map(({ category, icon, question }) => <button type="button" key={question} disabled={locked}
              aria-pressed={controls.draft.trim() === question}
              onClick={() => pickSuggestion(question, suggestions.map(item => item.question))}>
              <small><Icon name={icon} size={14}/>{category}</small>
              <span>{question}</span>
            </button>)}
          </div>
          {keptDraft && controls.draft.trim() && <p className="wc-draft-kept" role="status">{keptDraftNotice}</p>}
        </nav>}
      </div>}

      {openingChapter && <div className="wc-fan-thread" hidden={!fan}>
        <EpisodeRoleplay work={work.slug} chapter={openingChapter.slug} placement={{
          world, chapter: openingChapter.slug, switcher, dock: fan ? fanDock : null, active: fan, character: fanChoice?.character, onCatalog: setCatalog,
        }}/>
      </div>}
      <div className="wc-entry">
        <div className="wc-fan-dock" hidden={!fan}><div ref={setFanDock}/>{fan && switcher}</div>
        {hasMessages && showBottom && <button type="button" className="wc-to-bottom" aria-label="回到底部" onClick={() => {
          if (thread.current) thread.current.scrollTop = thread.current.scrollHeight
          followEnd.current = true
          setShowBottom(false)
          thread.current?.focus({ preventScroll: true })
        }}>↓</button>}
        {hasMessages && suggestions.length > 0 && (
          <TopicDock
            groups={topicDockGroups}
            open={topicsOpen}
            showStrip={followUps.length === 0}
            onOpenChange={setTopicsOpen}
            onSelect={item => {
              setTopicsOpen(false)
              pickSuggestion(item.payload, topicDockGroups.flatMap(g => g.items.map(entry => entry.payload)))
            }}
            disabled={locked}
            resetKey={scopeKey + kind}
          />
        )}
        {hasMessages && keptDraft && controls.draft.trim() && (
          <p className="wc-draft-kept" role="status">{keptDraftNotice}</p>
        )}

        {(turns.length > 0 || hasChapters || workOnly) && <ChatComposer ref={form} controls={controls} send={ask} rightControls={!fan && switcher}
          people={world.characters} fanNames={fanNames} onFan={chooseFan}
          context={{ scope: scope.label, title: scope.title, options: scopes.map(item => ({ value: item.kind, label: item.label + ' · ' + item.title })),
            value: kind, onSelect: value => {
              const next = scopes.find(item => item.kind === value)
              if (next) setSelection({ key: scopeKey, kind: next.kind })
            } }}
          starters={menuTopics.map(({ category, icon, question }) => ({ label: category, icon, prompt: question }))}
          label={`关于《${work.title}》的问题`} compactPlaceholder="想聊点什么？" placeholder={hasMessages ? '接着聊点什么…' : workOnly ? '关于这部作品，你想聊什么？' : '想聊哪段剧情，或者哪个角色？'}>
          {hasMessages && suggestions.length > 0 && <button type="button" data-topic-dock-trigger className="wc-browse" aria-label={'挑个话题'} title={'挑个话题'} aria-expanded={topicsOpen} onClick={() => setTopicsOpen(open => !open)}><Icon name="book" size={15}/><span>挑个话题</span></button>}
          {!signedIn && !loading && !controls.loginHref && loginHref && <a href={loginHref}>登录保存对话</a>}
        </ChatComposer>}
        {!turns.length && !hasChapters && !workOnly && (
          <p role="status">这部作品的剧情问答暂未开放。 <a href={work.href}>查看作品</a> <a href="/works">浏览其他作品</a></p>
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
              <a className="wc-right-read-link" href={positionHref} title={contextLabel || '接着聊'}>
                接着聊 <Icon name="forward" size={12}/>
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
        {sheet === 'more' && <div className="wc-more-list">
          <button type="button" onClick={() => show('work')}>目录</button>
          <button type="button" onClick={() => show('clues')}>作品概览</button>
          {positionHref && <a href={positionHref}>接着聊</a>}
        </div>}

      </div>
    </dialog>
  </div></Layout></div>
}
