import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { chapterLabel, worldScene, type WorldOverview, type ChapterCard, type SceneCard, type SceneDetail } from '@anime/shared/knowledge'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import { brandMark } from '../../lib/brand'
import { siteName } from '../../site'
import type { ExplorationPosition, ExplorationQuestion, ExplorationTurn } from '@anime/shared/exploration'
import { ReadingStatistics } from '../analytics/preferences'
import { Layout, SectionHeader } from '../post/design'
import { Icon } from '../post/icons'
import { ChatComposer, ChatProgress, questionLimit, type ComposerControls } from './chat-composer'
import { getStoryGuide, readableChapters, scopeOf } from './work-chat-data'
import { AnswerContent, CitedWebPages, LocalCitations, ResearchPanel } from './answer-research'
import { AnswerProcess } from './answer-process'
import { AnswerGallery } from './answer-gallery'
import { nextStoryQuestions } from './answer-materials'
import { GlideMenu } from './glide-menu'
import { StoryClues, WorkInfo } from './work-chat-panels'

const sheetLabels = { work: '目录与对话', research: '出处与依据', clues: '剧情线索', setting: '故事背景', topics: '挑个话题' }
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
  controls: ComposerControls
  send: (value: string, target?: ExplorationPosition) => void
  pending?: ExplorationQuestion
  retry: (turn: ExplorationTurn) => void
}

function isGapTurn(turn: ExplorationTurn) {
  if (turn.status !== 'completed') return false
  if (turn.answerStatus === 'gap') return true
  if (turn.cards && turn.cards.length > 0) return false
  return /还没讲到这一块|还没细说|暂时没法确认/.test(turn.answer)
}

function ShieldIcon({ unlocked }: { unlocked: boolean }) {
  return unlocked ? (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="11" width="18" height="11" rx="2" />
      <path d="M7 11V7a5 5 0 0 1 9.9-1" />
    </svg>
  ) : (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    </svg>
  )
}

function PanelIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="3" width="18" height="18" rx="3" />
      <path d="M15 3v18" />
    </svg>
  )
}

function SignalMeter({ bars, tone }: { bars: number; tone: 'amber' | 'green' }) {
  return (
    <span className="wc-rec-meter" data-tone={tone} aria-hidden="true">
      {[0, 1, 2].map(index => (
        <span key={index} className="wc-rec-bar" data-on={index < bars ? 'true' : 'false'} />
      ))}
    </span>
  )
}

function SpoilerActionCard({
  turnCanExpand,
  turnScopeName,
  fullScopeLabel,
  locked,
  hasTopics,
  onAccept,
  onEdit,
  onPickTopic,
}: {
  turnCanExpand: boolean
  turnScopeName: string
  fullScopeLabel: string
  locked: boolean
  hasTopics: boolean
  onAccept: () => void
  onEdit: () => void
  onPickTopic: () => void
}) {
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [accepted, setAccepted] = useState(false)

  function handleAccept() {
    if (locked) return
    setAccepted(true)
    setDrawerOpen(false)
    onAccept()
  }

  return (
    <div className="wc-gap-card" role="status" data-mode={turnCanExpand ? 'spoiler' : 'web'}>
      <div className="wc-rec-body">
        <div className="wc-rec-title">
          {turnCanExpand
            ? '要放开防剧透保护并重新回答吗？'
            : '要联网检索公开资料来补充回答吗？'}
        </div>
        <p className="wc-rec-copy">
          {turnCanExpand ? (
            <>
              防剧透保护已将这次回答停在
              <span className="wc-rec-entity">
                <span className="wc-rec-monogram" aria-hidden="true">防</span>
                <span>{turnScopeName}</span>
              </span>
              ，放开后可扩展至
              <span className="wc-rec-pill" data-tone="green">{fullScopeLabel}</span>
              并在需要时联网查证公开资料。
            </>
          ) : (
            <>
              本地章节里暂时没有直接写明这一处，可以按
              <span className="wc-rec-pill" data-tone="green">{fullScopeLabel} · 联网查证</span>
              重新检索公开百科，或换个问法继续聊。
            </>
          )}
        </p>
      </div>

      <div className="wc-rec-drawer" data-open={drawerOpen ? 'true' : 'false'}>
        <div className="wc-rec-drawer-inner">
          <div className="wc-rec-drawer-list">
            <p className="wc-rec-drawer-label">其他方式</p>
            <GlideMenu className="wc-rec-drawer-rows">
              <button
                type="button"
                data-menu-row
                className="wc-rec-option"
                disabled={locked}
                onClick={() => {
                  setDrawerOpen(false)
                  onEdit()
                }}
              >
                <SignalMeter bars={2} tone="amber" />
                <span className="wc-rec-option-main">换个问法</span>
                <span className="wc-rec-option-sub">修改当前问题再发</span>
              </button>
              {hasTopics && (
                <button
                  type="button"
                  data-menu-row
                  className="wc-rec-option"
                  onClick={() => {
                    setDrawerOpen(false)
                    onPickTopic()
                  }}
                >
                  <SignalMeter bars={3} tone="green" />
                  <span className="wc-rec-option-main">挑个话题</span>
                  <span className="wc-rec-option-sub">选一个推荐问题</span>
                </button>
              )}
            </GlideMenu>
          </div>
        </div>
      </div>

      <div className="wc-rec-footer">
        <span className="wc-rec-status">
          <SignalMeter bars={turnCanExpand ? 2 : 3} tone={turnCanExpand ? 'amber' : 'green'} />
          <span>{turnCanExpand ? '防剧透保护中' : '支持联网补充'}</span>
        </span>
        <span className="wc-rec-actions">
          <button
            type="button"
            className="wc-rec-secondary"
            aria-expanded={drawerOpen}
            onClick={() => setDrawerOpen(open => !open)}
          >
            其他方式
          </button>
          <button
            type="button"
            className="wc-rec-primary"
            data-accepted={accepted ? 'true' : 'false'}
            disabled={locked}
            onClick={handleAccept}
          >
            {accepted
              ? '已开始重答'
              : turnCanExpand
                ? '允许剧透重答'
                : '联网查证重答'}
          </button>
        </span>
      </div>
    </div>
  )
}

export function WorkChat({
  world, turns, navigation, onNewChat, activeSessionTitle, creative, sessionId, chapter, lockChapter, scene, contextLabel, positionHref, linkTo, loginHref, signedIn,
  loading, controls, send, pending, retry,
}: Props) {
  const { work } = world
  const guide = getStoryGuide(world)
  const primary = guide.opening.question
  const orderedChapters = readableChapters(world)
  const chapters = new Map(orderedChapters.map(item => [item.slug, item]))
  const latestChapter = orderedChapters.at(-1)
  const hasChapters = chapters.size > 0
  const workOnly = !hasChapters && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(work.work_id) &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(work.slug)
  const [offset, setOffset] = useState(0)
  const [stripOffset, setStripOffset] = useState(0)
  const [topicsOpen, setTopicsOpen] = useState(false)
  const [topicTab, setTopicTab] = useState(0)
  const [allowSpoilers, setAllowSpoilers] = useState(false)
  const [rightOpen, setRightOpen] = useState(true)
  const entryWrap = useRef<HTMLDivElement>(null)
  const shortcuts = Array.from(new Set([
    ...(primary ? [primary] : []),
    ...Array.from({ length: Math.max(0, ...guide.groups.map(group => group.questions.length)) }, (_, i) =>
      guide.groups.map(group => group.questions[i]).filter(Boolean)).flat(),
  ]))
  const scopedQuestions = scene ? [
    '这场戏里最值得注意的细节是什么？', '在场的角色各自是什么心思？', '前面发生了什么才引出这一幕？',
  ] : lockChapter ? ['这集最关键的转折点在哪里？', '这集里谁的表现最有反差？', '帮我顺一下这集的前因后果'] : undefined
  const scopedPosition = scene ? { chapter: scene.chapter_slug, scene: scene.slug }
    : lockChapter && chapter ? { chapter: chapter.slug, scene: '' } : undefined
  const topics = guide.groups.map(group => ({
    ...group, position: undefined, questions: scopedPosition ? group.questions : group.questions.filter(q => q !== primary),
  })).filter(group => group.questions.length)
  const topicGroups = scopedQuestions ? [
    { title: scene ? '本幕看点' : '本集看点', questions: scopedQuestions, position: scopedPosition },
    ...topics,
  ] : topics
  const flatQuickTopics = topicGroups.flatMap(group =>
    group.questions.map(q => ({
      question: q,
      target: group.position ?? guide.positions.get(q),
      groupTitle: group.title,
    })),
  )
  const quickStripItems = flatQuickTopics.length > 0
    ? Array.from({ length: Math.min(3, flatQuickTopics.length) }, (_, i) => flatQuickTopics[(stripOffset + i) % flatQuickTopics.length])
    : []
  const activeTopicGroup = topicGroups[Math.min(topicTab, Math.max(0, topicGroups.length - 1))]
  const suggestions = scopedQuestions ?? Array.from({ length: Math.min(3, shortcuts.length) }, (_, i) => shortcuts[(offset + i) % shortcuts.length])
  const optimistic = pending && !turns.some(turn => turn.id === pending.id) ? pending : undefined
  const hasMessages = Boolean(turns.length || optimistic)
  useEffect(() => {
    setOffset(0)
    setStripOffset(0)
    setTopicsOpen(false)
    setTopicTab(0)
  }, [sessionId])
  useEffect(() => {
    if (!topicsOpen) return
    function onPointerDown(event: PointerEvent) {
      if (entryWrap.current && !entryWrap.current.contains(event.target as Node)) setTopicsOpen(false)
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setTopicsOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [topicsOpen])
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
  const followsCurrentPosition = !chapter || (lastAnswer?.chapter === chapter.slug && lastAnswer.scene === (scene?.slug ?? ''))
  const followUps = followsCurrentPosition ? nextStoryQuestions(world, turns) : []
  const { error, setDraft } = controls
  const locked = controls.mode !== 'ready' || controls.busy
  const setting = world.reader_intro?.setting || world.world_setting
  const draftKey = 'folio.work-question.' + work.slug
  const fullScopeLabel = scopeOf(world, orderedChapters.length) || '全已收录范围'
  const currentScopeShort = scene
    ? scene.title
    : chapter
      ? chapterLabel(work, chapter) || chapter.title
      : fullScopeLabel
  const currentScopeFull = scene
    ? [chapter && chapterLabel(work, chapter), scene.title].filter(Boolean).join(' · ')
    : chapter
      ? [chapterLabel(work, chapter), chapter.title].filter(Boolean).join(' ')
      : fullScopeLabel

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
    if (!signedIn || loading) return
    try {
      const saved = sessionStorage.getItem(draftKey)
      if (saved) {
        setDraft(saved.slice(0, questionLimit))
        sessionStorage.removeItem(draftKey)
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
    const effectiveTarget: ExplorationPosition | undefined = target?.allowSpoilers || allowSpoilers
      ? {
          chapter: latestChapter?.slug ?? target?.chapter ?? chapter?.slug ?? '',
          scene: '',
          allowSpoilers: true,
        }
      : target
    if (!signedIn) {
      try { sessionStorage.setItem(draftKey, question) } catch { /* Login still works. */ }
      location.assign(loginHref(effectiveTarget))
      return
    }
    if (!hasMessages) openingTop.current = form.current?.getBoundingClientRect().top
    send(question, effectiveTarget)
  }

  function askWithSpoilers(question: string) {
    setAllowSpoilers(true)
    ask(question, {
      chapter: latestChapter?.slug ?? chapter?.slug ?? '',
      scene: '',
      allowSpoilers: true,
    })
  }

  function editQuestion(question: string) {
    setDraft(question)
    const textarea = form.current?.querySelector('textarea')
    textarea?.focus()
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
    openingCharacters={guide.opening.characterSlugs} overviewHref={overviewHref} linkTo={linkTo}/>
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
          <button
            type="button"
            className="wc-spoiler-toggle"
            data-spoilers={allowSpoilers ? 'true' : 'false'}
            aria-pressed={allowSpoilers}
            title={allowSpoilers
              ? `当前允许剧透（${fullScopeLabel}），点击恢复按当前章节进度防剧透`
              : `防剧透保护开启中（当前仅参考「${currentScopeFull}」及之前内容），点击切换为允许剧透`}
            onClick={() => setAllowSpoilers(value => !value)}
          >
            <ShieldIcon unlocked={allowSpoilers} />
            <span>{allowSpoilers ? `允许剧透 · ${fullScopeLabel}` : `防剧透 · ${currentScopeShort}`}</span>
          </button>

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
            const gap = isGapTurn(turn)
            const turnChapter = chapters.get(turn.chapter)
            const turnScopeName = turnChapter
              ? [chapterLabel(work, turnChapter), turnChapter.title].filter(Boolean).join(' ')
              : currentScopeFull
            const turnCanExpand = Boolean(latestChapter && (!allowSpoilers || Boolean(turn.scene) || turn.chapter !== latestChapter.slug))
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
              {turn.answer && (gap ? (
                <SpoilerActionCard
                  turnCanExpand={turnCanExpand}
                  turnScopeName={turnScopeName}
                  fullScopeLabel={fullScopeLabel}
                  locked={locked}
                  hasTopics={topicGroups.length > 0}
                  onAccept={() => askWithSpoilers(turn.question)}
                  onEdit={() => editQuestion(turn.question)}
                  onPickTopic={() => setTopicsOpen(true)}
                />
              ) : (
                <div className="wc-answer">
                  <AnswerContent turn={turn} linkTo={linkTo}/>
                  <AnswerGallery world={world} turn={turn} linkTo={linkTo}/>
                  <CitedWebPages turn={turn}/>
                  <LocalCitations turn={turn} linkTo={linkTo} onInspect={trigger => inspectTurn(turn, trigger)}/>
                  {followUps.length > 0 && turn.id === latestId && (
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
                            onClick={() => ask(q, { chapter: turn.chapter, scene: turn.scene })}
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
              ))}
              {(turn.status === 'failed' || turn.status === 'interrupted') && <p className="wc-retry">
                {turn.status === 'failed' ? '这次没能发出去' : '已停止'} <button disabled={locked} onClick={() => retry(turn)}>再问一次</button>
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

      <div className="wc-entry" ref={entryWrap}>
        {!hasMessages && <div className="wc-welcome">
          {scene?.image && <ResponsiveArtwork className="wc-scene-thumb" reference={scene.image} widths={[240,480]}
            sizes="112px" width={112} height={70} alt={scene.image_caption || scene.title}/>}
          {scene && <small>{[chapter && chapterLabel(work, chapter), scene.place].filter(Boolean).join(' · ')}</small>}
          <h2>{scene?.title || chapter?.title || guide.opening.title}</h2>
          <p>{scene ? '想聊哪位角色，或者哪一段细节？' : workOnly ? '角色、剧情或设定都可以直接聊。' : chapter?.intro || guide.opening.text}</p>
        </div>}

        {hasMessages && quickStripItems.length > 0 && (
          <div className="wc-topic-dock">
            {topicsOpen && activeTopicGroup && (
              <div className="wc-topic-popover" role="dialog" aria-label="挑个话题">
                <div className="wc-topic-pop-head">
                  <div className="wc-topic-tabs" role="tablist" aria-label="话题分类">
                    {topicGroups.map((group, idx) => (
                      <button
                        key={group.position ? 'current' : group.title}
                        type="button"
                        role="tab"
                        aria-selected={idx === Math.min(topicTab, topicGroups.length - 1)}
                        className="wc-topic-tab"
                        onClick={() => setTopicTab(idx)}
                      >
                        {group.title}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="wc-topic-close"
                    aria-label="收起话题"
                    onClick={() => setTopicsOpen(false)}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                      <path d="M18 6L6 18M6 6l12 12" />
                    </svg>
                  </button>
                </div>
                <GlideMenu className="wc-topic-pop-list">
                  {activeTopicGroup.questions.map((q, idx) => {
                    const target = activeTopicGroup.position ?? guide.positions.get(q)
                    const destination = chapter && target && target.chapter !== chapter.slug
                      ? chapters.get(target.chapter) : undefined
                    const label = destination && !q.includes(destination.title) ? destination.title + ' · ' + q : q
                    return (
                      <button
                        key={q}
                        type="button"
                        data-menu-row
                        className="wc-topic-pop-row"
                        disabled={locked}
                        style={{ animationDelay: `${idx * 45}ms` }}
                        onClick={() => {
                          setTopicsOpen(false)
                          ask(q, target)
                        }}
                      >
                        <Icon name={target?.scene ? 'compass' : target ? 'book' : 'spark'} size={14} />
                        <span>{label}</span>
                        <Icon name="forward" size={12} />
                      </button>
                    )
                  })}
                </GlideMenu>
              </div>
            )}

            <div className="wc-topic-strip" aria-label="猜你想聊">
              <div className="wc-topic-pills">
                {quickStripItems.map((item, idx) => (
                  <button
                    key={item.question}
                    type="button"
                    className="wc-topic-chip"
                    disabled={locked}
                    style={{ animationDelay: `${idx * 55}ms` }}
                    onClick={() => {
                      setTopicsOpen(false)
                      ask(item.question, item.target)
                    }}
                  >
                    <Icon name={item.target?.scene ? 'compass' : item.target ? 'book' : 'spark'} size={12} />
                    <span>{item.question}</span>
                  </button>
                ))}
              </div>
              <div className="wc-topic-strip-actions">
                {flatQuickTopics.length > 3 && (
                  <button
                    type="button"
                    className="wc-topic-util"
                    aria-label="换一批话题"
                    title="换一批话题"
                    onClick={() => setStripOffset(n => (n + 3) % flatQuickTopics.length)}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6" />
                    </svg>
                  </button>
                )}
                <button
                  type="button"
                  className="wc-topic-more"
                  aria-expanded={topicsOpen}
                  onClick={() => setTopicsOpen(open => !open)}
                >
                  <span>更多话题</span>
                  <svg
                    className="wc-bar-chev"
                    data-open={topicsOpen ? 'true' : 'false'}
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M6 15l6-6 6 6" />
                  </svg>
                </button>
              </div>
            </div>
          </div>
        )}

        {(primary || turns.length > 0 || hasChapters || workOnly) && <ChatComposer ref={form} controls={controls} send={ask}
          label={`关于《${work.title}》的问题`} placeholder={hasMessages ? '接着聊点什么…' : workOnly ? '关于这部作品，你想聊什么？' : '想聊哪段剧情，或者哪个角色？'}>
          {hasMessages && !!topicGroups.length && <button type="button" className="wc-browse" aria-expanded={topicsOpen} onClick={() => setTopicsOpen(open => !open)}><Icon name="book" size={15}/>挑个话题</button>}
          <small>{signedIn ? (allowSpoilers ? '已开启允许剧透，可聊全部已收录剧情。' : '默认防剧透，右上角可随时切换允许剧透。') : loading ? '' : '登录后就能保存对话，下次接着聊。'}</small>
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
                  onClick={() => ask(q, scopedPosition ?? guide.positions.get(q))}
                >
                  <Icon name={guide.positions.get(q)?.scene ? 'compass' : guide.positions.has(q) ? 'book' : 'spark'} size={15}/>
                  <span>{q}</span>
                </button>
              ))}
              {!scopedQuestions && shortcuts.length > 3 && (
                <button type="button" className="wc-shuffle" onClick={() => setOffset(n => (n + 3) % shortcuts.length)}>
                  换一组 <Icon name="forward" size={13}/>
                </button>
              )}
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

    <dialog ref={dialog} className={`wc-sheet${sheet === 'topics' ? ' wc-topic-sheet' : ''}`} aria-label={sheet ? sheetLabels[sheet] : undefined}
      onClose={() => { setSheet(null); if (sheet === 'research') returnToStory() }} onClick={e => { if (e.target === dialog.current) dialog.current.close() }}>
      <div className="wc-sheet-inner"><div className="wc-sheet-head"><b>{sheet && sheetLabels[sheet]}</b><button onClick={() => dialog.current?.close()}>关闭</button></div>
        {sheet === 'work' && <>{navigation}{info}</>}{sheet === 'clues' && clues}{sheet === 'research' && sources}
        {sheet === 'setting' && <p id="world-setting">{setting}</p>}
        {sheet === 'topics' && topicGroups.map(group => <section key={group.position ? "current" : group.title}><SectionHeader>{group.title}</SectionHeader>
          <div className="wc-questions">{group.questions.map(q => {
            const target = group.position ?? guide.positions.get(q)
            const destination = chapter && target && target.chapter !== chapter.slug
              ? chapters.get(target.chapter) : undefined
            const label = destination && !q.includes(destination.title) ? destination.title + ' · ' + q : q
            return <button type="button" key={q} disabled={locked} onClick={() => { dialog.current?.close(); ask(q, target) }}>
              {label}<Icon name="arrow" size={14}/>
            </button>
          })}</div>
        </section>)}
      </div>
    </dialog>
  </div></Layout></div>
}
