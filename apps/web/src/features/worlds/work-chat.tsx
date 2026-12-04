import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { chapterLabel, worldScene, type WorldOverview, type ChapterCard, type SceneCard, type SceneDetail } from '@anime/shared/knowledge'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import type { ExplorationPosition, ExplorationQuestion, ExplorationTurn } from '@anime/shared/exploration'
import { Layout, SectionHeader } from '../post/design'
import { Icon } from '../post/icons'
import { ChatComposer, ChatProgress, questionLimit, type ComposerControls } from './chat-composer'
import { getStoryGuide, readableChapters, scopeOf } from './work-chat-data'
import { AnswerContent, CitedWebPages, LocalCitations, ResearchPanel, searchProgress } from './answer-research'
import { AnswerGallery } from './answer-gallery'
import { nextStoryQuestions } from './answer-materials'
import { StoryClues, WorkInfo } from './work-chat-panels'

const sheetLabels = { work: '看作品', research: '看出处', clues: '剧情线索', setting: '故事背景', topics: '挑个话题' }
type Sheet = keyof typeof sheetLabels
type Props = {
  world: WorldOverview
  turns: ExplorationTurn[]
  creative?: ReactNode
  navigation: ReactNode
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

const toolProgress: Record<string, string> = {
  resolve_entity: '翻完了角色和设定',
  get_context: '翻完了剧情原文',
  get_relations: '理清了角色关系',
  get_timeline: '对上了时间线',
  search_evidence: '找到了对应片段',
}

export function WorkChat({
  world, turns, navigation, creative, sessionId, chapter, lockChapter, scene, contextLabel, positionHref, linkTo, loginHref, signedIn,
  loading, controls, send, pending, retry,
}: Props) {
  const { work } = world
  const guide = getStoryGuide(world)
  const primary = guide.opening.question
  const chapters = new Map(readableChapters(world).map(item => [item.slug, item]))
  const hasChapters = chapters.size > 0
  const workOnly = !hasChapters && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(work.work_id) &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(work.slug)
  const [offset, setOffset] = useState(0)
  const shortcuts = Array.from(new Set([
    ...(primary ? [primary] : []),
    ...Array.from({ length: Math.max(0, ...guide.groups.map(group => group.questions.length)) }, (_, i) =>
      guide.groups.map(group => group.questions[i]).filter(Boolean)).flat(),
  ]))
  const scopedQuestions = scene ? [
    '这场戏讲了什么？', '这场戏里有谁？', '他们怎么会到这里来？',
  ] : lockChapter ? ['开头讲的是哪件事？', '这段主要讲谁？', '这几件事，哪件先发生？'] : undefined
  const scopedPosition = scene ? { chapter: scene.chapter_slug, scene: scene.slug }
    : lockChapter && chapter ? { chapter: chapter.slug, scene: '' } : undefined
  const topics = guide.groups.map(group => ({
    ...group, position: undefined, questions: scopedPosition ? group.questions : group.questions.filter(q => q !== primary),
  })).filter(group => group.questions.length)
  const topicGroups = scopedQuestions ? [
    { title: scene?.title ?? chapter?.title ?? '当前章节', questions: scopedQuestions, position: scopedPosition },
    ...topics,
  ] : topics
  const suggestions = scopedQuestions ?? Array.from({ length: Math.min(3, shortcuts.length) }, (_, i) => shortcuts[(offset + i) % shortcuts.length])
  const optimistic = pending && !turns.some(turn => turn.id === pending.id) ? pending : undefined
  const hasMessages = Boolean(turns.length || optimistic)
  useEffect(() => { setOffset(0) }, [sessionId])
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
    if (!signedIn) {
      try { sessionStorage.setItem(draftKey, question) } catch { /* Login still works. */ }
      location.assign(loginHref(target))
      return
    }
    if (!hasMessages) openingTop.current = form.current?.getBoundingClientRect().top
    send(question, target)
  }
  function toStory() {
    dialog.current?.close()
    form.current?.querySelector('textarea')?.focus()
  }
  const info = <WorkInfo world={world} toStory={toStory} linkTo={linkTo} />
  const firstChapter = world.storylines.flatMap(line => line.chapters)[0]
  const clues = <StoryClues world={world} chapter={chapter ?? firstChapter} scene={scene} scenePage={scenePage}
    openingCharacters={guide.opening.characterSlugs} linkTo={linkTo}/>
  const sources = panelTurn && <ResearchPanel key={panelTurn.id} turn={panelTurn} linkTo={linkTo}/>
  const overviewHref = chapter ? work.href + '?' + new URLSearchParams({
    chapter: chapter.slug, ...(scene && { scene: scene.slug }),
  }) + '#current-scene' : work.href
  return <div className="work-chat-shell" ref={shell}><Layout active="works"><div className="wc-layout">
    <div className="wc-left"><aside className="wc-side" aria-label="作品导航">{info}</aside>{navigation}</div>
    <section className={hasMessages ? "wc-center" : "wc-center wc-empty"} aria-label="作品故事">
      <header className="wc-head"><div><h1>{work.title}</h1><small>{work.edition_label}</small></div>
        <span className="wc-scope">{scopeOf(world) || '聊这部'}</span>
        <nav className="wc-actions" aria-label="作品与线索">
          <a className="wc-overview-link" href={overviewHref}><Icon name="left" size={13}/>作品概览</a>
          <span className="wc-tools">{(['work', 'clues'] as const).map((name, i) =>
            <button key={name} type="button" aria-haspopup="dialog" onClick={() => show(name)}><Icon name={i ? 'compass' : 'book'} size={14}/>{sheetLabels[name]}</button>)}</span>
          {positionHref && <a href={positionHref}>{contextLabel || '接着读'}</a>}
        </nav>
      </header>
      {hasMessages && <div className="wc-thread" ref={thread} tabIndex={0} aria-label="故事对话记录" role="region">
        <div role="log" aria-label="对话记录">
          {turns.map(turn => <article className="wc-turn" key={turn.id}>
            <p className="wc-user" aria-label="你的问题">{turn.question}</p>
            {(Boolean(turn.research?.length || turn.cards?.length) || turn.artifact) && <button className="wc-open-research" type="button"
              aria-label={'看这次的出处：' + turn.question} onClick={event => inspectTurn(turn, event.currentTarget)}>
              <Icon name="compass" size={15}/>{turn.cards?.length ? '看出处 · ' + turn.cards.length : '查看查阅记录'}
              <Icon name="right" size={12}/>
            </button>}
            {turn.answer && <div className="wc-answer">
              <AnswerContent turn={turn} linkTo={linkTo}/>
              <AnswerGallery world={world} turn={turn} linkTo={linkTo}/>
              <CitedWebPages turn={turn}/>
              <LocalCitations turn={turn} linkTo={linkTo}/>
              {followUps.length > 0 && turn.id === latestId && <nav className="wc-follow" aria-label="顺着聊">
                <small>顺着聊</small>
                {followUps.map(q => <button type="button" key={q} disabled={locked}
                  onClick={() => send(q, { chapter: turn.chapter, scene: turn.scene })}>
                  {q}<Icon name="forward" size={14}/>
                </button>)}
              </nav>}
            </div>}
            {turn.status === 'running' && <ChatProgress>
              {searchProgress(turn) || toolProgress[turn.lastTool ?? ''] || '正在翻剧情…'}</ChatProgress>}
            {(turn.status === 'failed' || turn.status === 'interrupted') && <p className="wc-retry">
              {turn.status === 'failed' ? '刚才卡了一下' : '已停止'} <button disabled={locked} onClick={() => retry(turn)}>再问一次</button>
            </p>}
          </article>)}
          {optimistic && <article key={optimistic.id} className="wc-turn">
            <p className="wc-user" aria-label="你的问题">{optimistic.question}</p>
            {!error && <ChatProgress>正在发送…</ChatProgress>}
          </article>}
        </div>
        {creative}
      </div>}
      <div className="wc-entry">
        {!hasMessages && <div className="wc-welcome">
          {scene?.image && <ResponsiveArtwork className="wc-scene-thumb" reference={scene.image} widths={[240,480]}
            sizes="112px" width={112} height={70} alt={scene.image_caption || scene.title}/>}
          {scene && <small>{[chapter && chapterLabel(work, chapter), scene.place].filter(Boolean).join(' · ')}</small>}
          <h2>{scene?.title || chapter?.title || guide.opening.title}</h2>
          <p>{scene ? '想聊谁？也可以问一个没看懂的动作。' : workOnly ? '可以问角色，也可以问故事背景。找不到出处时会再上网查。' : chapter?.intro || guide.opening.text}</p>
        </div>}
        {(primary || turns.length > 0 || hasChapters || workOnly) && <ChatComposer ref={form} controls={controls} send={ask}
          label={`关于《${work.title}》的问题`} placeholder={hasMessages ? '接着聊点什么…' : workOnly ? '关于这部作品，你想知道什么？' : '想聊哪段剧情，或者哪个角色？'}>
          {hasMessages && !!topicGroups.length && <button type="button" className="wc-browse" aria-haspopup="dialog" onClick={() => show('topics')}><Icon name="book" size={15}/>挑个话题</button>}
          <small>{signedIn ? '也可以按时间线聊。' : loading ? '' : '登录开聊，下次还能接着聊。'}</small>
        </ChatComposer>}
        {!hasMessages && suggestions.length > 0 && <nav className="wc-shortcuts" aria-label="快捷提问">
          {suggestions.map(q => <button type="button" key={q} disabled={locked} onClick={() => ask(q, scopedPosition ?? guide.positions.get(q))}>
            <Icon name={guide.positions.get(q)?.scene ? 'compass' : guide.positions.has(q) ? 'book' : 'spark'} size={16}/><span>{q}</span>
          </button>)}
          {!scopedQuestions && shortcuts.length > 3 && <button type="button" className="wc-shuffle" onClick={() =>
            setOffset(n => (n + 3) % shortcuts.length)}>换一组 <Icon name="forward" size={13}/></button>}
        </nav>}
      </div>
    </section>
    <aside className="wc-side wc-right" ref={researchPane} tabIndex={-1} aria-label={panelTurn ? sheetLabels.research : sheetLabels.clues}
      onKeyDown={event => { if (event.key === 'Escape' && panelTurn) returnToStory() }}>
      {panelTurn ? <><button type="button" className="wc-back-context" onClick={returnToStory}>
        <Icon name="left" size={14}/>回到剧情线索</button>{sources}</> : clues}
    </aside>
    <dialog ref={dialog} className={`wc-sheet${sheet === 'topics' ? ' wc-topic-sheet' : ''}`} aria-label={sheet ? sheetLabels[sheet] : undefined}
      onClose={() => { setSheet(null); if (sheet === 'research') returnToStory() }} onClick={e => { if (e.target === dialog.current) dialog.current.close() }}>
      <div className="wc-sheet-inner"><div className="wc-sheet-head"><b>{sheet && sheetLabels[sheet]}</b><button onClick={() => dialog.current?.close()}>关闭</button></div>
        {sheet === 'work' && info}{sheet === 'clues' && clues}{sheet === 'research' && sources}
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
