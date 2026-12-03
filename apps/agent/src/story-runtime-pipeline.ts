import { type Assertion, type Segment, type StoryIntent } from './story-intelligence.ts'
import {
  assessRuntimeEvidence,
  buildRuntimeUnderstanding,
  collectRuntimeEvidence,
  type RuntimeEvidenceContext,
} from './story-runtime-evidence.ts'
import { reasoningForTool, reasonStoryUnderstanding, type StoryInterpretation } from './story-runtime-reasoning.ts'
import {
  composeRuntimeStory,
  narrativeStructureIssue,
  storyRuntimeReaderSnapshot,
  parseRuntimeSegments,
  planRuntimeStory,
} from './story-runtime-narrative.ts'
import { reviewStoryTracks, type ReviewIssue, type RuntimePhase } from './story-runtime-review.ts'
import { runStoryTask, type StoryTaskCheckpointStore } from './story-task-runtime.ts'
import { checkCausality } from './story-causality.ts'
import { checkClaimStrength } from './story-claim-strength.ts'
import { storyQuestions } from './story-reasoning.ts'
import type { StoryUnderstandingState } from './story-understanding-state.ts'

type Retrieval = {
  cards: Assertion[]
  primaryCardIds: readonly string[]
  facets: readonly { query: string; cardIds: readonly string[] }[]
  events: { tool: string; count: number }[]
}
type Input = {
  taskId: string
  question: string
  intent: StoryIntent
  scope: Omit<Parameters<typeof collectRuntimeEvidence>[1], 'primaryCardIds'>
  retrieve?: () => Promise<Retrieval>
  cards?: Assertion[]
  primaryCardIds?: readonly string[]
  isInterruption?: (error: unknown) => boolean
  signal?: AbortSignal
  language?: string
  phase: RuntimePhase
  checkpointStore: StoryTaskCheckpointStore
  facets?: readonly { query: string; cardIds: readonly string[] }[]
  expand?: (
    queries: readonly string[],
    workVersion: string,
  ) => Promise<{ query: string; cards: Assertion[]; primaryCardIds: string[] }[]>
}
type Verdict = Awaited<ReturnType<typeof reviewStoryTracks>>
type Outputs = {
  retrieval: Retrieval
  evidence: { context: RuntimeEvidenceContext; reliable: boolean }
  understanding: StoryUnderstandingState
  reasoning: StoryInterpretation
  planning: Awaited<ReturnType<typeof planRuntimeStory>>
  composition: Segment[]
  review: { parts: Segment[]; limited: boolean; rounds: Verdict[] }
}

export async function runRuntimePipeline(input: Input) {
  const { question, intent, phase } = input
  const requirements = storyQuestions(question, intent)
  const writer: RuntimePhase = (name, instructions, role, payload) =>
    phase(name, instructions, role, { ...(payload as object), requirements })
  const state = await runStoryTask<Outputs>({
    taskId: input.taskId,
    checkpointStore: input.checkpointStore,
    signal: input.signal,
    isInterruption: input.isInterruption,
    stages: {
      retrieval: () =>
        input.retrieve?.() ?? {
          cards: input.cards ?? [],
          primaryCardIds: input.primaryCardIds ?? [],
          facets: input.facets ?? [],
          events: [],
        },
      async evidence({ retrieval }) {
        const scope = { ...input.scope, primaryCardIds: retrieval.primaryCardIds }
        let context = collectRuntimeEvidence(retrieval.cards, scope)
        let assessment = assessRuntimeEvidence(context, retrieval.facets)
        if (!assessment.reliable && input.expand) {
          const queries = assessment.queries.length ? assessment.queries : [question]
          const extra = await input.expand(queries, context.workVersion)
          context = collectRuntimeEvidence([...retrieval.cards, ...extra.flatMap((hit) => hit.cards)], {
            ...scope,
            primaryCardIds: [...scope.primaryCardIds, ...extra.flatMap((hit) => hit.primaryCardIds)],
          })
          const facets = retrieval.facets.map((facet) => ({
            ...facet,
            cardIds: [
              ...facet.cardIds,
              ...extra
                .filter((hit) => hit.query === facet.query)
                .flatMap((hit) => hit.cards.map((card) => card.id)),
            ],
          }))
          assessment = assessRuntimeEvidence(context, facets)
        }
        return { context, reliable: assessment.reliable }
      },
      understanding: ({ evidence }) =>
        buildRuntimeUnderstanding(evidence.context, question, (instructions, payload) =>
          phase('runtime-understanding', instructions, 'renderer', payload),
        ),
      reasoning: ({ understanding }) => reasonStoryUnderstanding(understanding, reasoningForTool(intent.primary)),
      planning: ({ understanding, reasoning }) =>
        planRuntimeStory(understanding, reasoning, question, intent, writer),
      composition: ({ understanding, reasoning, planning }) =>
        composeRuntimeStory(understanding, reasoning, planning, question, intent, writer),
      async review({ understanding, reasoning, planning, composition, evidence }) {
        const cards = evidence.context.candidates.map((c) => c.card)
        const visibleSnapshot = storyRuntimeReaderSnapshot(understanding)
        const rounds: Verdict[] = []
        async function inspect(key: string, parts: Segment[]) {
          const byId = new Map(cards.map((card) => [card.id, card]))
          const [result, scopeIssues, causalIssues] = await Promise.all([
            reviewStoryTracks(
              key,
              question,
              intent.mode,
              understanding,
              [],
              parts,
              phase,
              input.scope.castNames,
              key === 'runtime-limited-review',
            ),
            checkClaimStrength(key, question, parts, byId, phase),
            checkCausality(key, question, parts, byId, phase),
          ])
          for (const reason of [...scopeIssues, ...causalIssues]) {
            const index = Number(/^第 (\d+) 段/.exec(reason)?.[1] ?? '1') - 1
            result.fact.issues.push({ paragraph: index, criterion: 'accuracy', reason })
            result.pass = result.fact.pass = false
          }
          const structure = intent.mode === 'storytelling' && narrativeStructureIssue(parts, cards, understanding)
          if (structure) {
            result.story.issues.push(structure)
            result.pass = result.story.pass = false
          }
          rounds.push(result)
          return result
        }
        let factChecked: Segment[] = []
        let parts = [...composition]
        for (let attempt = 0; parts.length && attempt < 3; attempt++) {
          const result = await inspect('runtime-review-' + attempt, parts)
          if (result.fact.pass) factChecked = parts
          if (result.pass) return { parts, limited: !evidence.reliable, rounds }
          if (attempt === 2) break
          const issues = [...result.fact.issues, ...result.story.issues]
          const byParagraph = new Map<number, ReviewIssue[]>()
          for (const issue of issues)
            byParagraph.set(issue.paragraph, [...(byParagraph.get(issue.paragraph) ?? []), issue])
          const next = [...parts]
          const removed = new Set<number>()
          for (const [paragraph, feedback] of byParagraph) {
            const raw = await phase(
              'runtime-repair-' + attempt + '-' + paragraph,
              '只修订指定段落。上下文段落必须保留原样。返回仅一个段落的 {segments:[{type,text,cardIds}]}。以冻结快照为依据，解决该段所有反馈。',
              'renderer',
              {
                question,
                intent,
                requirements,
                snapshot: visibleSnapshot,
                paragraph,
                feedback,
                preceding: parts.slice(0, paragraph).map((item) => item.text),
                target: parts[paragraph],
                following: parts.slice(paragraph + 1).map((item) => item.text),
              },
            )
            if (
              raw &&
              typeof raw === 'object' &&
              'omit' in raw &&
              raw.omit === true &&
              parts.length - removed.size > 1 &&
              feedback.some((issue) => issue.criterion === 'expression' || issue.criterion === 'pace')
            ) {
              removed.add(paragraph)
              continue
            }
            // Some renderers echo the surrounding document. Select only the flagged slot.
            const response =
              raw &&
              typeof raw === 'object' &&
              'segments' in raw &&
              Array.isArray(raw.segments) &&
              raw.segments.length === parts.length
                ? { segments: [raw.segments[paragraph]] }
                : raw
            const repaired = parseRuntimeSegments(response, understanding, intent)
            if (repaired.length === 1) next[paragraph] = repaired[0]
          }
          const revised = next.filter((_, i) => !removed.has(i))
          if (JSON.stringify(parts) === JSON.stringify(revised)) break
          parts = revised
        }
        const raw = await phase(
          'runtime-limited',
          '仅回答原问中有明确可见证据的一到两点，标明其余部分能确定到哪里。返回 {segments:[{type:"fact",text,cardIds}]}。每条结论必须有对应原文，不得凭空延伸。',
          'renderer',
          { question, intent, snapshot: visibleSnapshot, issues: rounds.at(-1)?.fact.issues },
        )
        const candidates =
          raw && typeof raw === 'object' && 'segments' in raw && Array.isArray(raw.segments)
            ? raw.segments
                .slice(0, 2)
                .flatMap((part) => parseRuntimeSegments({ segments: [part] }, understanding, intent))
            : []
        const limited = candidates.length
          ? candidates
          : factChecked.filter((part) => part.type === 'fact').slice(0, 2)
        const verdict = limited.length && (await inspect('runtime-limited-review', limited))
        return { parts: verdict && verdict.fact.pass ? limited : [], limited: true, rounds }
      },
    },
  })
  const parts: Segment[] = state.review.parts.map((p) => ({ ...p, cardIds: [...p.cardIds] }))
  if (!parts.length) return undefined
  return {
    answer: parts.map((part) => part.text).join('\n\n'),
    parts,
    cardIds: [...new Set(parts.flatMap((p) => p.cardIds))],
    limited: state.review.limited,
  }
}
