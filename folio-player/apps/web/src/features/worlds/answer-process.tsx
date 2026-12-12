import type { ExplorationTurn } from '@anime/shared/exploration'

import { ThinkingTrace, type TraceStepItem } from '../../components'
import { searchState } from './answer-research'
import { productionTopics } from './work-chat-data'

export function explorationProgressLabel(turn: ExplorationTurn) {
  if (turn.status !== 'running' || turn.answer.trim()) return undefined
  const search = turn.research?.at(-1)
  if (search?.status === 'searching') return productionTopics.test(search.query) ? '正在去扒幕后花絮…' : '正在找资料…'
  return '正在翻小本本对这段剧情…'
}

export function traceSteps(turn: ExplorationTurn) {
  const steps: TraceStepItem[] = []
  const local = turn.cards?.filter(card => card.kind !== 'web') ?? []
  if (local.length) steps.push({ key: 'local', title: '读取作品资料', detail: local.length + ' 处本地出处', kind: 'local' })
  for (const [index, search] of (turn.research ?? []).entries()) {
    const failed = search.status === 'failed' || search.status === 'interrupted'
    steps.push({ key: 'search-' + (search.id ?? index), title: search.query ? '联网搜索 · ' + search.query : '联网搜索',
      detail: searchState(search, turn), kind: failed ? 'warn' : 'web', failed,
      active: turn.status === 'running' && search.status === 'searching' })
  }
  if (turn.artifact) steps.push({ key: 'artifact', title: '整理成卡片', detail: turn.artifact.title, kind: 'local' })
  return steps
}

export function AnswerProcess({ turn, onSettled }: { turn: ExplorationTurn; onSettled?: (seconds: number) => void }) {
  const steps = traceSteps(turn)
  const citations = turn.cards?.length ?? 0
  const summary: string[] = []
  if (steps.length) summary.push(`查了 ${steps.length} 步`)
  if (citations) summary.push(`引用 ${citations} 处`)
  if (turn.status === 'interrupted') summary.unshift('已停止')
  if (turn.status === 'failed') summary.unshift('回答失败')
  return <ThinkingTrace empty={!steps.length && (!citations || turn.status === 'failed')} className={'wc-trace wc-trace-' + turn.status} running={turn.status === 'running'}
    liveLabel={explorationProgressLabel(turn) ?? '正在写回答…'} steps={steps} summaryParts={summary}
    emptyRunningText="等待查证记录" onSettled={onSettled}/>
}
