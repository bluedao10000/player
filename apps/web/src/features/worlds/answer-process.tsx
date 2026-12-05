import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ExplorationStage, ExplorationTurn } from '@anime/shared/exploration'
import './answer-process.css'

const stages: Record<ExplorationStage, { title: string; current: string; detail: string }> = {
  understand: { title: '理解问题', current: '正在理解问题…', detail: '确定你想了解的内容和这次可聊的剧情范围。' },
  gather: { title: '查阅资料', current: '正在查阅作品资料…', detail: '按当前作品版本和阅读范围寻找相关依据。' },
  compose: { title: '组织回答', current: '正在根据资料组织回答…', detail: '将相关资料整理成能回答原问题的内容。' },
  check: { title: '核对依据', current: '正在核对回答与出处…', detail: '将回答和出处对照，检查哪些细节有依据。' },
}

const lookupLabels = new Map(Object.entries({
  get_context: '剧情片段',
  resolve_entity: '角色与设定',
  get_relations: '角色关系',
  get_timeline: '剧情时间线',
  search_evidence: '相关片段',
  get_work_profile: '作品版本',
  get_character_profile: '角色资料',
  get_character_state: '角色当时掌握的信息',
  get_relationship: '角色关系',
  get_world_knowledge: '世界观与背景',
  get_story_timeline: '剧情时间线',
  get_story_events: '剧情事件',
  get_event_causes: '事件因果',
  get_character_decision: '角色选择与后果',
  get_narrative_links: '剧情线索与伏笔',
  get_style_profile: '作品的叙事与表达',
  search_web: '公开网页',
}))

/* 3x3 pixel chevron wavefront delays (ms), modeled on Beautiful UI LoadingState */
const CHEVRON_DELAYS = Array.from({ length: 9 }, (_, i) => {
  const r = Math.floor(i / 3)
  const c = i % 3
  return (c + Math.abs(r - 1)) * 90
})

function PixelLoaderGrid() {
  return (
    <span className="ap-pixel-grid" aria-hidden="true">
      {CHEVRON_DELAYS.map((delay, index) => (
        <span
          key={index}
          className="ap-pixel-cell"
          style={{ animationDelay: `${delay}ms` }}
        />
      ))}
    </span>
  )
}

function SparkleIcon() {
  return (
    <svg className="ap-sparkle" width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8z" />
    </svg>
  )
}

function ChevronIcon({ expanded }: { expanded: boolean }) {
  return (
    <svg
      className="ap-chevron"
      data-open={expanded ? 'true' : 'false'}
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 9l6 6 6-6" />
    </svg>
  )
}

function StepBadge({ active, web, failed }: { active: boolean; web: boolean; failed: boolean }) {
  if (active) {
    return <span className="ap-step-spinner" aria-hidden="true" />
  }
  if (web) {
    return (
      <span className="ap-step-globe" aria-hidden="true">
        <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
          <circle cx="12" cy="12" r="9" />
          <path d="M3.5 12h17M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
        </svg>
      </span>
    )
  }
  if (failed) {
    return (
      <svg className="ap-step-warn" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
        <path d="M18 6L6 18M6 6l12 12" />
      </svg>
    )
  }
  return (
    <svg className="ap-step-check" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20 6L9 17l-5-5" />
    </svg>
  )
}

function useThinkingTimer(running: boolean) {
  const startedRef = useRef<number | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const [settledSeconds, setSettledSeconds] = useState<number | null>(null)

  useEffect(() => {
    if (running) {
      if (startedRef.current === null) startedRef.current = performance.now()
      const timer = window.setInterval(() => {
        if (startedRef.current !== null) {
          setElapsed((performance.now() - startedRef.current) / 1000)
        }
      }, 100)
      return () => window.clearInterval(timer)
    }
    if (startedRef.current !== null) {
      const total = (performance.now() - startedRef.current) / 1000
      startedRef.current = null
      if (total >= 0.3) setSettledSeconds(total)
    }
  }, [running])

  return { elapsed, settledSeconds }
}

export function explorationProgressLabel(turn: ExplorationTurn) {
  const latest = turn.process?.at(-1)
  if ((latest?.kind === 'lookup' && latest.status === 'searching' && latest.name === 'search_web') ||
      (!latest && turn.research?.at(-1)?.status === 'searching')) {
    return '正在查找公开资料…'
  }
  if (latest?.kind === 'lookup' && latest.status === 'searching') {
    const label = lookupLabels.get(latest.name)
    return label ? `正在查阅${label}…` : '正在查阅作品资料…'
  }
  if (latest?.kind === 'stage' && Object.hasOwn(stages, latest.name)) return stages[latest.name].current
  if (latest?.kind === 'lookup') {
    const label = lookupLabels.get(latest.name)
    if (label) return `已查阅${label}，继续整理…`
  }
  if (turn.lastTool) return '已查阅资料，正在处理…'
  return '正在理解问题…'
}

type TraceStep = {
  key: number
  title: string
  detail: string
  web: boolean
  searching: boolean
  failed: boolean
}

export function AnswerProcess({ turn }: { turn: ExplorationTurn }) {
  const running = turn.status === 'running'
  const [manualExpanded, setManualExpanded] = useState<boolean | null>(null)
  const [autoExpanded, setAutoExpanded] = useState(running)
  const wasRunning = useRef(running)
  const traceRef = useRef<HTMLDivElement>(null)
  const [lineHeight, setLineHeight] = useState(0)
  const { elapsed, settledSeconds } = useThinkingTimer(running)

  useEffect(() => {
    if (running) {
      wasRunning.current = true
      setAutoExpanded(true)
      return
    }
    if (wasRunning.current) {
      wasRunning.current = false
      const settle = window.setTimeout(() => {
        setAutoExpanded(false)
      }, 460)
      return () => window.clearTimeout(settle)
    }
    setAutoExpanded(false)
  }, [running])

  const events: TraceStep[] = (turn.process ?? []).flatMap((event, index) => {
    if (event.kind === 'stage' && Object.hasOwn(stages, event.name)) {
      const { title, detail } = stages[event.name]
      return [{ key: index, title, detail, web: false, searching: false, failed: false }]
    }
    if (event.kind !== 'lookup') return []
    const label = lookupLabels.get(event.name)
    if (!label) return []
    const detail = event.status === 'searching' ? '正在查阅…'
      : event.status === 'failed' ? '查阅失败'
      : event.status === 'interrupted' ? '查阅已停止'
      : event.count ? `找到 ${event.count} 条可供核对的资料` : '当前范围内没有找到匹配资料'
    return [{
      key: index,
      title: '查阅' + label,
      detail,
      web: event.name === 'search_web',
      searching: event.status === 'searching',
      failed: event.status === 'failed' || event.status === 'interrupted',
    }]
  })

  const expanded = manualExpanded ?? autoExpanded
  const cited = turn.status === 'completed' ? turn.cards?.length ?? 0 : 0
  const webLinks = (turn.cards ?? [])
    .filter(card => card.kind === 'web' && card.href.startsWith('https://'))
    .slice(0, 4)

  useLayoutEffect(() => {
    if (traceRef.current) {
      setLineHeight(traceRef.current.offsetHeight)
    }
  }, [expanded, events.length, running, cited, turn.answerStatus, webLinks.length])

  if (!running && !events.length && !cited) return null

  const liveLabel = explorationProgressLabel(turn)
  const doneSummaryParts = ['思路与查证']
  if (events.length) doneSummaryParts.push(`${events.length} 步`)
  if (cited) doneSummaryParts.push(`${cited} 处依据`)
  if (settledSeconds !== null) doneSummaryParts.push(`${settledSeconds.toFixed(1)}s`)

  return (
    <div className="answer-process" data-running={running ? 'true' : 'false'}>
      <button
        type="button"
        className="ap-trigger"
        aria-expanded={expanded}
        onClick={() => setManualExpanded(current => !(current ?? autoExpanded))}
      >
        <span className="ap-icon" data-running={running ? 'true' : 'false'}>
          {running ? <PixelLoaderGrid /> : <SparkleIcon />}
        </span>

        <span role="status" className="ap-status">
          {running ? (
            <>
              <span className="ap-shimmer">{liveLabel}</span>
              <span className="ap-meta-tag">思路与查证</span>
              {elapsed >= 0.2 && <span className="ap-elapsed">{elapsed.toFixed(1)}s</span>}
            </>
          ) : (
            <span className="ap-done-label">{doneSummaryParts.join(' · ')}</span>
          )}
        </span>

        <ChevronIcon expanded={expanded} />
      </button>

      <div className="ap-collapse" data-open={expanded ? 'true' : 'false'}>
        <div className="ap-collapse-inner">
          <div className="ap-trace-wrap">
            <span
              aria-hidden="true"
              className="ap-rail"
              style={lineHeight ? { height: Math.max(0, lineHeight - 6), bottom: 'auto' } : undefined}
            />
            <div ref={traceRef} className="ap-trace">
              {events.length > 0 ? (
                <ol className="ap-steps">
                  {events.map((event, index) => {
                    const isActive = running && (event.searching || index === events.length - 1)
                    return (
                      <li
                        key={event.key}
                        className="ap-step"
                        data-active={isActive ? 'true' : 'false'}
                        style={{ animationDelay: `${Math.min(index, 6) * 70}ms` }}
                      >
                        <StepBadge active={isActive} web={event.web} failed={event.failed} />
                        <span className="ap-step-body">
                          <strong>{event.title}</strong>
                          <span className="ap-step-chip" data-kind={event.web ? 'web' : event.failed ? 'warn' : 'local'}>
                            {event.detail}
                          </span>
                        </span>
                      </li>
                    )
                  })}
                </ol>
              ) : running ? (
                <p className="ap-note">正在定位问题与阅读范围…</p>
              ) : null}

              {webLinks.length > 0 && (
                <div className="ap-web-list">
                  {webLinks.map((card, i) => {
                    let host = ''
                    try { host = new URL(card.href).hostname.replace(/^www\./, '') } catch { /* ignore */ }
                    return (
                      <a
                        key={card.id}
                        href={card.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="ap-web-row"
                        style={{ animationDelay: `${i * 75}ms` }}
                      >
                        <span className="ap-web-dot" data-tone={i % 3} aria-hidden="true">
                          <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
                            <circle cx="12" cy="12" r="9" />
                            <path d="M3.5 12h17M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
                          </svg>
                        </span>
                        <span className="ap-web-title">{card.title}</span>
                        {host && <span className="ap-web-host">{host}</span>}
                      </a>
                    )
                  })}
                </div>
              )}

              {cited > 0 && (
                <p className="ap-note ap-note-cited">回答引用了 {cited} 处依据。</p>
              )}
              {turn.answerStatus === 'gap' && events.length > 0 && (
                <p className="ap-note">现有资料不足以确认这次提问的细节。</p>
              )}
              {turn.answerStatus === 'limited' && (
                <p className="ap-note">部分细节在目前的资料或阅读范围内无法确认。</p>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
