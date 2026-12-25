import { SourceText } from '../global/reader-view'
import { useReaderView } from '../i18n/provider'
import type { PublishedLocale } from '../i18n/registry'
import { messagesFor } from '../i18n/catalog'
import type { ExplorationTurn } from '@anime/global-shared/exploration'

import { ThinkingTrace, type TraceStepItem } from '../../components'
import { searchState } from './answer-research'

import { productionTopics } from './work-chat-data'

export function explorationProgressLabel(turn: ExplorationTurn, locale: PublishedLocale = 'zh') {
  const { t: copy } = messagesFor(locale)

  if (turn.status !== 'running' || turn.answer.trim()) return undefined
  const search = turn.research?.at(-1)
  if (search?.status === 'searching') return (productionTopics[locale].test(search.query) || productionTopics.zh.test(search.query)) ? copy('research.lookingUpBehindTheScenesDetails') : copy('research.findingSources')
  return copy('research.checkingThisPartOfTheStory')
}

export function traceSteps(turn: ExplorationTurn, locale: PublishedLocale = 'zh') {
  const { t: copy } = messagesFor(locale)
  const steps: TraceStepItem[] = []
  const local = turn.cards?.filter(card => card.kind !== 'web') ?? []
  if (local.length) steps.push({ key: 'local', title: copy('workChat.readSources'), detail: copy('workChat.localCount', { count: local.length }), kind: 'local' })
  for (const [index, search] of (turn.research ?? []).entries()) {
    const failed = search.status === 'failed' || search.status === 'interrupted'
    steps.push({ key: 'search-' + (search.id ?? index), title: [copy('research.webSearch'), search.query].filter(Boolean).join(' · '),
      titleContent: <>{copy('research.webSearch')}{search.query && <> · <SourceText>{search.query}</SourceText></>}</>,
      detail: searchState(search, turn, locale), kind: failed ? 'warn' : 'web', failed,
      active: turn.status === 'running' && search.status === 'searching' })
  }
  if (turn.artifact) steps.push({ key: 'artifact', title: copy('workChat.artifact'), detail: turn.artifact.title, detailContent: <SourceText lang={turn.response_locale || 'zh-CN'}>{turn.artifact.title}</SourceText>, kind: 'local' })
  return steps
}

export function AnswerProcess({ turn, onSettled }: { turn: ExplorationTurn; onSettled?: (seconds: number) => void }) {
  const { locale } = useReaderView()
  const { t: copy } = messagesFor(locale)
  const steps = traceSteps(turn, locale)
  const citations = turn.cards?.length ?? 0
  const summary: string[] = []
  if (steps.length) summary.push(copy('workChat.steps', { count: steps.length }))
  if (citations) summary.push(copy('workChat.cited', { count: citations }))
  if (turn.status === 'interrupted') summary.unshift(copy('research.stopped'))
  if (turn.status === 'failed') summary.unshift(copy('workChat.failed'))
  return <ThinkingTrace empty={!steps.length && (!citations || turn.status === 'failed')} className={'wc-trace wc-trace-' + turn.status} running={turn.status === 'running'}
    liveLabel={explorationProgressLabel(turn, locale) ?? copy('workChat.writing')} steps={steps} summaryParts={summary}
    emptyRunningText={copy('workChat.waiting')} onSettled={onSettled}/>
}
