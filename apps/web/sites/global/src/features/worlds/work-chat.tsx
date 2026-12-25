import { sceneCopy } from './scene-copy'
import { fieldAttributes, sourceValue, knowledgeView, narrowCoverage, pageCoverage, sameRelease } from '../translations/provenance'
import { matchesWorkScene } from './work-selection'
import { DisplayChapterLabel } from '../reader/chapter-label'
import { FieldText, SourceText, ReaderLink, useDisplayHref, LanguageSwitcher } from '../global/reader-view'
import { useReaderView, useMessages } from '../i18n/provider'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { chapterFormat } from '../i18n/reader-labels'
import { chapterLabel, chapterLabelDetails, worldScene, type WorldOverview, type ChapterCard, type SceneCard, type SceneDetail } from '@anime/global-shared/knowledge'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import { brandMark } from '../../lib/brand'
import { explorationPosition, explorationResponseLocale, type ExplorationPosition, type ExplorationQuestion, type ExplorationTurn } from '@anime/global-shared/exploration'
import { ReadingStatistics } from '../analytics/preferences'
import { Layout } from '../post/design'
import { Icon } from '../post/icons'
import { ChatComposer, ChatProgress, questionLimit, type ComposerControls } from './chat-composer'
import { CharacterAvatar } from './character-avatar'
import { chatCast, topicGroups, openingTopics, readableChapters, scopeOf, storyOpening, prefixMention, mentionedCharacters } from './work-chat-data'
import { AnswerContent, LocalCitations, OutcomeAction, ResearchPanel } from './answer-research'
import { AnswerProcess } from './answer-process'
import { AnswerGallery } from './answer-gallery'
import { GlideMenu, SegmentedControl, TopicDock } from '../../components'
import { EpisodeRoleplay, type RoleplayCatalog } from './episode-roleplay'
import { AnswerShare, shareExcerpt } from './answer-share'
import { CompanionChapterLabel, StoryClues, WorkInfo } from './work-chat-panels'

type Sheet = 'work' | 'research' | 'clues' | 'setting' | 'more'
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
  sessionPending?: boolean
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
  loading, topicsReady = true, controls, send, position, pending, retry, sessionPending,
}: Props) {
  const view = useReaderView()
  const { locale } = view
  const display = useDisplayHref()
  const { t: copy } = useMessages()
  const sheetLabels = { more: copy('workChat.more'), work: copy('chat.chaptersAndConversations'), research: copy('chat.sourcesAndEvidence'), clues: copy('chat.storyClues'), setting: copy('landing.setting') }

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
  const [rightOpen, setRightOpen] = useState(true)
  const scopeKey = JSON.stringify([work.slug, sessionId, initialKind, readerPosition.chapter, readerPosition.scene])
  const [selection, setSelection] = useState<{ key: string; kind: typeof initialKind }>()
  const availableScope = scopeOf(world, orderedChapters.length, locale)
  const chapterDisplay = chapter && chapterLabelDetails(work, chapter, chapterFormat(locale))
  const scopes = [
    ...(scene && chapter && scene.chapter_slug === chapter.slug ? [{ kind: 'scene' as const, label: copy('exploration.thisScene'), title: scene.title, owner: scene, field: 'title', generated: false }] : []),
    ...(chapter ? [{ kind: 'chapter' as const, label: copy('chat.thisEpisode'), title: chapterDisplay?.text || chapter.title, owner: chapter, field: chapterDisplay?.text ? 'label' : 'title', generated: chapterDisplay?.kind !== 'authored' }] : []),
    ...(!lockChapter || !chapter ? [{ kind: 'work' as const, label: copy('workChat.work'), title: availableScope || work.title, owner: work, field: 'title', generated: Boolean(availableScope) }] : []),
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
  const [durations, setDurations] = useState<Record<string, number>>({})
  const completedId = lastAnswer?.status === 'completed' ? lastAnswer.id : undefined
  const latestId = optimistic?.id ?? turns.at(-1)?.id
  const panelTurn = turns.find(turn => turn.id === selectedTurnId)
  const sourceTrigger = useRef<HTMLButtonElement | null>(null)
  const [detail, setDetail] = useState<SceneDetail>()
  const sceneSlug = scene?.slug
  useEffect(() => {
    setDetail(undefined)
    if (!sceneSlug) return
    let current = true
    const read = () => worldScene(work.slug, sceneSlug, knowledgeView(view))
    read().then(async result => {
      if (current && !sameRelease(world, result)) result = await read()
      if (current && sameRelease(world, result) && matchesWorkScene(work, chapter, scene, result)) setDetail(result)
    }).catch(() => { /* The scene title and its published link remain usable. */ })
    return () => { current = false }
  }, [work.slug, work.work_id, work.revision, chapter?.slug, sceneSlug, view, world._i18n?.release])
  const scenePage = detail && sameRelease(world, detail) && matchesWorkScene(work, chapter, scene, detail) ? detail : undefined
  const coverage = pageCoverage(sessionPending || scene || readerPosition.scene ? narrowCoverage(world, scenePage) : world)
  const followUps = lastAnswer?.status === 'completed' && !optimistic ? lastAnswer.followUps ?? [] : []
  const { error, setDraft } = controls
  const locked = controls.mode !== 'ready' || controls.busy
  const setting = world.reader_intro?.setting || world.world_setting
  const draftKey = 'folio.work-question.' + work.slug
  const locationLabel = kind === 'work' ? scopeOf(world, orderedChapters.length, locale) || copy('chat.discussThisWork')
    : chapter ? <CompanionChapterLabel work={work} chapter={chapter} />
    : scene?.title || copy('chat.discussThisWork')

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
    if (!signedIn) {
      try { sessionStorage.setItem(draftKey, question) } catch { /* Login still works. */ }
      location.assign(display(loginHref(effectiveTarget)))
      return
    }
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
  const [catalog, setCatalog] = useState<RoleplayCatalog>()
  const [fanChoice, setFanChoice] = useState<{ chapter: string; character?: string; paused?: boolean }>()
  const [fanDock, setFanDock] = useState<HTMLDivElement | null>(null)
  const fanAvailable = !sessionPending && catalog?.available && catalog.chapter === openingChapter?.slug
  useEffect(() => {
    if (fanAvailable && openingChapter && window.location.hash === '#episode-roleplay') {
      setFanChoice({ chapter: openingChapter.slug })
    }
  }, [fanAvailable, openingChapter?.slug])
  const fan = Boolean(fanAvailable && !fanChoice?.paused && fanChoice?.chapter === openingChapter?.slug)
  const roleplayName = (person: typeof world.characters[number]) =>
    catalog?.names.includes(person.name) ? person.name : sourceValue(person, 'name', person.name)
  const fanPeople = fanAvailable ? world.characters.filter(person => catalog.names.includes(roleplayName(person)) &&
    world.characters.filter(other => other.name === person.name || roleplayName(other) === roleplayName(person)).length === 1) : []
  const fanNames = fanPeople.map(person => person.name)
  const groups = topicGroups(world, kind, chapter, scene, { sceneCast: scenePage?.scene_cast, fanNames, editorialReady: topicsReady }, locale)
  const suggestions = hasChapters || workOnly || turns.length ? openingTopics(groups) : []
  const topicDockGroups = groups.map(group => ({
    id: group.id, title: group.label, hint: group.hint, items: group.items.map(({ question, person }) => ({
      id: question, label: question, payload: question,
      icon: person?.portrait ? <CharacterAvatar {...person} size={24}/> : <Icon name={group.icon} size={13}/>,
    })),
  }))
  const chooseFan = (character?: string) => {
    const person = fanPeople.find(person => person.name === character)
    if (fanAvailable && openingChapter && (!character || person)) setFanChoice({ chapter: openingChapter.slug, character: person && roleplayName(person) })
  }
  const modeCopy = sceneCopy[locale]
  const switcher = fanAvailable && <SegmentedControl ariaLabel={copy('workChat.mode')} className="wc-mode-switch"
    options={[{ value: 'read', label: modeCopy.ask }, { value: 'fan', label: modeCopy.actor }]} value={fan ? 'fan' : 'read'}
    onChange={value => value === 'fan' ? chooseFan(fanChoice?.chapter === openingChapter?.slug ? fanChoice?.character : undefined) : setFanChoice(current => current && { ...current, paused: true })}/>
  const chapterNames = mentionedCharacters(world, openingChapter?.intro ?? '')
  const cast = chatCast(world.characters, scenePage?.scene_cast ?? [], chapterNames.length ? chapterNames : opening.characterSlugs)
  const heading = scene?.title || chapter?.title || opening.title
  const episodeTag = openingChapter && chapterLabel(work, openingChapter, chapterFormat(locale))
  function mentionPerson(name: string) {
    flushSync(() => setDraft(prefixMention(controls.draft, name, world.characters).slice(0, questionLimit)))
    const input = form.current?.querySelector('textarea')
    input?.focus()
    input?.setSelectionRange(input.value.length, input.value.length)
  }
  const artwork = scene?.image || openingChapter?.image || work.hero_asset_key
  const clues = <StoryClues world={world} chapter={chapter ?? firstChapter} scene={scene} scenePage={scenePage}
    openingCharacters={opening.characterSlugs} overviewHref={overviewHref} linkTo={linkTo}/>
  const sources = panelTurn && <ResearchPanel key={panelTurn.id} turn={panelTurn} linkTo={linkTo}/>
  const historyTitle = activeSessionTitle || turns[0]?.question || optimistic?.question
  const tabTitle = historyTitle || copy('chat.newConversation')

  return <div className="work-chat-shell" data-has-messages={hasMessages || undefined} data-fan={fan || undefined} ref={shell}><Layout active="works" coverage={coverage}><div className="wc-layout" data-right-open={rightOpen ? 'true' : 'false'}>
    <div className="wc-left">
      <div className="wc-rail-top">
        <div className="wc-rail-brand">
          <ReaderLink className="wc-rail-logo" href="/">
            <img src={brandMark} width="24" height="24" alt="" />
            <b>{copy('brand.name')}</b>
          </ReaderLink>
          <ReaderLink className="wc-rail-me" href="/me" aria-label={copy('page.me.title')} title={copy('page.me.title')}>
            <Icon name="user" size={16} />
          </ReaderLink>
        </div>
        <nav className="wc-rail-links" aria-label={copy('chat.siteNavigation')}>
          <ReaderLink href="/"><Icon name="compass" size={14}/><span>{copy('chat.discover')}</span></ReaderLink>
          <ReaderLink href="/works" aria-current="page"><Icon name="map" size={14}/><span>{copy('nav.works')}</span></ReaderLink>
          <ReaderLink href="/characters"><Icon name="people" size={14}/><span>{copy('nav.characters')}</span></ReaderLink>
          <ReaderLink href="/stories"><Icon name="book" size={14}/><span>{copy('nav.stories')}</span></ReaderLink>
        </nav>
        <LanguageSwitcher />
      </div>
      {navigation}
      <aside className="wc-side" aria-label={copy('page.works.title')}>{info}</aside>
      {import.meta.env.VITE_FOLIO_ANALYTICS === '1' && (
        <div className="wc-rail-foot">
          <ReadingStatistics />
        </div>
      )}
    </div>

    <section className={hasMessages ? "wc-center" : "wc-center wc-empty"} aria-label={copy('chat.storiesInThisWork')}>
      <div className="wc-center-bar">
        <div className="wc-mobile-bar">
          <ReaderLink href={work.href} aria-label={copy('workChat.back')}><Icon name="left" size={18}/></ReaderLink>
          <button type="button" className="wc-mobile-title" aria-haspopup="dialog" onClick={() => show('work')}>
            <small><FieldText owner={work} field="title">{work.title}</FieldText></small><strong>{historyTitle ? <SourceText lang="">{historyTitle}</SourceText> : tabTitle}</strong>
          </button>
          {onNewChat && <button type="button" aria-label={copy('chat.newConversation')} disabled={locked} onClick={() => { setFanChoice(undefined); onNewChat() }}>＋</button>}
          <LanguageSwitcher />
          <button type="button" aria-label={copy('workChat.more')} aria-haspopup="dialog" onClick={() => show('more')}>⋯</button>
        </div>
        <div className="wc-center-tabs">
          <span className="wc-tab" title={locale === 'zh' ? tabTitle : undefined}>
            <span>{historyTitle ? <SourceText lang="">{historyTitle}</SourceText> : <FieldText owner={work} field="title">{work.title}</FieldText>}</span>
          </span>
          {onNewChat && (
            <button type="button" className="wc-tab-add" aria-label={copy('chat.newConversation')} title={copy('chat.newConversation')} disabled={locked} onClick={() => { setFanChoice(undefined); onNewChat() }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 5v14M5 12h14" />
              </svg>
            </button>
          )}
          <span className="wc-tools">
            {(['work', 'clues'] as const).map((name, i) => (
              <button key={name} type="button" aria-haspopup="dialog" onClick={() => show(name)}>
                <Icon name={i ? 'compass' : 'book'} size={14}/>
                {i ? copy('chat.overview') : copy('chat.directory')}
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
              aria-label={copy('chat.expandWorkOverviewSidebar')}
              title={copy('chat.expandWorkOverview')}
              onClick={() => setRightOpen(true)}
            >
              <PanelIcon />
            </button>
          )}
        </div>
      </div>

      {hasMessages && <div className="wc-thread" ref={thread} tabIndex={0} aria-label={copy('chat.storyConversationHistory')} role="region">
        <div role="log" aria-label={copy('chat.conversationHistory')}>
          {turns.map(turn => {
            return <article className="wc-turn" key={turn.id}>
              <p className="wc-user" aria-label={copy('chat.yourQuestion')}><SourceText lang="">{turn.question}</SourceText></p>
              <AnswerProcess turn={turn} onSettled={seconds => setDurations(previous =>
                previous[turn.id] === seconds ? previous : { ...previous, [turn.id]: seconds })}/>
              {!turn.answer && (Boolean(turn.research?.length || turn.cards?.length) || turn.artifact) && (
                <button className="wc-open-research" type="button"
                  aria-label={locale === 'zh' ? copy('chat.viewSourcesFor') + turn.question : copy('chat.viewSources')} onClick={event => inspectTurn(turn, event.currentTarget)}>
                  <Icon name="compass" size={14}/>{turn.cards?.length ? copy('chat.viewSourcesTrailing') + turn.cards.length : copy('chat.viewSources')}
                  <Icon name="forward" size={11}/>
                </button>
              )}
              {turn.answer && (
                <div className="wc-answer">
                  <AnswerContent chapters={orderedChapters} scenes={world.scenes} turn={turn} linkTo={linkTo} people={world.characters} fanNames={fanNames} onFan={chooseFan}/>
                  {!turn.streamVersion && !turn.outcome && turn.media === undefined && <AnswerGallery world={world} turn={turn} linkTo={linkTo}/>}
                  {turn.status !== 'running' &&
                    <LocalCitations chapters={orderedChapters} scenes={world.scenes} turn={turn} linkTo={linkTo} seconds={durations[turn.id]}
                      share={<AnswerShare work={work.title} chapter={chapterLabel(work, orderedChapters.find(item => item.slug === turn.chapter) ?? { label: '' }, chapterFormat(locale))}
                        title={tabTitle} excerpt={shareExcerpt(turn.answer)} sources={turn.cards?.length ?? 0}/>} regenerate={locked ? undefined : () => retry(turn)} onInspect={trigger => inspectTurn(turn, trigger)}/>}
                  {followUps.length > 0 && turn.id === lastAnswer?.id && (
                    <nav className="wc-follow" aria-label={copy('chat.keepChatting')}>
                      <small>{copy('chat.keepChatting')}</small>
                      <GlideMenu className="wc-follow-list">
                        {followUps.map((q, index) => (
                          <button
                            type="button"
                            key={q}
                            data-menu-row
                            disabled={locked}
                            style={{ animationDelay: `${index * 80}ms` }}
                            onClick={() => ask(q)}
                          >
                            <svg className="wc-follow-return" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <path d="M9 10l-5 5 5 5" />
                              <path d="M20 4v7a4 4 0 0 1-4 4H4" />
                            </svg>
                            <span lang={explorationResponseLocale(turn.response_locale) ?? 'zh-CN'}>{q}</span>
                          </button>
                        ))}
                      </GlideMenu>
                    </nav>
                  )}
                </div>
              )}
              <OutcomeAction turn={turn} locked={locked} onRetry={() => retry(turn)}/>
              {turn.status === 'interrupted' && <p className="wc-retry">{copy('chat.stopped')}{' '}<button type="button" disabled={locked} onClick={() => retry(turn)}>{copy('chat.askAgain')}</button>
              </p>}
            </article>
          })}
          {optimistic && <article key={optimistic.id} className="wc-turn">
            <p className="wc-user" aria-label={copy('chat.yourQuestion')}><SourceText lang="">{optimistic.question}</SourceText></p>
            {!error && <ChatProgress>{copy('chat.sending')}</ChatProgress>}
          </article>}
        </div>
        {creative}
      </div>}

      {!hasMessages && <div className="wc-opening">
        <div className="wc-welcome">
          {artwork ? <ResponsiveArtwork className="wc-scene-thumb" reference={artwork}
            sizes="(max-width: 940px) min(94vw, 740px), min(62vw, 740px)" width={740} height={240} {...fieldAttributes(scene?.image ? scene : openingChapter?.image ? openingChapter : work,
              (scene?.image ? scene.image_caption : openingChapter?.image && openingChapter.image_caption) ? 'image_caption' : 'title', view.localized && locale)} alt={scene?.image ? scene.image_caption || scene.title : openingChapter?.image ? openingChapter.image_caption || openingChapter.title : work.title}/> : <span className="wc-scene-thumb wc-placeholder" aria-hidden="true"/>}
          <div className="wc-welcome-copy">
            <div className="wc-meta">
              {openingChapter && episodeTag && !heading.includes(episodeTag) && !/(?:第\s*[\d一二三四五六七八九十百]+\s*[集話话]|episode\s*\d+|제?\s*\d+\s*화)/iu.test(heading) && <span><DisplayChapterLabel work={work} chapter={openingChapter}/></span>}
              {scene?.place && <span><FieldText owner={scene} field="place">{scene.place}</FieldText></span>}
              {availableScope && <span className="wc-range">{availableScope}</span>}
            </div>
            <h2><FieldText owner={scene?.title ? scene : chapter?.title ? chapter : work} field="title">{heading}</FieldText></h2>
            <p>{scene ? copy('chat.whichCharacterOrStoryDetailWouldYouLikeTo') : workOnly ? copy('chat.askAboutCharactersPlotOrTheSetting') : <FieldText owner={chapter?.intro ? chapter : world.reader_intro?.premise ? world.reader_intro : work} field={chapter?.intro ? "intro" : world.reader_intro?.premise ? "premise" : "intro"}>{chapter?.intro || opening.text}</FieldText>}</p>
          </div>
        </div>

        {cast.length > 0 && (hasChapters || workOnly) && <section className="wc-cast-start"><h3>{copy('workChat.cast')}</h3>
          <div>{cast.map(person => <button type="button" key={person.slug} title={person.name} aria-label={'@' + person.name} {...fieldAttributes(person, 'name', view.localized && locale)}
            onClick={() => { mentionPerson(person.name); if (fanNames.includes(person.name)) chooseFan(person.name) }}>
            <CharacterAvatar {...person}/><span className="wc-cast-name"><FieldText owner={person} field="name">{person.name.split(/[（(]/u)[0].trim() || person.name}</FieldText></span></button>)}</div>
        </section>}
        {suggestions.length > 0 && <nav className="wc-shortcuts" aria-label={copy('chat.suggestedQuestions')}>
          <h3>{copy('workChat.start')}</h3>
          <div className="wc-starter-grid">
            {suggestions.map(({ category, icon, question }) => <button type="button" key={question} disabled={locked} onClick={() => ask(question)}>
              <small><Icon name={icon} size={14}/>{category}</small>
              <span>{question}</span>
            </button>)}
          </div>
        </nav>}
      </div>}

      {openingChapter && <div className="wc-fan-thread" hidden={!fan}>
        <EpisodeRoleplay title={work.title} locale={locale} loginPath={display('/login')} work={work.slug} chapter={openingChapter.slug} placement={{
          world, people: world.characters, chapter: openingChapter.slug, switcher, dock: fan ? fanDock : null, character: fanChoice?.character, displayName: name => fanPeople.find(person => roleplayName(person) === name)?.name ?? name, onCatalog: setCatalog,
        }}/>
      </div>}
      <div className="wc-entry">
        <div className="wc-fan-dock" hidden={!fan}><div ref={setFanDock}/>{fan && switcher}</div>
        {hasMessages && showBottom && <button type="button" className="wc-to-bottom" aria-label={copy('workChat.bottom')} onClick={() => {
          if (thread.current) thread.current.scrollTop = thread.current.scrollHeight
          followEnd.current = true
          setShowBottom(false)
          thread.current?.focus({ preventScroll: true })
        }}>↓</button>}
        {hasMessages && suggestions.length > 0 && (
          <TopicDock
            showStrip={followUps.length === 0}
            groups={topicDockGroups}
            open={topicsOpen}
            onOpenChange={setTopicsOpen}
            onSelect={item => ask(item.payload)}
            disabled={locked}
            resetKey={scopeKey + kind}
          />
        )}

        {(turns.length > 0 || hasChapters || workOnly) && <ChatComposer ref={form} controls={controls} send={ask} rightControls={!fan && switcher}
          people={world.characters} fanNames={fanNames} onFan={chooseFan}
          context={{ scope: scope.label, title: { text: scope.title, owner: scope.owner, field: scope.field, generated: scope.generated },
            options: scopes.map(item => ({ value: item.kind, label: item.label + ' · ' + item.title,
              attributes: item.generated ? undefined : fieldAttributes(item.owner, item.field, view.localized && locale) })),
            value: kind, onSelect: value => {
              const next = scopes.find(item => item.kind === value)
              if (next) setSelection({ key: scopeKey, kind: next.kind })
            } }}
          starters={suggestions.map(({ category, icon, question }) => ({ label: category, icon, prompt: question }))}
          label={copy('chat.composerLabel')} compactPlaceholder={copy('workChat.compactPlaceholder')} placeholder={hasMessages ? copy('chat.whatWouldYouLikeToDiscussNext') : workOnly ? copy('chat.whatWouldYouLikeToDiscussAboutThisWork') : copy('chat.whichPartOfTheStoryOrCharacterWouldYou')}>
          {hasMessages && suggestions.length > 0 && <button type="button" data-topic-dock-trigger className="wc-browse" aria-label={copy('chat.pickATopic')} title={copy('chat.pickATopic')} aria-expanded={topicsOpen} onClick={() => setTopicsOpen(open => !open)}><Icon name="book" size={15}/><span>{copy('chat.pickATopic')}</span></button>}
          {!signedIn && !loading && <small>{copy('chat.signInToSaveThisConversationAndContinueNext')}</small>}
        </ChatComposer>}
      </div>
    </section>

    {rightOpen && (
      <aside className="wc-side wc-right" ref={researchPane} tabIndex={-1} aria-label={panelTurn ? sheetLabels.research : sheetLabels.clues}
        onKeyDown={event => { if (event.key === 'Escape' && panelTurn) returnToStory() }}>
        <div className="wc-right-head">
          <strong>{panelTurn ? copy('chat.sourcesAndEvidence') : copy('chat.overview')}</strong>
          <div className="wc-right-head-actions">
            {positionHref && !panelTurn && (
              <ReaderLink className="wc-right-read-link" href={positionHref} title={(locale === 'zh' && contextLabel) || copy('chat.keepReading')}>{copy('chat.keepReading')}{' '}<Icon name="forward" size={12}/>
              </ReaderLink>
            )}
            <button
              type="button"
              className="wc-pane-toggle"
              aria-label={copy('chat.collapseRightSidebar')}
              title={copy('chat.collapseRightSidebar')}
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
            <Icon name="left" size={14}/>{copy('chat.backToWorkOverview2')}</button>{sources}</> : clues}
        </div>
      </aside>
    )}

    <dialog ref={dialog} className={`wc-sheet`} aria-label={sheet ? sheetLabels[sheet] : undefined}
      onClose={() => { setSheet(null); if (sheet === 'research') returnToStory() }} onClick={e => { if (e.target === dialog.current) dialog.current.close() }}>
      <div className="wc-sheet-inner"><div className="wc-sheet-head"><b>{sheet && sheetLabels[sheet]}</b><button onClick={() => dialog.current?.close()}>{copy('chat.close')}</button></div>
        {sheet === 'work' && <>{navigation}{info}</>}{sheet === 'clues' && clues}{sheet === 'research' && sources}
        {sheet === 'more' && <div className="wc-more-list">
          <button type="button" onClick={() => show('work')}>{copy('chat.directory')}</button>
          <button type="button" onClick={() => show('clues')}>{copy('chat.overview')}</button>
          {positionHref && <ReaderLink href={positionHref}>{copy('chat.keepReading')}</ReaderLink>}
        </div>}
        {sheet === 'setting' && <p id="world-setting"><FieldText owner={world.reader_intro?.setting ? world.reader_intro : world} field={world.reader_intro?.setting ? "setting" : "world_setting"}>{setting}</FieldText></p>}

      </div>
    </dialog>
  </div></Layout></div>
}
