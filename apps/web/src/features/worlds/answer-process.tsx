import type { ExplorationStage, ExplorationTurn } from '@anime/shared/exploration'
import { ThinkingTrace, type TraceNote, type TraceStepItem, type TraceWebLink } from '../../components'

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

export function AnswerProcess({ turn }: { turn: ExplorationTurn }) {
  const running = turn.status === 'running'
  const rawSteps = (turn.process ?? []).flatMap((event, index) => {
    if (event.kind === 'stage' && Object.hasOwn(stages, event.name)) {
      const { title, detail } = stages[event.name]
      return [{ key: event.id ?? index, title, detail, web: false, searching: false, failed: false }]
    }
    if (event.kind !== 'lookup') return []
    const label = lookupLabels.get(event.name)
    if (!label) return []
    const detail = event.status === 'searching' ? '正在查阅…'
      : event.status === 'failed' ? '查阅失败'
      : event.status === 'interrupted' ? '查阅已停止'
      : event.count ? `找到 ${event.count} 条可供核对的资料` : '当前范围内没有找到匹配资料'
    return [{
      key: event.id ?? index,
      title: '查阅' + label,
      detail,
      web: event.name === 'search_web',
      searching: event.status === 'searching',
      failed: event.status === 'failed' || event.status === 'interrupted',
    }]
  })

  const cited = turn.status === 'completed' ? turn.cards?.length ?? 0 : 0
  if (!running && !rawSteps.length && !cited) return null

  const steps: TraceStepItem[] = rawSteps.map((event, index) => ({
    key: event.key,
    title: event.title,
    detail: event.detail,
    kind: event.web ? 'web' : event.failed ? 'warn' : 'local',
    active: running && (event.searching || index === rawSteps.length - 1),
    failed: event.failed,
  }))

  const webLinks: TraceWebLink[] = (turn.cards ?? [])
    .filter(card => card.kind === 'web' && card.href.startsWith('https://'))
    .slice(0, 4)
    .map(card => {
      let host: string | undefined
      try { host = new URL(card.href).hostname.replace(/^www\./, '') } catch { /* ignore */ }
      return { id: card.id, title: card.title, href: card.href, host }
    })

  const summaryParts = ['思路与查证']
  if (steps.length) summaryParts.push(`${steps.length} 步`)
  if (cited) summaryParts.push(`${cited} 处依据`)

  const notes: TraceNote[] = []
  if (cited > 0) notes.push({ key: 'cited', text: `回答引用了 ${cited} 处依据。`, tone: 'cited' })
  if (turn.answerStatus === 'gap' && steps.length > 0) {
    notes.push({ key: 'gap', text: '现有资料不足以确认这次提问的细节。' })
  }
  if (turn.answerStatus === 'limited') {
    notes.push({ key: 'limited', text: '部分细节在目前的资料或阅读范围内无法确认。' })
  }

  return (
    <ThinkingTrace
      className="answer-process"
      running={running}
      liveLabel={explorationProgressLabel(turn)}
      runningTag="思路与查证"
      summaryParts={summaryParts}
      steps={steps}
      webLinks={webLinks}
      notes={notes}
    />
  )
}
