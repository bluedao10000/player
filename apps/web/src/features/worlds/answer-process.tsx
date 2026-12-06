import type { ExplorationTurn } from '@anime/shared/exploration'

const productionTopics = /声优|配音|导演|编剧|作画|音乐|原著|定档|续作|近期动态/

export function explorationProgressLabel(turn: ExplorationTurn) {
  if (turn.status !== 'running' || turn.answer.trim()) return undefined
  const search = turn.research?.at(-1)
  if (search?.status === 'searching') return productionTopics.test(search.query) ? '正在去扒幕后花絮…' : '正在找资料…'
  return '正在翻小本本对这段剧情…'
}

export function AnswerProcess({ turn }: { turn: ExplorationTurn }) {
  const label = explorationProgressLabel(turn)
  return label ? <p className="wc-progress" role="status">{label}</p> : null
}
