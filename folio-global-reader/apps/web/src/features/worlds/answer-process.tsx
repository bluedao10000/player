import { useReaderView } from '../i18n/provider'
import type { PublishedLocale } from '../i18n/registry'
import { messagesFor } from '../i18n/catalog'
import type { ExplorationTurn } from '@anime/shared/exploration'

const productionTopics = /声优|配音|导演|编剧|作画|音乐|原著|定档|续作|近期动态/

export function explorationProgressLabel(turn: ExplorationTurn, locale: PublishedLocale = 'zh') {
  const { t: copy } = messagesFor(locale)

  if (turn.status !== 'running' || turn.answer.trim()) return undefined
  const search = turn.research?.at(-1)
  if (search?.status === 'searching') return productionTopics.test(search.query) ? copy('research.lookingUpBehindTheScenesDetails') : copy('research.findingSources')
  return copy('research.checkingThisPartOfTheStory')
}

export function AnswerProcess({ turn }: { turn: ExplorationTurn }) {
  const { locale } = useReaderView()
  const label = explorationProgressLabel(turn, locale)
  return label ? <p className="wc-progress" role="status">{label}</p> : null
}
